import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { AgentId } from "../db/schema.ts";

/** Claude は SDK が明示的に対応すると返したモデルだけを許可する。 */
export const claudeFastModel = (
  model: ModelInfo | undefined,
): string | undefined => {
  if (model?.supportsFastMode !== true) return undefined;
  // エイリアスが別モデルに解決されることを避けるため、現在の正確なモデルを指定する。
  const resolved = model.resolvedModel ?? model.value;
  return resolved.startsWith("claude-") ? resolved : undefined;
};

export const claudeFastModelOf = (
  models: readonly ModelInfo[],
  selected: string,
): string | undefined =>
  claudeFastModel(models.find((model) => model.value === selected));

export const isFastModeAgent = (agent: AgentId): boolean =>
  agent === "codex" || agent === "claude-code";
