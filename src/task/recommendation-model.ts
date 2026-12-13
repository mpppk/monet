import type { AgentId } from "../db/schema.ts";

export type RecommendationModel = { agent: AgentId; model: string };
export const DEFAULT_RECOMMENDATION_MODEL: RecommendationModel = {
  agent: "claude-code",
  model: "auto-light",
};
