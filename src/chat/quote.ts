/**
 * 回答や Wiki ページの一部を引用した質問（#91）。サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** 回答の本文（テキストのパーツを描画した文字）・ノートの本文の中の位置（#239, #359）。 */
export type QuoteRange = { start: number; end: number };

export type DiagramQuote = {
  figure: number;
  kind: "node" | "edge";
  id: string;
  label: string;
  context: string;
};

/** 質問の対象として選んだ回答の一部。 */
export type AnswerQuote = {
  /** 選んだテキスト（改行を含む）。 */
  text: string;
  /** 引用元の回答（分岐元の assistant メッセージ）の id。 */
  sourceMessageId: string;
  /** 選んだ範囲の、回答の本文の中の位置（#239）。以前の引用には無い。 */
  range?: QuoteRange;
  diagram?: DiagramQuote;
  /** 複数の引用と質問を送った際の、質問との対応番号（#1066）。 */
  questionNumber?: number;
};

/** 質問の対象として選んだ Wiki ページの本文の一部。 */
export type WikiPageQuote = {
  /** 選んだテキスト（改行を含む）。 */
  text: string;
  /** 引用元の Wiki ページ。 */
  sourcePage: { id: string; title: string };
  /** 選んだ範囲の、ノートの本文の中の位置（#359）。Q&A からの引用・以前の引用には無い。 */
  range?: QuoteRange;
  diagram?: DiagramQuote;
  /** 質問の対応番号（#1097）。 */
  questionNumber?: number;
};

export type QuoteData = AnswerQuote | WikiPageQuote;

export const isWikiPageQuote = (quote: QuoteData): quote is WikiPageQuote =>
  "sourcePage" in quote;

/** 既存の引用・外部入力の形式と互換性を保って対応番号を読む。 */
export const quoteQuestionNumber = (quote: QuoteData): number | undefined => {
  const number = quote.questionNumber;
  return typeof number === "number" &&
    Number.isSafeInteger(number) &&
    number > 0
    ? number
    : undefined;
};

/** ユーザー発話に付いた引用。 */
export const quotesOf = (
  parts: readonly { type: string; data?: unknown }[],
): QuoteData[] =>
  parts.flatMap((part) =>
    part.type === "data-quote" ? [part.data as QuoteData] : [],
  );

/** 質問の本文（テキストのパートだけをつなぐ。引用や画像は含めない）。 */
export const questionTextOf = (
  parts: readonly unknown[],
  separator = "\n",
): string =>
  parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join(separator)
    .trim();

const stripQuoteTags = (text: string): string =>
  text.replace(/<\/?quote>/gi, "");

/** 引用を、質問とは区別してモデルに渡すテキスト。 */
export const quoteText = (quote: QuoteData): string => {
  const number = quoteQuestionNumber(quote);
  return [
    isWikiPageQuote(quote)
      ? `以下は、Wiki ページ「${stripQuoteTags(quote.sourcePage.title).replace(/\n/g, " ")}」（id: ${quote.sourcePage.id}）の本文から利用者が選んだ引用です。続く質問は、この引用部分についてのものです。`
      : "以下は、直前までの回答から利用者が選んだ引用です。続く質問は、この引用部分についてのものです。",
    ...(number !== undefined
      ? [`引用 ${number}（同じ番号の質問に対応）:`]
      : []),
    "<quote>",
    number !== undefined
      ? quote.text.replace(/<\/?quote>/gi, (tag) =>
          tag.replace("<", "&lt;").replace(">", "&gt;"),
        )
      : stripQuoteTags(quote.text),
    ...(quote.diagram && typeof quote.diagram.context === "string"
      ? [stripQuoteTags(`図 ${quote.diagram.figure}: ${quote.diagram.context}`)]
      : []),
    "</quote>",
  ].join("\n");
};

/** 質問の対象として明示的に指定したノート（#557）。同名のノートを区別するため id を持つ。 */
export type NoteRefData = {
  pageId: string;
  title: string;
};

/** ユーザー発話に付いた参照ノート（#557）。 */
export const noteRefsOf = (
  parts: readonly { type: string; data?: unknown }[],
): NoteRefData[] =>
  parts.flatMap((part) =>
    part.type === "data-note-ref" ? [part.data as NoteRefData] : [],
  );

/** 参照ノートを、質問とは区別してモデルに渡すテキスト（#557）。 */
export const noteRefText = (ref: NoteRefData): string =>
  `以下は、ノート「${stripQuoteTags(ref.title).replace(/\n/g, " ")}」（id: ${ref.pageId}）についての質問です。参照資料にあるこのノートの本文を踏まえて回答してください。`;
