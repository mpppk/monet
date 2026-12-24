import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import type { AgentStatuses } from "../../src/agents/status.ts";
import type { ClaudeStatus } from "../../src/claude/status.ts";
import {
  AUTO_MODELS,
  DEFAULT_RECOMMENDATION_MODEL,
  recommendationBasis,
  resolveRecommendationModel,
} from "../../src/task/recommendation-model.ts";

const ready = (...ids: string[]) => ({
  state: "ready" as const,
  models: ids.map((value) => ({ value, displayName: value, description: "" })),
});
const claude: ClaudeStatus = {
  ...ready("haiku", "sonnet", "opus"),
  path: "claude",
  version: undefined,
  account: {},
};
const agents: AgentStatuses = {
  codex: ready("gpt-6.2-luna", "gpt-6.3-terra", "gpt-6.5-sol"),
  copilot: ready(
    "claude-haiku-4.5",
    "claude-sonnet-4.6",
    "claude-opus-4.9",
    "claude-opus-4.10",
    "another",
  ),
};

test("既定値は従来の Haiku。自動選択は各 AI の系列の最新版", () => {
  expect(
    resolveRecommendationModel(DEFAULT_RECOMMENDATION_MODEL, claude, agents),
  ).toEqual(Result.succeed("haiku"));
  for (const [index, auto] of AUTO_MODELS.entries()) {
    for (const agent of ["claude-code", "copilot", "codex"] as const) {
      const expected =
        agent === "claude-code"
          ? auto.claude
          : agent === "codex"
            ? ["gpt-6.2-luna", "gpt-6.3-terra", "gpt-6.5-sol"][index]
            : ["claude-haiku-4.5", "claude-sonnet-4.6", "claude-opus-4.10"][
                index
              ];
      expect(
        resolveRecommendationModel(
          { agent, model: auto.value },
          claude,
          agents,
        ),
      ).toEqual(Result.succeed(expected ?? ""));
    }
  }
  const basis = recommendationBasis("v1", "env", undefined);
  expect(recommendationBasis("v2", "env", undefined)).not.toBe(basis);
  expect(
    recommendationBasis("v1", "env", { agent: "claude-code", model: "haiku" }),
  ).toBe(basis);
  expect(
    recommendationBasis("v1", "env", { agent: "copilot", model: "another" }),
  ).not.toBe(basis);
});
test("モデルを指定でき、利用できない場合は別のモデルに切り替えない", () => {
  const config = { agent: "copilot" as const, model: "another" };
  expect(resolveRecommendationModel(config, claude, agents)).toEqual(
    Result.succeed("another"),
  );
  expect(
    Result.isFailure(
      resolveRecommendationModel(
        { ...config, model: "missing" },
        claude,
        agents,
      ),
    ),
  ).toBe(true);
  expect(
    resolveRecommendationModel(config, claude, {
      ...agents,
      copilot: { state: "unavailable", reason: "未ログイン", setup: [] },
    }),
  ).toEqual(Result.fail("未ログイン"));
});
