import { expect, test } from "bun:test";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { AgentStatuses } from "../../src/agents/status.ts";
import {
  type ModelEffort,
  withRememberedEffort,
} from "../../src/chat/chat-defaults.ts";
import {
  defaultRunOf,
  firstSettingsOfAgent,
} from "../../src/web/components/agent-picker.tsx";

const models: ModelInfo[] = [
  {
    value: "same",
    displayName: "Same",
    description: "",
    supportsEffort: true,
    supportedEffortLevels: ["low", "high"],
  },
  {
    value: "other",
    displayName: "Other",
    description: "",
    supportsEffort: true,
    supportedEffortLevels: ["max"],
  },
];
const agents: AgentStatuses = {
  codex: { state: "ready", models },
  copilot: { state: "unavailable", reason: "", setup: [] },
};
const memory: ModelEffort[] = [
  { agent: "claude-code", model: "same", effort: "high" },
  { agent: "codex", model: "same", effort: null },
  { agent: "codex", model: "other", effort: "max" },
];

test("保存値は provider とモデルの組ごと。明示的な既定も復元する", () => {
  expect(
    firstSettingsOfAgent(
      agents,
      "claude-code",
      { model: "same", effort: "low" },
      models,
      null,
      memory,
    ),
  ).toEqual({ model: "same", effort: "high", fastMode: false });
  expect(
    defaultRunOf(
      agents,
      null,
      models,
      { agent: "codex", model: "same", effort: "high" },
      memory,
    ),
  ).toEqual({ agent: "codex", model: "same", effort: null });
  expect(
    firstSettingsOfAgent(
      agents,
      "codex",
      null,
      models,
      { agent: "codex", model: "other", effort: null },
      memory,
    ),
  ).toEqual({ model: "other", effort: "max", fastMode: false });
});
test("非対応 effort は既定にし、未記録の明示設定と Fast は維持する", () => {
  const settings = { model: "same", effort: "low" as const, fastMode: true };
  expect(
    withRememberedEffort(settings, "codex", models, [
      { agent: "codex", model: "same", effort: "max" },
    ]),
  ).toEqual({ ...settings, effort: null });
  expect(withRememberedEffort(settings, "copilot", models, memory)).toEqual(
    settings,
  );
  expect(withRememberedEffort(settings, "claude-code", [], memory)).toEqual({
    ...settings,
    effort: "high",
  });
  expect(
    defaultRunOf(agents, null, models, {
      agent: "codex",
      model: "same",
      effort: "low",
    }),
  ).toEqual({ agent: "codex", model: "same", effort: "low" });
});
