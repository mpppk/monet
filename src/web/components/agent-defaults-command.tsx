import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { Bot, Check, Cpu, RotateCcw } from "lucide-react";
import type { AgentStatuses } from "../../agents/status.ts";
import type { AgentDefaults } from "../../chat/chat-defaults.ts";
import type { AgentId } from "../../db/schema.ts";
import { AGENT_NAMES, agentStatusOf, modelsOfAgent } from "./agent-picker.tsx";
import type { CommandItem } from "./command-palette.tsx";
import { EFFORT_LABELS } from "./model-picker.tsx";

const AGENT_ORDER: readonly AgentId[] = ["claude-code", "codex", "copilot"];

/** モデルの表示名（一覧に無ければ id のまま）。 */
const modelName = (models: readonly ModelInfo[], model: string): string =>
  models.find((m) => m.value === model)?.displayName ??
  (model === "default" ? "既定のモデル" : model);

/** 「Codex / GPT-6.2 Astra（effort: 高）」のような、AI とモデルの表示。 */
export const agentDefaultsLabel = (
  defaults: AgentDefaults,
  agents: AgentStatuses | undefined,
  claudeModels: ModelInfo[],
): string =>
  `${AGENT_NAMES[defaults.agent]} / ${modelName(
    modelsOfAgent(agents, defaults.agent, claudeModels),
    defaults.model,
  )}${defaults.effort === null ? "" : `（effort: ${EFFORT_LABELS[defaults.effort]}）`}`;

/**
 * コマンドパレットの「デフォルトで使うAI・モデルを設定」（#554）。AI を選んでから、その AI のモデルを選ぶ。
 * 使えない AI は理由を出して選べなくする。選んだ組み合わせを、アプリ全体の既定として保存する。
 */
export const agentDefaultsCommand = ({
  current,
  explicit,
  agents,
  claudeModels,
  onChoose,
}: {
  /** いま使っている既定の AI とモデル（未設定なら Claude Code と最後に選んだモデル）。 */
  current: AgentDefaults;
  /** 既定の AI とモデルを明示的に設定したか。 */
  explicit: boolean;
  agents: AgentStatuses | undefined;
  claudeModels: ModelInfo[];
  /** null は未設定に戻す（Claude Code と最後に選んだモデル）。 */
  onChoose: (next: AgentDefaults | null) => void;
}): CommandItem => {
  const currentLabel = agentDefaultsLabel(current, agents, claudeModels);
  return {
    id: "agent-defaults",
    label: "デフォルトで使うAI・モデルを設定",
    detail: explicit
      ? `現在: ${currentLabel}`
      : `現在: ${currentLabel}（初期値）`,
    keywords: [
      "AI",
      "モデル",
      "デフォルト",
      "既定",
      "初期値",
      "設定",
      "Claude Code",
      "Codex",
      "GitHub Copilot",
      "model",
      "agent",
      "default",
    ],
    icon: <Bot />,
    submenu: {
      placeholder: "AI の名前を入力（例: Codex）",
      items: [
        ...AGENT_ORDER.map((agent): CommandItem => {
          const status = agentStatusOf(agents, agent);
          const models = modelsOfAgent(agents, agent, claudeModels);
          const isCurrent = agent === current.agent;
          const unavailable =
            status.state === "unavailable"
              ? `使えません: ${status.reason}`
              : status.state === "checking"
                ? "状態を確認中"
                : undefined;
          // Claude Code のモデル一覧をまだ取れていなければ、既定のモデルだけ選べるようにする
          const choices: readonly Pick<ModelInfo, "value" | "displayName">[] =
            models.length > 0
              ? models
              : agent === "claude-code"
                ? [{ value: "default", displayName: "既定のモデル" }]
                : [];
          return {
            id: `agent-defaults:${agent}`,
            label: AGENT_NAMES[agent],
            detail:
              unavailable ??
              (isCurrent ? "現在の設定" : `${choices.length} 個のモデル`),
            keywords: [agent],
            icon: isCurrent ? <Check /> : <Bot />,
            disabled: unavailable !== undefined || choices.length === 0,
            ...(unavailable !== undefined || choices.length === 0
              ? {}
              : {
                  submenu: {
                    placeholder: "モデル名を入力",
                    items: choices.map((model): CommandItem => {
                      const selected =
                        isCurrent && model.value === current.model;
                      return {
                        id: `agent-defaults:${agent}:${model.value}`,
                        label: model.displayName,
                        detail: selected ? "現在の設定" : undefined,
                        keywords: [model.value],
                        icon: selected ? <Check /> : <Cpu />,
                        run: () =>
                          onChoose({
                            agent,
                            model: model.value,
                            // 同じモデルを選び直したときは effort を残す。モデルを変えたら既定の effort
                            effort: selected ? current.effort : null,
                          }),
                      };
                    }),
                  },
                }),
            run: () => {},
          };
        }),
        ...(explicit
          ? [
              {
                id: "agent-defaults:reset",
                label: "初期値に戻す",
                detail: "Claude Code と、最後に選んだモデル",
                keywords: ["初期値", "リセット", "戻す", "reset"],
                icon: <RotateCcw />,
                run: () => onChoose(null),
              } satisfies CommandItem,
            ]
          : []),
      ],
    },
    run: () => {},
  };
};
