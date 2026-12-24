import { Result } from "@praha/byethrow";
import type { AgentStatuses } from "../agents/status.ts";
import type { ClaudeStatus } from "../claude/status.ts";
import type { AgentId } from "../db/schema.ts";

export type RecommendationModel = { agent: AgentId; model: string };
export const DEFAULT_RECOMMENDATION_MODEL: RecommendationModel = {
  agent: "claude-code",
  model: "auto-light",
};

export const AUTO_MODELS = [
  {
    value: "auto-light",
    displayName: "Auto(Light)",
    claude: "haiku",
    codex: "luna",
  },
  {
    value: "auto-mid",
    displayName: "Auto(Mid)",
    claude: "sonnet",
    codex: "terra",
  },
  {
    value: "auto-high",
    displayName: "Auto(High)",
    claude: "opus",
    codex: "sol",
  },
] as const;

export const resolveRecommendationModel = (
  { agent, model }: RecommendationModel,
  claude: ClaudeStatus,
  agents: AgentStatuses,
): Result.Result<string, string> => {
  const status = agent === "claude-code" ? claude : agents[agent];
  if (status.state === "checking")
    return Result.fail(
      "推奨アクションの AI を確認中です。しばらくしてから再試行してください。",
    );
  if (status.state === "unavailable") return Result.fail(status.reason);
  if (status.state !== "ready") return Result.fail(status.message);
  const auto = AUTO_MODELS.find((option) => option.value === model);
  const series = agent === "codex" ? auto?.codex : auto?.claude;
  // Claude Code の系列エイリアスは CLI が最新版に解決する。
  if (agent === "claude-code" && series) return Result.succeed(series);
  const selected =
    series === undefined
      ? status.models.find((m) => m.value === model)
      : status.models
          .filter((m) =>
            new RegExp(`\\b${series}\\b`, "i").test(
              `${m.value} ${m.displayName}`,
            ),
          )
          .sort((a, b) =>
            b.value.localeCompare(a.value, "en", { numeric: true }),
          )[0];
  return selected
    ? Result.succeed(selected.value)
    : Result.fail(
        `推奨アクションのモデル「${series ?? model}」が見つかりません。一般設定で選び直してください。`,
      );
};

export type RecommendationModelStatus =
  | { agent: AgentId; model: string; error?: undefined }
  | { error: string };
/** 通常の候補は生成ルールが変わったときも作り直す。モデル指定なしは既定の Haiku と同じ。 */
export const recommendationBasis = (
  promptVersion: string | null,
  environment: string,
  model: RecommendationModelStatus | undefined,
) =>
  JSON.stringify([
    promptVersion,
    environment,
    model && model.error === undefined ? model.agent : "claude-code",
    model && model.error === undefined ? model.model : "haiku",
  ]);
