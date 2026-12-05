import { Result } from "@praha/byethrow";
import type { ChatRepository } from "../db/chat-repository.ts";
import type { ChatRow } from "../db/schema.ts";
import { estimateFromObservations } from "../web/lib/prompt-cache.ts";

/** キャッシュの TTL の最長（1 時間）。これより前に更新した会話のキャッシュは残っていない。 */
const MAX_TTL_MS = 60 * 60 * 1000;

/**
 * 会話ごとのプロンプトキャッシュの期限（エポックミリ秒）。左ペインの印（#515）に使う。
 *
 * 推定は回答の下のタイマー（#103）と同じで、会話の既定のモデルと最後の回答のモデルが違えば出さない。
 * 期限は最後のリクエストの開始から TTL 以内で、回答のあとに会話の更新日時も進むので、
 * 1 時間より前に更新した会話はメッセージを読まずに飛ばす。期限を過ぎた・推定できない会話は含めない。
 */
export const promptCacheExpiries = (
  repository: Pick<ChatRepository, "listPromptCacheObservations">,
  chats: readonly Pick<ChatRow, "id" | "model" | "updatedAt">[],
  now: number,
): Map<string, number> => {
  const expiries = new Map<string, number>();
  const recent = chats.filter(
    (chat) => chat.updatedAt.getTime() > now - MAX_TTL_MS,
  );
  if (recent.length === 0) return expiries;
  const observed = repository.listPromptCacheObservations(
    recent.map((chat) => chat.id),
  );
  if (Result.isFailure(observed)) return expiries;
  for (const chat of recent) {
    const list = observed.value.get(chat.id);
    if (list === undefined) continue;
    const estimate = estimateFromObservations(list, chat.model);
    if (estimate.state === "active" && estimate.expiresAt > now) {
      expiries.set(chat.id, estimate.expiresAt);
    }
  }
  return expiries;
};
