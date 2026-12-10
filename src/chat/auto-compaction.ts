import { Result } from "@praha/byethrow";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { QueueRepository } from "../db/queue-repository.ts";
import type { ChatRow, MessageRow } from "../db/schema.ts";
import {
  estimateFromObservations,
  promptCacheOf,
} from "../web/lib/prompt-cache.ts";
import type { ChatMessageMetadata } from "./chat-service.ts";

const LEAD_MS = 5 * 60 * 1000;
const RETRY_MS = 3000;

const isBusy = (chat: ChatRow) =>
  chat.status === "running" || chat.status === "awaiting_approval";

type CompactionTarget = {
  answerId: string;
  assistantUuid: string | undefined;
  sessionId: string;
  expiresAt: number;
};

type CompactionReservation = {
  target: CompactionTarget;
  startsAt: number;
  immediate: boolean;
};

export type AutomaticCompaction = {
  sourceSessionId: string;
  completedAt: number;
  preTokens?: number;
  postTokens?: number;
};

const metadataOf = (row: MessageRow | undefined) =>
  row?.metadata as ChatMessageMetadata | undefined | null;

/** 要約前の履歴はコンパクションでフォークしたセッションの分岐元に残している。 */
export const sessionBeforeCompaction = (
  messages: readonly MessageRow[],
  seq: number,
): string | undefined =>
  metadataOf(
    messages.find(
      (message) =>
        message.seq >= seq &&
        metadataOf(message)?.automaticCompaction !== undefined,
    ),
  )?.automaticCompaction?.sourceSessionId;

type CompactionBoundary = {
  type: "system";
  subtype: "compact_boundary";
  session_id: string;
  compact_metadata: { pre_tokens?: number; post_tokens?: number };
};

export const compactionBoundary = (
  raw: unknown,
): CompactionBoundary | undefined => {
  const message = raw as Partial<CompactionBoundary> | null | undefined;
  return message?.type === "system" &&
    message.subtype === "compact_boundary" &&
    typeof message.session_id === "string" &&
    message.compact_metadata !== undefined
    ? (message as CompactionBoundary)
    : undefined;
};

const targetOf = (
  chat: ChatRow,
  messages: readonly MessageRow[],
): CompactionTarget | undefined => {
  if (!chat.autoCompact || chat.agent === "codex" || chat.sessionId === null)
    return undefined;
  const question = messages.findLastIndex((message) => message.role === "user");
  if (question < 0) return undefined;
  const answer = messages.findLast(
    (message, index) =>
      (index > question || isBusy(chat)) &&
      message.role === "assistant" &&
      (chat.agent === "copilot" || message.sdkUuid !== null),
  );
  if (answer === undefined) return undefined;
  const metadata = metadataOf(answer);
  if (
    metadata?.aborted ||
    metadata?.failed ||
    metadata?.automaticCompaction !== undefined ||
    promptCacheOf(metadata) === undefined
  )
    return undefined;

  const estimate = estimateFromObservations(
    messages.flatMap((message) => {
      const observed = metadataOf(message);
      const cache = promptCacheOf(observed);
      return cache === undefined ? [] : [{ cache, model: observed?.model }];
    }),
    chat.model,
  );
  if (
    estimate.state !== "active" ||
    (chat.agent === "copilot"
      ? estimate.source !== "copilot"
      : estimate.source !== undefined)
  )
    return undefined;
  return {
    answerId: answer.id,
    assistantUuid: answer.sdkUuid ?? undefined,
    sessionId: chat.sessionId,
    expiresAt: estimate.expiresAt,
  };
};

const waitUntil = (delay: number, callback: () => void): (() => void) => {
  const timer = setTimeout(callback, delay).unref();
  return () => clearTimeout(timer);
};

/** 回答後の見積もりを予約し、実行直前に会話と予約の状態を読み直す。 */
export const createAutoCompactionScheduler = ({
  chats,
  queue,
  start,
  now = Date.now,
  after = waitUntil,
}: {
  chats: Pick<
    ChatRepository,
    | "canAutoCompact"
    | "getChat"
    | "getChatRow"
    | "listAutoCompactionChatsOfTask"
    | "listGroup"
  >;
  queue: Pick<QueueRepository, "list">;
  start: (chat: ChatRow, target: CompactionTarget) => boolean;
  now?: () => number;
  after?: typeof waitUntil;
}) => {
  const timers = new Map<
    string,
    CompactionReservation & { cancel: () => void }
  >();
  const clear = (chatId: string) => {
    const previous = timers.get(chatId);
    previous?.cancel();
    timers.delete(chatId);
    return previous;
  };
  const schedule = (
    chatId: string,
    reservation: CompactionReservation,
    delay: number,
  ) => {
    timers.set(chatId, {
      ...reservation,
      cancel: after(delay, () => {
        timers.delete(chatId);
        run(chatId, reservation);
      }),
    });
  };

  const run = (chatId: string, reservation: CompactionReservation) => {
    const currentTime = now();
    const original = reservation.target;
    if (currentTime >= original.expiresAt) return;
    const loaded = chats.getChat(chatId);
    if (Result.isFailure(loaded)) return;
    const { chat, messages } = loaded.value;
    if (!chats.canAutoCompact(chat)) return;
    const pending = queue.list(chatId);
    const retry = () => {
      if (currentTime + RETRY_MS < original.expiresAt) {
        schedule(chatId, reservation, RETRY_MS);
      }
    };
    if (isBusy(chat) || Result.isFailure(pending) || pending.value.length > 0) {
      retry();
      return;
    }
    const current = targetOf(chat, messages);
    if (
      current?.answerId !== original.answerId ||
      current.expiresAt !== original.expiresAt ||
      current.sessionId !== original.sessionId
    )
      return;
    if (!start(chat, current)) retry();
  };

  const refresh = (chatId: string, enabledFromMenu = false) => {
    const previous = clear(chatId);
    const row = chats.getChatRow(chatId);
    if (Result.isFailure(row) || !chats.canAutoCompact(row.value)) return;
    const loaded = chats.getChat(chatId);
    if (Result.isFailure(loaded)) return;
    const target = targetOf(loaded.value.chat, loaded.value.messages);
    const currentTime = now();
    if (target === undefined || target.expiresAt <= currentTime) return;
    const startsAt = target.expiresAt - LEAD_MS;
    if (startsAt > currentTime) {
      schedule(
        chatId,
        { target, startsAt, immediate: false },
        startsAt - currentTime,
      );
    } else if (
      enabledFromMenu ||
      (previous?.immediate && previous.target.expiresAt > currentTime)
    ) {
      run(chatId, { target, startsAt: currentTime, immediate: true });
    }
  };

  return {
    startsAt: (chatId: string) => {
      const at = timers.get(chatId)?.startsAt;
      if (at === undefined || at <= now()) return undefined;
      const row = chats.getChatRow(chatId);
      return Result.isSuccess(row) && chats.canAutoCompact(row.value)
        ? at
        : undefined;
    },
    refresh,
    refreshTask: (taskId: string) => {
      const rows = chats.listAutoCompactionChatsOfTask(taskId);
      if (Result.isSuccess(rows)) {
        for (const row of rows.value) refresh(row.id);
      }
    },
    refreshGroup: (groupId: string) => {
      const rows = chats.listGroup(groupId);
      if (Result.isSuccess(rows)) {
        for (const row of rows.value) {
          if (row.autoCompact) refresh(row.id);
        }
      }
    },
  };
};

export type AutoCompactionScheduler = ReturnType<
  typeof createAutoCompactionScheduler
>;
