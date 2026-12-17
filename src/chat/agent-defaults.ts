/**
 * 既定の AI とモデル（#554）のうち、サーバで使うもの（保存値の読み取りと、AI の状態との照合）。
 */
import { Result } from "@praha/byethrow";
import {
  AGENT_LABELS,
  type AgentStatuses,
  modelSupportsFastMode,
} from "../agents/status.ts";
import { AGENT_IDS, type AgentId } from "../db/schema.ts";
import type { AgentDefaults } from "./chat-defaults.ts";
import type { Effort } from "./chat-service.ts";

/** 保存値を読む。形が違えば（古い・壊れた値）未設定として扱う。 */
export const parseAgentDefaults = (value: unknown): AgentDefaults | null => {
  if (typeof value !== "object" || value === null) return null;
  const { agent, model, effort, fastMode } = value as Record<string, unknown>;
  if (
    !(AGENT_IDS as readonly unknown[]).includes(agent) ||
    typeof model !== "string" ||
    model === "" ||
    !(effort === null || typeof effort === "string") ||
    !(fastMode === undefined || typeof fastMode === "boolean")
  ) {
    return null;
  }
  return {
    agent: agent as AgentId,
    model,
    effort: effort as Effort | null,
    ...(agent === "codex" && fastMode === true ? { fastMode: true } : {}),
  };
};

/**
 * 既定の AI とモデルを、いまの AI の状態に合わせる（サーバの自動実行で使う）。
 * - Claude Code 以外の AI が使えなければ、理由を返す
 * - モデルが一覧に無くなっていれば、その AI の先頭のモデルにする（effort は既定に戻す）
 * - effort がそのモデルで使えなければ既定の effort にする
 * - Codex の Fast モードは、そのモデルが対応しているときだけ有効にする
 */
export const resolveAgentDefaults = (
  defaults: AgentDefaults,
  agents: AgentStatuses,
): Result.Result<AgentDefaults, string> => {
  if (defaults.agent === "claude-code") {
    return Result.succeed({
      agent: defaults.agent,
      model: defaults.model,
      effort: defaults.effort,
    });
  }
  const status = agents[defaults.agent];
  const label = AGENT_LABELS[defaults.agent];
  if (status.state === "checking") {
    return Result.fail(
      `既定の AI（${label}）の状態を確かめています。しばらくしてからもう一度お試しください。`,
    );
  }
  if (status.state === "unavailable") {
    return Result.fail(
      [
        `既定の AI（${label}）を使えません: ${status.reason}`,
        ...status.setup.map((step) => `- ${step}`),
      ].join("\n"),
    );
  }
  if (status.models.length === 0) {
    return Result.succeed({
      agent: defaults.agent,
      model: defaults.model,
      effort: defaults.effort,
      ...(defaults.agent === "codex" && defaults.fastMode === true
        ? { fastMode: true }
        : {}),
    });
  }
  const model =
    status.models.find((m) => m.value === defaults.model) ?? status.models[0];
  if (model === undefined) return Result.succeed(defaults);
  const efforts =
    model.supportsEffort === true ? (model.supportedEffortLevels ?? []) : [];
  return Result.succeed({
    agent: defaults.agent,
    model: model.value,
    effort:
      model.value === defaults.model &&
      defaults.effort !== null &&
      (efforts as string[]).includes(defaults.effort)
        ? defaults.effort
        : null,
    ...(defaults.agent === "codex" &&
    defaults.fastMode === true &&
    modelSupportsFastMode(model)
      ? { fastMode: true }
      : {}),
  });
};
