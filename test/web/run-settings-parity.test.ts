import { expect, test } from "bun:test";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type {
  ChatDefaults,
  ModelEffort,
} from "../../src/chat/chat-defaults.ts";
import { selectRunSettings } from "../../src/web/lib/chat-defaults.ts";

test("全入力欄で使うモデル選択は provider別努力とClaudeの選択を記憶しFastは会話だけで保持する", () => {
  const models: ModelInfo[] = [
    {
      value: "model",
      displayName: "Model",
      description: "",
      supportsEffort: true,
      supportedEffortLevels: ["high", "low"],
    },
  ];
  const last: ChatDefaults[] = [];
  const efforts: ModelEffort[] = [];
  const defaults = {
    modelEfforts: [
      {
        agent: "claude-code" as const,
        model: "model",
        effort: "high" as const,
      },
    ],
    choose: (value: ChatDefaults) => last.push(value),
    chooseEffort: (value: ModelEffort) => efforts.push(value),
  };
  const current = { model: "other", effort: null, fastMode: false };
  const selected = selectRunSettings({
    agent: "claude-code",
    current,
    next: { model: "model", effort: null },
    changed: "model",
    models,
    defaults,
  });
  expect(selected).toEqual({ model: "model", effort: "high", fastMode: false });
  expect(last).toEqual([{ model: "model", effort: "high" }]);
  expect(efforts).toEqual([]);
  expect(
    selectRunSettings({
      agent: "claude-code",
      current: selected,
      next: { ...selected, fastMode: true },
      changed: "fastMode",
      models,
      defaults,
    }).fastMode,
  ).toBe(true);
  expect(last).toHaveLength(1);
  expect(efforts).toHaveLength(0);
  selectRunSettings({
    agent: "codex",
    current: selected,
    next: { ...selected, effort: "low" },
    changed: "effort",
    models,
    defaults,
  });
  expect(efforts).toEqual([{ agent: "codex", model: "model", effort: "low" }]);
  expect(last).toHaveLength(1);
});
