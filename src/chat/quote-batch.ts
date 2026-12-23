import type { ChatUIMessage } from "./chat-service.ts";
import type { QuoteData } from "./quote.ts";

/** 会話・ノートから続けて質問する引用と質問の下書き（#1066）。 */
export type QuoteQuestionPair = {
  id: string;
  quote: QuoteData;
  question: string;
};

export const addQuotePair = (
  pairs: readonly QuoteQuestionPair[],
  id: string,
  quote: QuoteData,
): QuoteQuestionPair[] => [...pairs, { id, quote, question: "" }];

export const editQuotePair = (
  pairs: readonly QuoteQuestionPair[],
  id: string,
  question: string,
): QuoteQuestionPair[] =>
  pairs.map((pair) => (pair.id === id ? { ...pair, question } : pair));

export const removeQuotePair = (
  pairs: readonly QuoteQuestionPair[],
  id: string,
): QuoteQuestionPair[] => pairs.filter((pair) => pair.id !== id);

export const quoteBatchReady = (pairs: readonly QuoteQuestionPair[]): boolean =>
  pairs.length > 0 && pairs.every((pair) => pair.question.trim() !== "");

/**
 * 既存の引用パーツを使って ID と範囲を維持する。複数の場合だけ引用と質問に同じ番号を付ける。
 * 1 件なら従来の引用質問と同じ形式にする。
 */
export const quoteBatchParts = (
  pairs: readonly QuoteQuestionPair[],
): ChatUIMessage["parts"] =>
  !quoteBatchReady(pairs)
    ? []
    : [
        ...pairs.map((pair, i) => ({
          type: "data-quote" as const,
          data:
            pairs.length === 1
              ? pair.quote
              : { ...pair.quote, questionNumber: i + 1 },
        })),
        {
          type: "text",
          text: pairs
            .map((pair, i) =>
              pairs.length === 1
                ? pair.question.trim()
                : `【引用 ${i + 1} への質問】\n${pair.question.trim()}`,
            )
            .join("\n\n"),
        },
      ];

/** 保存した JSON の検証。壊れた下書きは UI に渡さない。 */
export const parseQuotePairs = (raw: string): QuoteQuestionPair[] => {
  try {
    const decoded: unknown = JSON.parse(raw);
    if (!Array.isArray(decoded)) return [];
    const seen = new Set<string>();
    return decoded.flatMap((pair: unknown) => {
      if (typeof pair !== "object" || pair === null) return [];
      const { id, quote, question } = pair as Partial<QuoteQuestionPair>;
      if (
        typeof id !== "string" ||
        seen.has(id) ||
        typeof question !== "string" ||
        typeof quote?.text !== "string" ||
        quote.text.trim() === "" ||
        ("sourcePage" in quote
          ? typeof quote.sourcePage?.id !== "string" ||
            typeof quote.sourcePage?.title !== "string"
          : typeof quote.sourceMessageId !== "string") ||
        (quote.range !== undefined &&
          (quote.range === null ||
            !Number.isInteger(quote.range.start) ||
            !Number.isInteger(quote.range.end) ||
            quote.range.start < 0 ||
            quote.range.end <= quote.range.start))
      )
        return [];
      seen.add(id);
      return [{ id, quote, question }];
    });
  } catch {
    return [];
  }
};
