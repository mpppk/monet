import type { ChatStatus } from "../db/schema.ts";
import { agentSwitchIn } from "./agent-switch.ts";
import { isBranchSummaryMessage } from "./branch-summary.ts";
import type { ChatMessageMetadata } from "./chat-service.ts";
import { isThreadNoteMessage } from "./thread-note.ts";

export type SideRecommendationStatus =
  | "running"
  | "awaiting_approval"
  | "succeeded"
  | "failed"
  | "interrupted";

/** 後から同じサイドチャットで行う別のターンでは、実行時の結果を上書きしない。 */
export const sideRecommendationRunOf = (
  actionId: string,
  chatStatus: ChatStatus,
  messages: readonly {
    role: string;
    parts: unknown[];
    metadata?: ChatMessageMetadata | undefined;
  }[],
): SideRecommendationStatus | undefined => {
  const index = messages.findLastIndex(
    (message) =>
      message.role === "user" &&
      message.metadata?.sideRecommendationActionId === actionId,
  );
  if (index < 0) return undefined;
  const nextQuestion = messages.findIndex(
    (message, i) => i > index && message.role === "user",
  );
  const answer = messages
    .slice(index + 1, nextQuestion === -1 ? undefined : nextQuestion)
    .findLast(
      (message) =>
        message.role === "assistant" &&
        !agentSwitchIn(message) &&
        !isBranchSummaryMessage(message) &&
        !isThreadNoteMessage(message),
    );
  if (answer?.metadata?.failed) return "failed";
  if (answer?.metadata?.aborted) return "interrupted";
  if (answer !== undefined) return "succeeded";
  if (nextQuestion !== -1) return "interrupted";
  if (chatStatus === "error") return "failed";
  return chatStatus === "idle" ? "interrupted" : chatStatus;
};

/** 再実行は表示した失敗・中断の実行先と最新の実行先が一致するときだけ許す。 */
export const canRetrySideRecommendation = (
  latest: { chatId: string; status: SideRecommendationStatus } | undefined,
  retryFrom: string | undefined,
): boolean =>
  retryFrom === undefined
    ? latest === undefined
    : latest?.chatId === retryFrom &&
      (latest.status === "failed" || latest.status === "interrupted");
