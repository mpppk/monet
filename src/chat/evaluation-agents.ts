import type { AgentId } from "../db/schema.ts";

export const supportsEvaluationReplay = (agent: AgentId) =>
  agent === "claude-code" || agent === "copilot";
