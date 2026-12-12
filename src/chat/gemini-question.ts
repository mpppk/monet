export const GEMINI_HOME = "https://gemini.google.com/app";

export const isGeminiConversation = (url: string): boolean =>
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[\w-]+$/.test(url);
