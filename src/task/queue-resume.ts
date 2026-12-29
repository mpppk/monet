/**
 * 一時停止中の予約の再開（#1283 の画面のカードと、CoS の resume_queues で共通）。
 * 確認から再開までは同期で行い、連打や別の画面からの再開と重ならないようにする。
 */
import { Result } from "@praha/byethrow";
import * as z from "zod";
import type { QueueDispatcher } from "../chat/queue-dispatcher.ts";
import type { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import type { QueueRepository } from "../db/queue-repository.ts";
import type { QueuedMessageRow } from "../db/schema.ts";
import { sourceOf, workerOf } from "./cos-delegations.ts";
import { queueRevision } from "./queue-revision.ts";

export type ResumeProblem =
  /** もう止まっていない（別の画面で再開したなど）。 */
  | "not_paused"
  | "empty"
  /** 確かめたあとで予約が変わった。 */
  | "changed"
  /** 送信済みか確認できない予約がある。 */
  | "unconfirmed"
  /** 再開したが送れず、また止まった。 */
  | "still_paused";

/** 予約が確かめたときのままなら再開する。できなければ理由を返し、何も変えない。 */
export const resumeCheckedQueue = (
  deps: {
    queue: Pick<QueueRepository, "list" | "isPaused">;
    dispatcher: Pick<QueueDispatcher, "resume">;
  },
  chatId: string,
  unchanged: (items: readonly QueuedMessageRow[]) => boolean,
): Result.Result<
  { problem: ResumeProblem } | { remaining: readonly QueuedMessageRow[] },
  DatabaseError
> => {
  const { queue, dispatcher } = deps;
  const items = queue.list(chatId);
  if (Result.isFailure(items)) return items;
  const paused = queue.isPaused(chatId);
  if (Result.isFailure(paused)) return paused;
  const problem: ResumeProblem | undefined = !paused.value
    ? "not_paused"
    : items.value.length === 0
      ? "empty"
      : !unchanged(items.value)
        ? "changed"
        : items.value.some((item) => item.status !== "pending")
          ? "unconfirmed"
          : undefined;
  if (problem !== undefined) return Result.succeed({ problem });
  dispatcher.resume(chatId);
  const still = queue.isPaused(chatId);
  if (Result.isFailure(still)) return still;
  if (still.value) return Result.succeed({ problem: "still_paused" });
  return Result.pipe(
    queue.list(chatId),
    Result.map((remaining) => ({ remaining })),
  );
};

/** CoS からの再開の依頼。cos_chat_id と question_id はツールの入力には出さず、サーバが付ける。 */
export const queueResumeRequest = z.strictObject({
  cos_chat_id: z.string().min(1),
  /** 再開を頼んだ利用者の質問。1 つの質問で同じ会話を再開できるのは一度だけ。 */
  question_id: z.string().min(1),
  resume_queues: z
    .array(
      z.strictObject({
        chat_id: z.string().min(1).describe("担当の chat_id"),
        revision: z
          .string()
          .min(1)
          .describe("cos_tasks で確かめた予約の revision"),
      }),
    )
    .min(1)
    .max(50),
});
export type QueueResumeRequest = z.infer<typeof queueResumeRequest>;
export type QueueResumeOutcome = {
  chat_id: string;
  task?: string;
  title?: string;
  /** resumed=再開した, skipped=対象外, failed=再開できなかった。 */
  result: "resumed" | "skipped" | "failed";
  message: string;
  /** まだ送っていない予約の件数。 */
  remaining?: number;
};
export type QueueResumer = (
  request: QueueResumeRequest,
) => QueueResumeOutcome[];

const PROBLEMS: Record<
  ResumeProblem,
  Pick<QueueResumeOutcome, "result" | "message">
> = {
  not_paused: {
    result: "skipped",
    message: "予約は一時停止していません（すでに再開済み）。",
  },
  empty: { result: "skipped", message: "止まっている予約がありません。" },
  changed: {
    result: "failed",
    message:
      "確かめたあとで予約が変わったため、再開していません。cos_tasks で確かめ直してください。",
  },
  unconfirmed: {
    result: "failed",
    message:
      "送信済みか確認できない予約があるため、再開していません。利用者が担当の会話で、送るか取り消す必要があります。",
  },
  still_paused: {
    result: "failed",
    message: "予約を送れず、一時停止のままです。担当の会話を確認してください。",
  },
};

/** 会話ごとに確かめて再開し、結果を会話ごとに返す。1 件の失敗で、ほかの会話の再開を止めない。 */
export const createQueueResumer = (deps: {
  db: Db;
  queue: Pick<QueueRepository, "list" | "isPaused">;
  dispatcher: Pick<QueueDispatcher, "resume" | "failureOf">;
  /** 別の環境の CoS からの予約など、利用者が画面で内容を見てから送るもの。 */
  hold: (chatId: string, parts: readonly unknown[]) => boolean;
}): QueueResumer => {
  /** CoS の会話ごとの、いちばん新しい質問で再開した会話。止め直したものを同じ依頼でまた動かさない。 */
  const resumed = new Map<string, { question: string; chats: Set<string> }>();
  const resumeOne = (
    { cos_chat_id, question_id }: QueueResumeRequest,
    { chat_id, revision }: QueueResumeRequest["resume_queues"][number],
  ): QueueResumeOutcome => {
    // 依頼を受け付けてから再開するまでの間に、所属が変わっていることがある
    const env = sourceOf(deps.db, cos_chat_id);
    const found = env === null ? undefined : workerOf(deps.db, env, chat_id);
    if (!found)
      return {
        chat_id,
        result: "failed",
        message: "担当の会話がこの環境に見つかりません。再開していません。",
      };
    const target = {
      chat_id,
      task: found.task.name,
      title: found.chat.title,
    };
    const last = resumed.get(cos_chat_id);
    const done =
      last?.question === question_id ? last.chats : new Set<string>();
    if (found.chat.queuePaused && done.has(chat_id))
      return {
        ...target,
        result: "failed",
        message:
          "この依頼ではすでに一度再開し、そのあとまた一時停止しました。もう一度再開してよいかを利用者に確かめてください。",
      };
    const items = deps.queue.list(chat_id);
    if (
      found.chat.queuePaused &&
      Result.isSuccess(items) &&
      items.value.some((item) => deps.hold(chat_id, item.parts))
    )
      return {
        ...target,
        result: "failed",
        message:
          "別の環境の CoS などから届いた予約があるため、再開していません。利用者が担当の会話で内容を確かめて再開する必要があります。",
      };
    const outcome = resumeCheckedQueue(
      deps,
      chat_id,
      (current) => queueRevision(current) === revision,
    );
    if (Result.isFailure(outcome))
      return {
        ...target,
        result: "failed",
        message: "予約を読み書きできず、再開を確認できません。",
      };
    if ("problem" in outcome.value) {
      const { problem } = outcome.value;
      const failure =
        problem === "still_paused"
          ? deps.dispatcher.failureOf(chat_id)
          : undefined;
      return {
        ...target,
        ...PROBLEMS[problem],
        ...(failure
          ? {
              message: `予約を送れず、一時停止のままです。${failure.message}`,
            }
          : {}),
      };
    }
    resumed.set(cos_chat_id, {
      question: question_id,
      chats: done.add(chat_id),
    });
    const remaining = outcome.value.remaining.length;
    const started = Result.isSuccess(items) && remaining < items.value.length;
    return {
      ...target,
      result: "resumed",
      remaining,
      message: started
        ? `再開し、予約を順に送り始めました。${remaining > 0 ? `残りの ${remaining} 件は、担当の回答が終わるたびに順に送られます。` : ""}`
        : "再開しました。担当の今の回答が終わるか、同時に生成できる枠が空くと、順に送られます。",
    };
  };
  return (request) =>
    [
      ...new Map(
        request.resume_queues.map((item) => [item.chat_id, item]),
      ).values(),
    ].map((item) => {
      // 例外を外に出すと、先に始めた会話の記録まで巻き戻る（pollThreadRequests のトランザクション）
      const outcome = Result.try({
        try: () => resumeOne(request, item),
        catch: () => undefined,
      });
      return Result.isSuccess(outcome)
        ? outcome.value
        : {
            chat_id: item.chat_id,
            result: "failed" as const,
            message:
              "再開の途中で失敗しました。cos_tasks で今の状態を確かめてください。",
          };
    });
};
