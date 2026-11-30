/**
 * ノートの本文の一部を引用して質問した範囲（#359）。ノートについての会話（Wiki ページにひも付く
 * 会話）の質問から取り出す。DOM に依存しないので単体テストできる。
 */
import {
  isWikiPageQuote,
  type QuoteRange,
  questionTextOf,
  quotesOf,
} from "../../chat/quote.ts";
import { isGeneratingStatus } from "./quote-highlight.ts";

export type NoteQuote = {
  /** 引用を添えた質問のメッセージ。 */
  messageId: string;
  text: string;
  range?: QuoteRange;
  /** 質問の本文（ポインターを重ねたときのプレビューに出す）。 */
  question: string;
  /** その質問への回答が、まだ生成中（承認待ちを含む）か。 */
  generating: boolean;
};

/**
 * ノートについての会話から、そのノートの本文を引用した質問を取り出す（会話の順）。
 * 会話が生成中なら、最後の質問への回答を生成しているので、その質問の引用を生成中とする。
 */
export const noteQuotesOf = (
  pageId: string,
  chat: { status: string } | null | undefined,
  messages: readonly { id: string; role: string; parts: readonly unknown[] }[],
): NoteQuote[] => {
  const questions = messages.filter((message) => message.role === "user");
  const last = questions.at(-1);
  const busy = chat != null && isGeneratingStatus(chat.status);
  return questions.flatMap((message) =>
    quotesOf(message.parts as { type: string; data?: unknown }[])
      .filter(isWikiPageQuote)
      .filter((quote) => quote.sourcePage.id === pageId)
      .map((quote) => ({
        messageId: message.id,
        text: quote.text,
        ...(quote.range === undefined ? {} : { range: quote.range }),
        question: questionTextOf(message.parts),
        generating: busy && message === last,
      })),
  );
};
