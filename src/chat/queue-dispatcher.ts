import { Result } from "@praha/byethrow";
import type { QueueRepository } from "../db/queue-repository.ts";
import type {
  ChatService,
  ChatUIMessage,
  RunnerOutcome,
  SendError,
} from "./chat-service.ts";
import type { RunnerRegistry } from "./runner-registry.ts";

/** 予約を送れずに一時停止した理由と対処（#1292）。 */
export type QueueFailure = { itemId: string; message: string; at: number };

const failureText = (error: SendError) =>
  error.name === "WorktreeError"
    ? `${error.message}（対処したら、入力し直さずに「再開」を押してください）`
    : error.name === "WikiPageUnavailableError"
      ? error.message
      : "会話を読み書きできませんでした。少し待ってから再開してください。";

/**
 * 予約したメッセージ（#102）を、会話ごとに 1 件ずつ送る。
 *
 * - 先の回答が正常に終わったら次を送る。停止・エラーで終わったか、回答を保存できなかったら一時停止する
 * - 同時生成の上限に当たったら待ち、どこかの生成が終わったら送り直す
 * - 送るときは予約の id を発話の id にする。その発話がもうあれば送信済みとみなして消す（重複送信しない）
 */
export const createQueueDispatcher = (deps: {
  queue: QueueRepository;
  registry: Pick<RunnerRegistry, "get">;
  chatService: Pick<ChatService, "send" | "stop">;
  /**
   * 自動では送らない予約か（予約したあとで事情が変わったもの。#1237）。true なら一時停止し、
   * 利用者が「再開」か「すぐに送る」を選ぶまで送らない。
   */
  hold?: (chatId: string, parts: readonly unknown[]) => boolean;
  onError?: (error: unknown) => void;
}) => {
  const { queue, registry } = deps;
  const onError =
    deps.onError ??
    ((error: unknown) =>
      console.warn("予約したメッセージを送れませんでした:", error));

  /**
   * 「すぐに送る」（#444）で、今の回答を止めてから送る予約（会話 → 予約の id）。
   * 止まったら一時停止せずに、この予約を先に送る。
   */
  const urgent = new Map<string, string>();
  /** 「再開」で、利用者が送ると選んだ予約の id。上限などですぐ送れなくても、送るまで覚えておく（#1237）。 */
  const confirmed = new Set<string>();
  /** これから一時停止する会話と、一時停止を保存できなかった会話。保存できるまで、自動では送らない。 */
  const unpaused = new Set<string>();
  /** 送れずに一時停止した会話の理由。保存はせず、サーバの再起動後は次に再開したときに確かめ直す。 */
  const failures = new Map<string, QueueFailure>();
  const pause = (chatId: string) => {
    if (Result.isSuccess(queue.setPaused(chatId, true)))
      unpaused.delete(chatId);
    else unpaused.add(chatId);
  };

  /**
   * 会話の次の予約を送る。送ったら true。
   * itemId を渡すと、一時停止中でもその予約を送る（「すぐに送る」。#444）。
   * automatic は利用者の操作によらない送信。直前の回答が未読なら、その回答に未読の印を残す。
   */
  const dispatchNext = (
    chatId: string,
    { itemId, automatic = false }: { itemId?: string; automatic?: boolean },
  ): boolean => {
    if (registry.get(chatId) !== undefined) return false;
    if (itemId === undefined) {
      if (unpaused.has(chatId)) {
        pause(chatId);
        return false;
      }
      const paused = queue.isPaused(chatId);
      if (Result.isFailure(paused) || paused.value) return false;
    }
    const items = queue.list(chatId);
    if (Result.isFailure(items)) {
      onError(items.error);
      return false;
    }
    const next = items.value.find(
      (item) =>
        item.status === "pending" &&
        (itemId === undefined || item.id === itemId),
    );
    if (next === undefined) return false;

    const sent = queue.isSent(chatId, next.id);
    if (Result.isSuccess(sent) && sent.value) {
      queue.remove(next.id);
      confirmed.delete(next.id);
      return itemId === undefined ? dispatchNext(chatId, { automatic }) : false;
    }
    if (
      itemId === undefined &&
      !confirmed.has(next.id) &&
      deps.hold?.(chatId, next.parts as unknown[])
    ) {
      queue.setPaused(chatId, true);
      return false;
    }
    // 「再開」した予約は、上限で待ってから送っても利用者の操作による送信とみなす
    const unread =
      automatic && !confirmed.has(next.id)
        ? queue.unreadAnswer(chatId)
        : undefined;
    queue.setStatus(next.id, "sending");
    const result = deps.chatService.send({
      chatId,
      message: {
        id: next.id,
        role: "user",
        parts: next.parts as ChatUIMessage["parts"],
      },
    });
    if (Result.isSuccess(result)) {
      confirmed.delete(next.id);
      failures.delete(chatId);
      queue.remove(next.id);
      if (unread !== undefined) {
        const marked = Result.pipe(
          unread,
          Result.andThen((answer) =>
            answer === undefined
              ? Result.succeed(undefined)
              : queue.markAnswerUnread(answer),
          ),
        );
        // 印を残せなくても、予約は送れている
        if (Result.isFailure(marked)) onError(marked.error);
      }
      return true;
    }
    // 上限や生成中なら、あとで送り直す
    queue.setStatus(next.id, "pending");
    const name = result.error.name;
    if (name !== "TooManyRunnersError" && name !== "ChatAlreadyRunningError") {
      onError(result.error);
      failures.set(chatId, {
        itemId: next.id,
        message: failureText(result.error),
        at: Date.now(),
      });
      queue.setPaused(chatId, true);
    }
    return false;
  };

  /** 利用者の操作で、会話の次の予約（itemId があればその予約）を送る。 */
  const dispatch = (chatId: string, itemId?: string): boolean =>
    dispatchNext(chatId, itemId === undefined ? {} : { itemId });

  /** 送信待ちのある会話をすべて送れるだけ送る（上限で待っていた会話のため）。 */
  const dispatchAll = () => {
    const chatIds = queue.chatsWithPending();
    if (Result.isFailure(chatIds)) {
      onError(chatIds.error);
      return;
    }
    for (const chatId of chatIds.value) {
      dispatchNext(chatId, { automatic: true });
    }
  };

  return {
    dispatch,
    dispatchAll,
    /** 回答を保存できなかった会話を、onRunnerFinish で一時停止するまで送らない。 */
    onAnswerUnsaved: (chatId: string) => {
      unpaused.add(chatId);
    },
    /** 会話の生成が終わったとき。正常に終わったら次を送り、止まったら一時停止する。 */
    onRunnerFinish: (chatId: string, outcome: RunnerOutcome) => {
      // 生成を始められたので、前に送れなかった理由は当てはまらない
      failures.delete(chatId);
      const urgentId = urgent.get(chatId);
      if (outcome === "unsaved") {
        // 「すぐに送る」で止めた回答でも、欠けたまま続けてよいかを利用者に選んでもらう
        urgent.delete(chatId);
        const items = queue.list(chatId);
        if (Result.isFailure(items) || items.value.length > 0) pause(chatId);
        else unpaused.delete(chatId);
      } else if (urgentId !== undefined) {
        // 「すぐに送る」で止めたので、一時停止せずに、その予約を先に送る
        urgent.delete(chatId);
        dispatch(chatId, urgentId);
      } else if (outcome !== "success") {
        const items = queue.list(chatId);
        if (Result.isSuccess(items) && items.value.length > 0) {
          queue.setPaused(chatId, true);
        }
      } else {
        dispatchNext(chatId, { automatic: true });
      }
      dispatchAll();
    },
    /**
     * 指定した予約をすぐに送る。生成中なら今の回答を止め、止まったらこの予約を送る
     * （ほかの予約はそのまま残り、この回答のあとに順に送る）。生成中でなければ、一時停止中でもすぐ送る。
     */
    sendNow: (chatId: string, itemId: string) => {
      if (registry.get(chatId) === undefined) {
        dispatch(chatId, itemId);
        return;
      }
      urgent.set(chatId, itemId);
      if (!deps.chatService.stop(chatId)) {
        // 止める前に終わっていた
        urgent.delete(chatId);
        dispatch(chatId, itemId);
      }
    },
    /** 一時停止を解いて送り始める。 */
    resume: (chatId: string) => {
      const items = queue.list(chatId);
      const next = Result.isSuccess(items)
        ? items.value.find((item) => item.status === "pending")
        : undefined;
      if (next !== undefined) confirmed.add(next.id);
      unpaused.delete(chatId);
      failures.delete(chatId);
      queue.setPaused(chatId, false);
      dispatch(chatId);
    },
    /** 会話の予約を送れずに一時停止した理由。 */
    failureOf: (chatId: string) => failures.get(chatId),
  };
};

export type QueueDispatcher = ReturnType<typeof createQueueDispatcher>;
