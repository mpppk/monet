import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { Bot } from "lucide-react";
import { useId } from "react";
import type { AgentStatus, AgentStatuses } from "../../agents/status.ts";
import {
  type AgentDefaults,
  type ChatDefaults,
  FALLBACK_CHAT_DEFAULTS,
  type ModelEffort,
  modelSupportsFastMode,
  resolveChatDefaults,
  withRememberedEffort,
} from "../../chat/chat-defaults.ts";
import type { AgentId } from "../../db/schema.ts";

/** 入力欄で扱うモデル・effort・Fast モードの設定。 */
export type AgentRunSettings = ChatDefaults & { fastMode: boolean };

/** AI の表示名（#265）。 */
export const AGENT_NAMES: Record<AgentId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot",
};

const ORDER: readonly AgentId[] = ["claude-code", "codex", "copilot"];

/** AI の状態（Claude Code は Monet 自体の前提なので、いつも使える扱い）。 */
export const agentStatusOf = (
  agents: AgentStatuses | undefined,
  agent: AgentId,
): AgentStatus =>
  agent === "claude-code"
    ? { state: "ready", models: [] }
    : (agents?.[agent] ?? { state: "checking" });

/** AI で選べるモデル。Claude Code は claudeModels（system.status のもの）を使う。 */
export const modelsOfAgent = (
  agents: AgentStatuses | undefined,
  agent: AgentId,
  claudeModels: ModelInfo[],
): ModelInfo[] => {
  if (agent === "claude-code") return claudeModels;
  const status = agentStatusOf(agents, agent);
  return status.state === "ready" ? status.models : [];
};

/**
 * 保存したモデルと effort を、その AI でいま選べるモデルに合わせる。モデルが一覧に無くなっていれば
 * fallback にし、effort がそのモデルで使えなければ既定の effort にする。一覧がまだ無ければ保存値のまま。
 */
const resolveSettings = (
  saved: AgentRunSettings,
  models: readonly ModelInfo[],
  fallback: AgentRunSettings,
  agent: AgentId,
): AgentRunSettings => {
  const fastMode = agent === "codex" && saved.fastMode;
  if (models.length === 0) return { ...saved, fastMode };
  const model = models.find((m) => m.value === saved.model);
  if (model === undefined) {
    const fallbackModel = models.find((m) => m.value === fallback.model);
    return {
      ...fallback,
      fastMode:
        agent === "codex" &&
        fallback.fastMode &&
        modelSupportsFastMode(fallbackModel),
    };
  }
  const efforts =
    model.supportsEffort === true ? (model.supportedEffortLevels ?? []) : [];
  return {
    model: model.value,
    effort:
      saved.effort !== null && (efforts as string[]).includes(saved.effort)
        ? saved.effort
        : null,
    fastMode: fastMode && modelSupportsFastMode(model),
  };
};

/**
 * 新規スレッドで AI を選んだときのモデルと effort・Fast モード。既定の AI とモデル（#554）がその AI のものなら、
 * それを使う。それ以外は、Claude Code は最後に選んだもの（#164）、ほかの AI はその AI の先頭のモデルにする。
 */
export const firstSettingsOfAgent = (
  agents: AgentStatuses | undefined,
  agent: AgentId,
  defaults: ChatDefaults | null | undefined,
  claudeModels: ModelInfo[],
  agentDefaults?: AgentDefaults | null | undefined,
  modelEfforts: readonly ModelEffort[] = [],
): AgentRunSettings => {
  const models = modelsOfAgent(agents, agent, claudeModels);
  const fallback: AgentRunSettings =
    agent === "claude-code"
      ? { ...FALLBACK_CHAT_DEFAULTS, fastMode: false }
      : {
          model: models[0]?.value ?? "default",
          effort: null,
          fastMode:
            agent === "codex" &&
            agentDefaults?.agent === "codex" &&
            agentDefaults.fastMode === true,
        };
  if (agentDefaults != null && agentDefaults.agent === agent) {
    return withRememberedEffort(
      resolveSettings(
        {
          model: agentDefaults.model,
          effort: agentDefaults.effort,
          fastMode: agent === "codex" && agentDefaults.fastMode === true,
        },
        models,
        fallback,
        agent,
      ),
      agent,
      models,
      modelEfforts,
    );
  }
  return withRememberedEffort(
    agent === "claude-code"
      ? { ...resolveChatDefaults(defaults, claudeModels), fastMode: false }
      : fallback,
    agent,
    models,
    modelEfforts,
  );
};

/**
 * 新規スレッドで初めに選んでおく AI（#554）。既定の AI が使えなければ（確認中も）Claude Code にする。
 */
export const defaultAgentOf = (
  agents: AgentStatuses | undefined,
  agentDefaults: AgentDefaults | null | undefined,
): AgentId =>
  agentDefaults != null &&
  agentStatusOf(agents, agentDefaults.agent).state === "ready"
    ? agentDefaults.agent
    : "claude-code";

/** 新規スレッドで初めに選んでおく AI とモデル（#554）。 */
export const defaultRunOf = (
  agents: AgentStatuses | undefined,
  defaults: ChatDefaults | null | undefined,
  claudeModels: ModelInfo[],
  agentDefaults: AgentDefaults | null | undefined,
  modelEfforts: readonly ModelEffort[] = [],
): AgentDefaults => {
  const agent = defaultAgentOf(agents, agentDefaults);
  const settings = firstSettingsOfAgent(
    agents,
    agent,
    defaults,
    claudeModels,
    agentDefaults,
    modelEfforts,
  );
  return {
    agent,
    model: settings.model,
    effort: settings.effort,
    ...(agent === "codex" && settings.fastMode ? { fastMode: true } : {}),
  };
};

/**
 * 新規スレッドの最初の送信の前に、会話に使う AI を選ぶ（#265）。
 * 使えない AI も選択肢に残し、選ぶと理由と設定の手順を出す（AI は切り替えない）。
 */
export const AgentPicker = ({
  agent,
  agents,
  disabled,
  disabledReason,
  currentOnly = false,
  gemini = false,
  onGeminiChange,
  geminiUnavailableReason,
  onChange,
}: {
  agent: AgentId;
  agents: AgentStatuses | undefined;
  disabled?: boolean;
  disabledReason?: string;
  currentOnly?: boolean;
  gemini?: boolean;
  onGeminiChange?: (selected: boolean) => void;
  /** ブラウザ送信が引用・分岐の関連付けなどを保存できない場合の理由。 */
  geminiUnavailableReason?: string;
  onChange: (agent: AgentId) => void;
}) => {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex shrink-0 items-center gap-1 rounded-md text-muted-foreground text-xs"
      title={disabledReason ?? "この会話に使う AI"}
    >
      <Bot aria-hidden className="size-3.5" />
      <select
        id={id}
        aria-label="AI"
        className="h-8 max-w-36 truncate rounded-md bg-transparent px-1 outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
        value={gemini ? "gemini-browser" : agent}
        disabled={disabled}
        onChange={(event) => {
          const selected = event.target.value;
          onGeminiChange?.(selected === "gemini-browser");
          if (selected !== "gemini-browser") onChange(selected as AgentId);
        }}
      >
        {ORDER.map((option) => {
          const status = agentStatusOf(agents, option);
          return (
            <option
              key={option}
              value={option}
              disabled={currentOnly && option !== agent}
            >
              {AGENT_NAMES[option]}
              {status.state === "unavailable"
                ? "（使えません）"
                : status.state === "checking"
                  ? "（確認中）"
                  : ""}
            </option>
          );
        })}
        {(onGeminiChange !== undefined ||
          geminiUnavailableReason !== undefined) && (
          <option
            value="gemini-browser"
            disabled={onGeminiChange === undefined}
            title={geminiUnavailableReason}
          >
            Gemini（ブラウザ）
            {geminiUnavailableReason === undefined
              ? ""
              : `（${geminiUnavailableReason}）`}
          </option>
        )}
      </select>
    </label>
  );
};

/** 選んだ AI に知らせておきたいことがあるか（古い Codex CLI など。#533）。 */
export const hasAgentNotice = (status: AgentStatus): boolean =>
  status.state === "ready" && status.notice !== undefined;

/**
 * 選んだ AI が使えない理由と、使えるようにする手順。使える AI に知らせておきたいこと
 * （古い Codex CLI で新しいモデルが出ないなど。#533）があれば、それを出す。
 */
export const AgentUnavailableNotice = ({
  agent,
  status,
  onDismiss,
}: {
  agent: AgentId;
  status: AgentStatus;
  onDismiss: () => void;
}) =>
  status.state === "ready" && status.notice === undefined ? null : (
    <div
      role="alert"
      className="mx-auto mb-2 flex max-w-3xl flex-col gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm"
    >
      <p className="font-medium">
        {status.state === "ready"
          ? `${AGENT_NAMES[agent]}: ${status.notice}`
          : `${AGENT_NAMES[agent]} は使えません: ${
              status.state === "checking"
                ? "状態を確かめています。しばらくしてから選び直してください。"
                : status.reason
            }`}
      </p>
      {status.state === "unavailable" && status.setup.length > 0 && (
        <ol className="list-decimal pl-5 text-muted-foreground text-xs">
          {status.setup.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      <button
        type="button"
        className="self-end rounded-sm px-2 py-0.5 text-muted-foreground text-xs hover:bg-accent"
        onClick={onDismiss}
      >
        閉じる
      </button>
    </div>
  );
