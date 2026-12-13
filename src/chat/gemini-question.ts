export const GEMINI_HOME = "https://gemini.google.com/app";

export const isGeminiConversation = (url: string): boolean =>
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[\w-]+$/.test(url);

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
