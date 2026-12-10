/** 回答の最後のモデル呼び出しで観測したプロンプトキャッシュ（#682）。 */
export type ProviderPromptCacheObservation = {
  source: "codex" | "copilot";
  observedAt: number;
  /** SDK が報告した期限（エポックミリ秒）。 */
  expiresAt?: number;
  model?: string;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  uncachedInputTokens?: number;
};
