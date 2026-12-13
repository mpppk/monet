export const GEMINI_HOME = "https://gemini.google.com/app";

const GEMINI_CONVERSATION_RE =
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/([\w-]+)$/;

export const isGeminiConversation = (url: string): boolean =>
  GEMINI_CONVERSATION_RE.test(url);

/** Gemini の会話 URL から会話 ID を取り出す（/u/<n>/ の有無・クエリ・ハッシュを吸収する。#791）。 */
export const geminiConversationId = (url: string): string | null => {
  const withoutQuery = url.trim().split(/[?#]/)[0] ?? "";
  return GEMINI_CONVERSATION_RE.exec(withoutQuery)?.[1] ?? null;
};

export type GeminiQuestion = {
  question: string;
  content: string;
  openedAt: number;
  tracking?: boolean;
  url?: string;
};
export const geminiQuestionOf = (message: { parts: readonly unknown[] }) => {
  const part = message.parts[0] as
    | { type?: string; data?: GeminiQuestion }
    | undefined;
  return part?.type === "data-gemini-question" &&
    typeof part.data?.question === "string" &&
    typeof part.data.content === "string"
    ? part.data
    : undefined;
};
export const geminiMessage = (id: string, data: GeminiQuestion) => ({
  id,
  role: "assistant" as const,
  parts: [{ type: "data-gemini-question" as const, data }],
});
