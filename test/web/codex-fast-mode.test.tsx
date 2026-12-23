import { describe, expect, test } from "bun:test";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { renderToString } from "react-dom/server";
import type { AgentStatuses } from "../../src/agents/status.ts";
import type { AgentDefaults } from "../../src/chat/chat-defaults.ts";
import {
  agentDefaultsCommand,
  agentDefaultsLabel,
} from "../../src/web/components/agent-defaults-command.tsx";
import {
  defaultRunOf,
  firstSettingsOfAgent,
} from "../../src/web/components/agent-picker.tsx";
import { ModelPicker } from "../../src/web/components/model-picker.tsx";

const CODEX_MODELS: ModelInfo[] = [
  {
    value: "gpt-6.2-astra",
    displayName: "GPT-6.2 Astra",
    description: "",
    supportsEffort: true,
    supportedEffortLevels: ["low", "medium", "high"],
    supportsFastMode: true,
  },
  {
    value: "gpt-6.2-sol",
    displayName: "GPT-6.2 Sol",
    description: "",
    supportsFastMode: false,
  },
];

const AGENTS: AgentStatuses = {
  codex: {
    state: "ready",
    models: CODEX_MODELS,
  },
  copilot: {
    state: "unavailable",
    reason: "未設定",
    setup: [],
  },
};

describe("Codex Fast モード UI", () => {
  test("ModelPicker は Codex の Fast 対応モデルで Fast スイッチを表示する", () => {
    const offHtml = renderToString(
      <ModelPicker
        models={CODEX_MODELS}
        model="gpt-6.2-astra"
        effort={null}
        showFastMode
        fastMode={false}
        onChange={() => {}}
      />,
    );
    expect(offHtml).toContain('aria-label="Fast モード"');
    expect(offHtml).toContain('aria-checked="false"');
    expect(offHtml).toContain('data-fast-mode="off"');

    const onHtml = renderToString(
      <ModelPicker
        models={CODEX_MODELS}
        model="gpt-6.2-astra"
        effort="high"
        showFastMode
        fastMode
        onChange={() => {}}
      />,
    );
    expect(onHtml).toContain('aria-label="Fast モード"');
    expect(onHtml).toContain('aria-checked="true"');
    expect(onHtml).toContain('data-fast-mode="on"');
  });

  test("ModelPicker は Claude Code や Fast 非対応モデルでは Fast スイッチを表示しない", () => {
    const claudeHtml = renderToString(
      <ModelPicker
        models={CODEX_MODELS}
        model="gpt-6.2-astra"
        effort={null}
        showFastMode={false}
        fastMode
        onChange={() => {}}
      />,
    );
    expect(claudeHtml).not.toContain('aria-label="Fast モード"');

    const unsupportedHtml = renderToString(
      <ModelPicker
        models={CODEX_MODELS}
        model="gpt-6.2-sol"
        effort={null}
        showFastMode
        fastMode
        onChange={() => {}}
      />,
    );
    expect(unsupportedHtml).not.toContain('aria-label="Fast モード"');
  });

  test("firstSettingsOfAgent と defaultRunOf は既定の Codex Fast モードを引き継ぎ、非対応モデルではオフにする", () => {
    expect(
      firstSettingsOfAgent(AGENTS, "codex", null, [], {
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
        fastMode: true,
      }),
    ).toEqual({
      model: "gpt-6.2-astra",
      effort: "high",
      fastMode: true,
    });

    expect(
      firstSettingsOfAgent(AGENTS, "codex", null, [], {
        agent: "codex",
        model: "gpt-6.2-sol",
        effort: null,
        fastMode: true,
      }),
    ).toEqual({
      model: "gpt-6.2-sol",
      effort: null,
      fastMode: false,
    });

    expect(
      defaultRunOf(AGENTS, null, [], {
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "medium",
        fastMode: true,
      }),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.2-astra",
      effort: "medium",
      fastMode: true,
    });
  });

  test("agentDefaultsLabel と agentDefaultsCommand で Codex の標準・Fast モードを表示・選択できる", () => {
    expect(
      agentDefaultsLabel(
        {
          agent: "codex",
          model: "gpt-6.2-astra",
          effort: "high",
          fastMode: true,
        },
        AGENTS,
        [],
      ),
    ).toBe("Codex / GPT-6.2 Astra（effort: 高・Fast）");

    expect(
      agentDefaultsLabel(
        {
          agent: "codex",
          model: "gpt-6.2-astra",
          effort: null,
          fastMode: true,
        },
        AGENTS,
        [],
      ),
    ).toBe("Codex / GPT-6.2 Astra（Fast）");

    const chosen: (AgentDefaults | null)[] = [];
    const cmd = agentDefaultsCommand({
      current: {
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
        fastMode: false,
      },
      explicit: true,
      agents: AGENTS,
      claudeModels: [],
      onChoose: (next) => chosen.push(next),
    });

    const codexItem = cmd.submenu?.items.find(
      (item) => item.id === "agent-defaults:codex",
    );
    const astraItem = codexItem?.submenu?.items.find(
      (item) => item.id === "agent-defaults:codex:gpt-6.2-astra",
    );
    const solItem = codexItem?.submenu?.items.find(
      (item) => item.id === "agent-defaults:codex:gpt-6.2-sol",
    );

    // Fast 対応モデルは「標準 / Fast モード」のサブメニューを持つ
    expect(astraItem?.submenu?.items.map((i) => i.label)).toEqual([
      "標準",
      "Fast モード",
    ]);
    astraItem?.submenu?.items.find((i) => i.id.endsWith(":fast"))?.run();
    astraItem?.submenu?.items.find((i) => i.id.endsWith(":standard"))?.run();

    // Fast 非対応モデルはサブメニューなしで直接選ぶ
    expect(solItem?.submenu).toBeUndefined();
    solItem?.run();

    expect(chosen).toEqual([
      {
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
        fastMode: true,
      },
      {
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
        fastMode: false,
      },
      {
        agent: "codex",
        model: "gpt-6.2-sol",
        effort: null,
      },
    ]);
  });
});

test("Claude FastはSDKの対応と解決モデルを明示した場合のみ、費用の説明をtitleに表示する", () => {
  const aliases: ModelInfo[] = [
    {
      value: "opus",
      resolvedModel: "claude-opus-5-5",
      displayName: "Opus",
      description: "",
      supportsFastMode: true,
    },
    {
      value: "default",
      displayName: "Default",
      description: "",
      supportsFastMode: true,
    },
    {
      value: "sonnet",
      displayName: "Sonnet",
      description: "",
      supportsFastMode: false,
    },
    { value: "unknown", displayName: "Unknown", description: "" },
  ];
  const render = (model: string, fastMode: boolean) =>
    renderToString(
      <ModelPicker
        models={aliases}
        model={model}
        effort={null}
        claudeFastMode
        fastMode={fastMode}
        onChange={() => {}}
      />,
    );
  expect(render("opus", false)).toContain('aria-checked="false"');
  expect(render("opus", false)).not.toContain("通常枠外の追加クレジット");
  expect(render("opus", false)).toContain(
    'title="Claude Fast: 通常利用枠とは別の追加クレジットを消費します"',
  );
  expect(render("opus", true)).toContain('aria-checked="true"');
  for (const model of ["default", "sonnet", "unknown", "missing"]) {
    expect(render(model, true)).not.toContain('aria-label="Fast モード"');
  }
});
