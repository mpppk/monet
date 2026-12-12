import type { AgentId } from "../db/schema.ts";

/** 評価ケースを再実行できる AI（#721）。どの AI のケースも、その AI の新しいセッションで答え直す。 */
export const supportsEvaluationReplay = (agent: AgentId) =>
  agent === "claude-code" || agent === "copilot" || agent === "codex";
