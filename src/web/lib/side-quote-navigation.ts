import { useState } from "react";
import type { AnswerQuote } from "../../chat/quote.ts";

/** Quote navigation is addressed to a specific displayed conversation, never an arbitrary main pane. */
export const useSideQuoteNavigation = () => {
  const [target, setTarget] = useState<{
    key: string;
    quote: AnswerQuote;
    chatId: string;
    nonce: number;
  }>();
  return {
    focus: (key: string, quote: AnswerQuote, chatId: string) =>
      setTarget({ key, quote, chatId, nonce: Math.random() }),
    focusFor: (key: string) => (target?.key === key ? target : undefined),
    onResult: (nonce: number) =>
      setTarget((current) => (current?.nonce === nonce ? undefined : current)),
  };
};
