/**
 * CoS のスレッドの履歴を、新しいほうから分けて画面に渡す。長くなっても、最新のメッセージをすぐに表示するため。
 *
 * 画面に渡す範囲だけの話で、保存した履歴や AI に渡す履歴は変えない。サーバと Web UI の両方で使う。
 */
import { agentSwitchIn } from "./agent-switch.ts";
import { isBranchSummaryMessage } from "./branch-summary.ts";
import { geminiQuestionOf } from "./gemini-question.ts";
import { senderOf } from "./message-sender.ts";
import { isThreadNoteMessage } from "./thread-note.ts";

/**
 * 1 回に渡す件数の目安。質問の途中で切らないよう、実際は少し増える。
 * 回答を閉じた履歴は 10 件で 600px ほどなので、高さ 1300px の表示領域でも 2 画面分になる。足りなければ画面が続けて足す。
 */
export const HISTORY_PAGE_SIZE = 40;
/** 区切りのよい所を探すために、目安より多く渡す件数の上限。 */
export const HISTORY_PAGE_EXTRA = 200;
/** 指定した発言を表示するとき、その前に付ける件数。 */
export const HISTORY_CONTEXT_SIZE = 10;
/** 自動通知の折りたたみ（notice-folds.ts）が決まるために要る、通常のメッセージの件数。 */
export const HISTORY_MIN_ORDINARY = 2;

/** 受け取る範囲。どれも省くと、最新の一部。 */
export type HistoryPageRequest = {
  /** この発言より前。省くと末尾まで。 */
  before?: string | undefined;
  /** この発言から（ちょうどこの発言から始める）。画面にある範囲を読み直すときに使う。 */
  from?: string | undefined;
  /** この発言を含むところまでさかのぼる。 */
  through?: string | undefined;
};

/** 渡した範囲より前にある履歴。 */
export type OlderHistory = {
  count: number;
  /** 前にある回答の使用量の合計。会話の合計を出すのに使う。 */
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number | undefined;
    durationMs: number;
  };
};

/** 自動通知や記録ではない、利用者の発言か AI の回答か。 */
export const isOrdinaryMessage = (message: {
  role: "user" | "assistant";
  parts: unknown[];
}): boolean =>
  message.role === "user"
    ? senderOf(message.parts)?.by !== "event"
    : geminiQuestionOf(message) === undefined &&
      agentSwitchIn(message as Parameters<typeof agentSwitchIn>[0]) ===
        undefined &&
      !isBranchSummaryMessage(message) &&
      !isThreadNoteMessage(message);
