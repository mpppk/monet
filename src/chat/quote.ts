/**
 * 回答や Wiki ページの一部を引用した質問（#91）。サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** 回答の本文（テキストのパーツを描画した文字）・ノートの本文の中の位置（#239, #359）。 */
export type QuoteRange = { start: number; end: number };

/** 質問の対象として選んだ回答の一部。 */
export type AnswerQuote = {
  /** 選んだテキスト（改行を含む）。 */
  text: string;
  /** 引用元の回答（分岐元の assistant メッセージ）の id。 */
  sourceMessageId: string;
  /** 選んだ範囲の、回答の本文の中の位置（#239）。以前の引用には無い。 */
  range?: QuoteRange;
};

/** 質問の対象として選んだ Wiki ページの本文の一部。 */
export type WikiPageQuote = {
  /** 選んだテキスト（改行を含む）。 */
  text: string;
  /** 引用元の Wiki ページ。 */
  sourcePage: { id: string; title: string };
  /** 選んだ範囲の、ノートの本文の中の位置（#359）。Q&A からの引用・以前の引用には無い。 */
  range?: QuoteRange;
};

export type QuoteData = AnswerQuote | WikiPageQuote;

export const isWikiPageQuote = (quote: QuoteData): quote is WikiPageQuote =>
  "sourcePage" in quote;

/** ユーザー発話に付いた引用。 */
export const quotesOf = (
  parts: readonly { type: string; data?: unknown }[],
): QuoteData[] =>
  parts.flatMap((part) =>
    part.type === "data-quote" ? [part.data as QuoteData] : [],
  );

/** 質問の本文（テキストのパートだけをつなぐ。引用や画像は含めない）。 */
export const questionTextOf = (parts: readonly unknown[]): string =>
  parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join("\n")
    .trim();

const stripQuoteTags = (text: string): string =>
  text.replace(/<\/?quote>/gi, "");

/** 引用を、質問とは区別してモデルに渡すテキスト。 */
export const quoteText = (quote: QuoteData): string =>
  [
    isWikiPageQuote(quote)
      ? `以下は、Wiki ページ「${stripQuoteTags(quote.sourcePage.title).replace(/\n/g, " ")}」（id: ${quote.sourcePage.id}）の本文から利用者が選んだ引用です。続く質問は、この引用部分についてのものです。`
      : "以下は、直前までの回答から利用者が選んだ引用です。続く質問は、この引用部分についてのものです。",
    "<quote>",
    stripQuoteTags(quote.text),
    "</quote>",
  ].join("\n");
