import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { AgentId } from "../db/schema.ts";
import type { Effort } from "./chat-service.ts";

/** 新規スレッドの初期値にする、最後に選んだモデルと effort（#164）。 */
export type ChatDefaults = { model: string; effort: Effort | null };

/** AI・モデル別に利用者が明示的に選んだ effort（#1038）。null も記録する。 */
export type ModelEffort = { agent: AgentId } & ChatDefaults;

export const rememberModelEffort = (
  current: readonly ModelEffort[],
  next: ModelEffort,
): ModelEffort[] => [
  ...current.filter(
    (entry) => entry.agent !== next.agent || entry.model !== next.model,
  ),
  next,
];

/** 記録がある場合だけ初期値を置き換え、非対応の値は既定に戻す。Fast の設定には触らない。 */
export const withRememberedEffort = <T extends ChatDefaults>(
  settings: T,
  agent: AgentId,
  models: readonly ModelInfo[],
  remembered: readonly ModelEffort[],
): Omit<T, "effort"> & Pick<ChatDefaults, "effort"> => {
  const entry = remembered.find(
    (entry) => entry.agent === agent && entry.model === settings.model,
  );
  if (entry === undefined) return settings;
  const model = models.find((model) => model.value === settings.model);
  const supported =
    model?.supportsEffort === true &&
    (model.supportedEffortLevels ?? []).some(
      (effort) => effort === entry.effort,
    );
  return {
    ...settings,
    effort: models.length === 0 || supported ? entry.effort : null,
  };
};

/** 保存値がないときに使う、従来の既定値。 */
export const FALLBACK_CHAT_DEFAULTS: ChatDefaults = {
  model: "default",
  effort: null,
};

/**
 * モデルが Fast モードを選べるか（Codex 向け）。
 * 明示的に非対応（false）と分かっているモデルだけ無効にし、未提供（undefined）の CLI では選択可能にする。
 */
export const modelSupportsFastMode = (
  model: Pick<ModelInfo, "supportsFastMode"> | undefined,
): boolean => model?.supportsFastMode !== false;

/**
 * 保存した初期値を、いま選べるモデルに合わせる。
 * - モデルが一覧に無くなっていれば既定のモデルにする
 * - effort がそのモデルで使えなければ既定の effort にする
 * - モデルの一覧がまだ無い（取得前・取得失敗）ときは、保存値をそのまま使う
 */
export const resolveChatDefaults = (
  saved: ChatDefaults | null | undefined,
  models: readonly ModelInfo[],
): ChatDefaults => {
  if (saved == null) return FALLBACK_CHAT_DEFAULTS;
  if (models.length === 0) return saved;
  const model = models.find((m) => m.value === saved.model);
  if (model === undefined) return FALLBACK_CHAT_DEFAULTS;
  const efforts =
    model.supportsEffort === true ? (model.supportedEffortLevels ?? []) : [];
  return {
    model: model.value,
    effort:
      saved.effort !== null && (efforts as string[]).includes(saved.effort)
        ? saved.effort
        : null,
  };
};

/**
 * コマンドパレットで選んだ、既定の AI とモデル（#554）。新規スレッド・タスク管理スレッド・
 * 推奨アクションの自動実行に使う。
 */
export type AgentDefaults = {
  agent: AgentId;
  model: string;
  effort: Effort | null;
  /** Codex の Fast モードを使うか（Codex かつオンのとき true）。 */
  fastMode?: boolean;
};

/**
 * 実行に使う AI とモデル。既定の AI とモデルを設定していなければ、Claude Code と、
 * 最後に選んだモデルと effort（#164）を使う。
 */
export const agentDefaultsOf = (
  saved: AgentDefaults | null | undefined,
  claude: ChatDefaults | null | undefined,
): AgentDefaults =>
  saved ?? { agent: "claude-code", ...(claude ?? FALLBACK_CHAT_DEFAULTS) };
