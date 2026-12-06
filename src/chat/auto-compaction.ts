import type { SDKCompactBoundaryMessage } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { QueueRepository } from "../db/queue-repository.ts";
import type { ChatRow, MessageRow } from "../db/schema.ts";
import { estimateFromObservations } from "../web/lib/prompt-cache.ts";
import type { ChatMessageMetadata } from "./chat-service.ts";

const LEAD_MS = 5 * 60 * 1000;
const RETRY_MS = 3000;

type CompactionTarget = {
  answerId: string;
  assistantUuid: string;
  sessionId: string;
  expiresAt: number;
};

export type AutomaticCompaction = {
  sourceSessionId: string;
  completedAt: number;
  preTokens: number;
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

export const compactionBoundary = (
  raw: unknown,
): SDKCompactBoundaryMessage | undefined => {
  const message = raw as Partial<SDKCompactBoundaryMessage> | null;
  return message?.type === "system" &&
    message.subtype === "compact_boundary" &&
    message.compact_metadata !== undefined
    ? (message as SDKCompactBoundaryMessage)
    : undefined;
};

const targetOf = (
  chat: ChatRow,
  messages: readonly MessageRow[],
): CompactionTarget | undefined => {
  if (
    !chat.autoCompact ||
    chat.agent !== "claude-code" ||
    chat.sessionId === null
  )
    return undefined;
  const question = messages.findLastIndex((message) => message.role === "user");
  if (question < 0) return undefined;
  const answer = messages
    .slice(question + 1)
    .findLast(
      (message) => message.role === "assistant" && message.sdkUuid !== null,
    );
  if (answer === undefined || answer.sdkUuid === null) return undefined;
  const metadata = metadataOf(answer);
  if (
    metadata?.aborted ||
    metadata?.failed ||
    metadata?.automaticCompaction !== undefined ||
    metadata?.claudeCode?.promptCache === undefined
  )
    return undefined;

  const estimate = estimateFromObservations(
    messages.flatMap((message) => {
      const observed = metadataOf(message);
      const cache = observed?.claudeCode?.promptCache;
      return cache === undefined ? [] : [{ cache, model: observed?.model }];
    }),
    chat.model,
  );
  if (estimate.state !== "active" || estimate.ttlSeconds * 1000 <= LEAD_MS) {
    return undefined;
  }
  return {
    answerId: answer.id,
    assistantUuid: answer.sdkUuid,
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
  chats: Pick<ChatRepository, "getChat" | "getChatRow">;
  queue: Pick<QueueRepository, "list">;
  start: (chat: ChatRow, target: CompactionTarget) => boolean;
  now?: () => number;
  after?: typeof waitUntil;
}) => {
  const timers = new Map<string, () => void>();
  const schedule = (chatId: string, delay: number, callback: () => void) => {
    timers.get(chatId)?.();
    timers.set(
      chatId,
      after(delay, () => {
        timers.delete(chatId);
        callback();
      }),
    );
  };

  const run = (chatId: string, original: CompactionTarget) => {
    const currentTime = now();
    if (currentTime >= original.expiresAt) return;
    const loaded = chats.getChat(chatId);
    if (Result.isFailure(loaded)) return;
    const { chat, messages } = loaded.value;
    if (!chat.autoCompact) return;
    const pending = queue.list(chatId);
    const retry = () => {
      if (currentTime + RETRY_MS < original.expiresAt) {
        schedule(chatId, RETRY_MS, () => run(chatId, original));
      }
    };
    if (
      chat.status === "running" ||
      chat.status === "awaiting_approval" ||
      Result.isFailure(pending) ||
      pending.value.length > 0
    ) {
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

  return {
    refresh: (chatId: string) => {
      timers.get(chatId)?.();
      timers.delete(chatId);
      const row = chats.getChatRow(chatId);
      if (Result.isFailure(row) || !row.value.autoCompact) return;
      const loaded = chats.getChat(chatId);
      if (Result.isFailure(loaded)) return;
      const target = targetOf(loaded.value.chat, loaded.value.messages);
      if (target === undefined) return;
      const delay = target.expiresAt - LEAD_MS - now();
      if (delay > 0) schedule(chatId, delay, () => run(chatId, target));
    },
  };
};
