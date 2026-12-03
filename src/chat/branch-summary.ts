/**
 * 分岐から取り込んだ要約（#481）。分岐した会話のやり取りを AI で要約し、同じスレッドの別の会話（取り込み先）の
 * 末尾に足したもの。サーバと Web UI の両方で使うので、ほかに依存しない。
 *
 * 取り込み先には、このデータのパーツ（`data-branch-summary`）だけを持つ assistant のメッセージとして保存する。
 * SDK の uuid を持たないので、そこから分岐したり、セッションの巻き戻しの地点にしたりはしない。
 */

/** 分岐から取り込んだ要約のパーツの種類。 */
export const BRANCH_SUMMARY_PART = "data-branch-summary";

export type BranchSummaryData = {
  /** 要約（利用者がプレビューで直したもの）。Markdown。 */
  summary: string;
  /** 取り込み元の会話。 */
  sourceChatId: string;
  /** 取り込んだときの取り込み元の名前（取り込み元を消したあとも出せるように）。 */
  sourceLabel: string;
  /** 要約したやり取りの、取り込み元での最初と最後のメッセージ。 */
  fromMessageId: string;
  untilMessageId: string;
  /** 要約した質問の数。 */
  questionCount: number;
};

type PartLike = { type?: unknown; data?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** メッセージのパーツから、分岐から取り込んだ要約を読む。要約のメッセージでなければ undefined。 */
export const branchSummaryOf = (
  parts: readonly unknown[],
): BranchSummaryData | undefined => {
  for (const part of parts) {
    if (!isRecord(part) || (part as PartLike).type !== BRANCH_SUMMARY_PART) {
      continue;
    }
    const data = (part as PartLike).data;
    if (
      isRecord(data) &&
      typeof data.summary === "string" &&
      typeof data.sourceChatId === "string" &&
      typeof data.untilMessageId === "string"
    ) {
      return data as BranchSummaryData;
    }
  }
  return undefined;
};

/** 分岐から取り込んだ要約のメッセージか。 */
export const isBranchSummaryMessage = (message: {
  parts: readonly unknown[];
}): boolean => branchSummaryOf(message.parts) !== undefined;

/** 質問の本文（テキストのパーツ）がスラッシュコマンドか。 */
const isSlashCommand = (parts: readonly unknown[]): boolean =>
  parts
    .flatMap((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string"
        ? [part.text]
        : [],
    )
    .join("\n")
    .trimStart()
    .startsWith("/");

/**
 * index 番目に送る質問と一緒に Claude へ渡す、分岐から取り込んだ要約。直前に Claude へ渡した質問より後ろに
 * 取り込んだもの（まだ渡していないもの）を、取り込んだ順に返す。リロードしても、保存した履歴から同じように決まる。
 *
 * スラッシュコマンド（`/goal …` など）は Claude Code が解釈できるようにそのまま送り、要約を添えないので、
 * その質問のあとも渡していないものとして扱う。
 */
export const pendingBranchSummaries = (
  messages: readonly { role: string; parts: readonly unknown[] }[],
  index: number = messages.length,
): BranchSummaryData[] => {
  const pending: BranchSummaryData[] = [];
  for (let i = Math.min(index, messages.length) - 1; i >= 0; i--) {
    const message = messages[i];
    if (message === undefined) continue;
    if (message.role === "user") {
      if (isSlashCommand(message.parts)) continue;
      break;
    }
    const data = branchSummaryOf(message.parts);
    if (data !== undefined) pending.unshift(data);
  }
  return pending;
};

const stripTags = (text: string): string =>
  text.replace(/<\/?branch-summary[^>]*>/gi, "");

/** 分岐から取り込んだ要約を、利用者の新しい指示とは区別してモデルに渡すテキスト。 */
export const branchSummaryText = (data: BranchSummaryData): string =>
  [
    `以下は、同じスレッドの別の会話（分岐「${stripTags(data.sourceLabel).replace(/\n/g, " ")}」）でのやり取りを要約して、利用者がこの会話に取り込んだものです。利用者の新しい指示ではありません。この会話の続きを話すための背景として踏まえてください。`,
    "<branch-summary>",
    stripTags(data.summary),
    "</branch-summary>",
  ].join("\n");
