/**
 * Claude Code 以外の AI（Codex・GitHub Copilot）が使えるかどうか（#265）。
 * 起動時に 1 回だけ調べ、選択画面と送信時に、使えない理由と設定の手順を出す。
 */
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import type { Model as CopilotModel } from "@microsoft/copilot-sdk";
import { Result } from "@praha/byethrow";
import type { AgentId } from "../db/schema.ts";
import {
  type CodexAppServer,
  type CodexAppServerError,
  codexVersionOf,
  connectCodex,
  type SpawnAppServer,
  spawnCodexAppServer,
} from "../provider/codex/app-server.ts";
import {
  type CreateCopilotClient,
  createCopilotClient,
} from "../provider/copilot/client.ts";

/** UI に返す、AI の状態。 */
export type AgentStatus =
  | { state: "checking" }
  | {
      state: "ready";
      models: ModelInfo[];
      /** 使えるが、知らせておきたいこと（古い Codex CLI で新しいモデルが出ないなど。#533）。 */
      notice?: string | undefined;
    }
  | {
      state: "unavailable";
      /** 使えない理由。 */
      reason: string;
      /** 使えるようにする手順。 */
      setup: string[];
    };

export type AgentStatuses = Record<
  Exclude<AgentId, "claude-code">,
  AgentStatus
>;

/** AI の表示名。 */
export const AGENT_LABELS: Record<AgentId, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  copilot: "GitHub Copilot",
};

const CODEX_INSTALL = [
  "Codex CLI をインストールする（例: `npm install -g @openai/codex` または `brew install codex`）",
  "ターミナルで `codex login` を実行してログインする",
  "Monet を起動し直す",
];

const COPILOT_INSTALL = [
  "GitHub Copilot CLI をインストールする（例: `npm install -g @github/copilot`）",
  "ターミナルで `copilot` を起動し、`/login` でログインする",
  "Monet を起動し直す",
];

/** Codex の effort のうち、Monet で選べるもの。 */
const EFFORTS = new Set(["low", "medium", "high", "xhigh"]);

export type CodexModel = {
  model: string;
  displayName: string;
  description: string;
  hidden: boolean;
  supportedReasoningEfforts: { reasoningEffort: string }[];
  isDefault: boolean;
  /** モデルが対応するサービスティア（新しい Codex CLI）。 */
  serviceTiers?: { id: string; name?: string; description?: string }[];
  /** モデルが対応する速度ティア（旧フィールド）。 */
  additionalSpeedTiers?: string[];
};

/** Fast モードとして扱う Codex のサービスティア ID。 */
const isCodexFastTier = (id: string): boolean =>
  id === "fast" || id === "priority";

/**
 * Codex のモデル定義から Fast モード対応の有無を判定する。
 * `serviceTiers` / `additionalSpeedTiers` を返さない古い CLI では undefined（不明）を返す。
 */
const codexModelSupportsFastMode = (model: CodexModel): boolean | undefined => {
  if (Array.isArray(model.serviceTiers)) {
    return model.serviceTiers.some((tier) => isCodexFastTier(tier.id));
  }
  if (Array.isArray(model.additionalSpeedTiers)) {
    return model.additionalSpeedTiers.some(isCodexFastTier);
  }
  return undefined;
};

/**
 * モデルが Fast モードを選べるか（Codex 向け）。
 * 明示的に非対応（false）と分かっているモデルだけ無効にし、未提供（undefined）の CLI では選択可能にする。
 */
export const modelSupportsFastMode = (
  model: Pick<ModelInfo, "supportsFastMode"> | undefined,
): boolean => model?.supportsFastMode !== false;

/** Codex で選べるモデルの系列（#533）。この順に並べる（既定のモデルは先頭）。 */
export const CODEX_MODEL_SERIES = ["astra", "sol", "terra", "luna"] as const;
export type CodexModelSeries = (typeof CODEX_MODEL_SERIES)[number];

/** GPT-6.2 Astra・GPT-6.2 Sol を一覧に返す Codex CLI のバージョン（#533）。 */
export const CODEX_MIN_VERSION_FOR_GPT_6_2 = "0.166.0";

/** `1.2.3` を数の並びにする。 */
const versionParts = (version: string): number[] =>
  version.split(".").map((part) => Number.parseInt(part, 10) || 0);

/** バージョン（数の並び）を比べる。a が新しければ正。 */
const compareVersions = (a: readonly number[], b: readonly number[]) => {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
};

/**
 * モデルの系列とバージョン（#533）。`gpt-6.2-astra`（表示名なら `GPT-6.2 Astra`・`GPT-6.2-Astra`）を
 * 系列 astra・バージョン 6.2 と読む。4 系列のどれでもなければ undefined。
 */
export const codexModelSeriesOf = (
  model: Pick<CodexModel, "model" | "displayName">,
): { series: CodexModelSeries; version: number[] } | undefined => {
  for (const name of [model.model, model.displayName]) {
    const match = /^gpt-(\d+(?:\.\d+)*)-([a-z]+)$/.exec(
      name.trim().toLowerCase().replace(/\s+/g, "-"),
    );
    const series = CODEX_MODEL_SERIES.find((s) => s === match?.[2]);
    if (match?.[1] !== undefined && series !== undefined) {
      return { series, version: versionParts(match[1]) };
    }
  }
  return undefined;
};

/**
 * 表示対象（hidden でない）のモデルから、astra・sol・terra・luna の各系列の最新版を 1 件ずつ選ぶ（#533）。
 * 表示対象のモデルが無い系列は出さない。4 系列以外のモデルは出さない。
 * 既定のモデルを先頭にし、ほかは系列の順に並べる。
 */
export const latestCodexModels = (
  models: readonly CodexModel[],
): CodexModel[] => {
  const latest = new Map<
    CodexModelSeries,
    { model: CodexModel; version: number[] }
  >();
  for (const model of models) {
    if (model.hidden) continue;
    const parsed = codexModelSeriesOf(model);
    if (parsed === undefined) continue;
    const current = latest.get(parsed.series);
    if (
      current === undefined ||
      compareVersions(parsed.version, current.version) > 0
    ) {
      latest.set(parsed.series, { model, version: parsed.version });
    }
  }
  return CODEX_MODEL_SERIES.flatMap((series) => {
    const found = latest.get(series);
    return found === undefined ? [] : [found.model];
  }).sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
};

/**
 * Codex のモデル一覧を、Claude Code と同じ形（ModelInfo）にする。各系列の最新版だけを選び（#533）、
 * 既定のモデルを先頭にする。
 */
export const toModelInfos = (models: readonly CodexModel[]): ModelInfo[] =>
  latestCodexModels(models).map((model) => {
    const efforts = model.supportedReasoningEfforts
      .map((option) => option.reasoningEffort)
      .filter((effort) => EFFORTS.has(effort));
    const supportsFastMode = codexModelSupportsFastMode(model);
    return {
      value: model.model,
      displayName: model.displayName,
      description: model.description,
      supportsEffort: efforts.length > 0,
      supportedEffortLevels: efforts as ModelInfo["supportedEffortLevels"],
      ...(supportsFastMode === undefined ? {} : { supportsFastMode }),
    } as ModelInfo;
  });

/** model/list を、nextCursor が返る間は後続のページも読んで、すべて返す（#533）。 */
const MAX_MODEL_PAGES = 20;
const listCodexModels = async (
  server: CodexAppServer,
): Promise<Result.Result<CodexModel[], CodexAppServerError>> => {
  const models: CodexModel[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_MODEL_PAGES; page++) {
    const listed = await server.request<{
      data: CodexModel[];
      nextCursor?: string | null;
    }>("model/list", cursor === undefined ? {} : { cursor });
    if (Result.isFailure(listed)) return listed;
    models.push(...listed.value.data);
    const next = listed.value.nextCursor;
    if (typeof next !== "string" || next === "" || next === cursor) break;
    cursor = next;
  }
  return Result.succeed(models);
};

/**
 * Codex CLI が古く、GPT-6.2 Astra・GPT-6.2 Sol が一覧に出ないときの案内（#533）。
 * バージョンが読めない・十分に新しいときは undefined。
 */
export const codexVersionNotice = (
  version: string | undefined,
): string | undefined =>
  version !== undefined &&
  compareVersions(
    versionParts(version),
    versionParts(CODEX_MIN_VERSION_FOR_GPT_6_2),
  ) < 0
    ? `Codex CLI ${version} では GPT-6.2 Astra・GPT-6.2 Sol を選べません。${CODEX_MIN_VERSION_FOR_GPT_6_2} 以降に更新してから（例: \`npm install -g @openai/codex@latest\` または \`brew upgrade codex\`）、Monet を起動し直してください。`
    : undefined;

/** Codex を調べる（インストール・ログイン・モデル一覧）。 */
export const probeCodex = async (deps: {
  which: () => string | null;
  spawn?: SpawnAppServer;
  clientVersion: string;
}): Promise<AgentStatus> => {
  const path = deps.which();
  if (path === null) {
    return {
      state: "unavailable",
      reason: "Codex CLI（`codex`）が見つかりません。",
      setup: CODEX_INSTALL,
    };
  }
  const connected = await connectCodex(
    deps.spawn ?? spawnCodexAppServer(path),
    deps.clientVersion,
  );
  if (Result.isFailure(connected)) {
    return {
      state: "unavailable",
      reason: `Codex に接続できませんでした（${connected.error.message}）。`,
      setup: CODEX_INSTALL,
    };
  }
  const server: CodexAppServer = connected.value;
  try {
    const account = await server.request<{ account: unknown }>(
      "account/read",
      {},
    );
    if (Result.isFailure(account) || account.value.account == null) {
      return {
        state: "unavailable",
        reason: "Codex にログインしていません。",
        setup: [
          "ターミナルで `codex login` を実行してログインする",
          "Monet を起動し直す",
        ],
      };
    }
    const models = await listCodexModels(server);
    if (Result.isFailure(models)) {
      return {
        state: "unavailable",
        reason: `Codex のモデル一覧を取得できませんでした（${models.error.message}）。`,
        setup: CODEX_INSTALL,
      };
    }
    const infos = toModelInfos(models.value);
    const notice = codexVersionNotice(codexVersionOf(server.userAgent));
    return infos.length === 0
      ? {
          state: "unavailable",
          reason:
            "Codex で使えるモデル（Astra・Sol・Terra・Luna）がありません。",
          setup: [
            ...(notice === undefined ? [] : [notice]),
            "Codex のプランと設定を確認する",
          ],
        }
      : {
          state: "ready",
          models: infos,
          ...(notice === undefined ? {} : { notice }),
        };
  } finally {
    server.close();
  }
};

const COPILOT_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

export const copilotModelInfos = (
  models: readonly CopilotModel[],
): ModelInfo[] =>
  models
    .filter((model) => model.policy?.state !== "disabled")
    .map((model) => {
      const efforts = COPILOT_EFFORTS.filter((effort) =>
        model.supportedReasoningEfforts?.includes(effort),
      );
      return {
        value: model.id,
        displayName: model.name,
        description: model.vendor ?? "",
        supportsEffort: efforts.length > 0,
        supportedEffortLevels: efforts,
      };
    });

/** GitHub Copilot CLI のインストール・ログイン・利用できるモデルを調べる。 */
export const probeCopilot = async (deps: {
  which: () => string | null;
  createClient?: CreateCopilotClient;
}): Promise<AgentStatus> => {
  const path = deps.which();
  if (path === null) {
    return {
      state: "unavailable",
      reason: "GitHub Copilot CLI（`copilot`）が見つかりません。",
      setup: COPILOT_INSTALL,
    };
  }

  const client = deps.createClient?.() ?? createCopilotClient(path);
  try {
    await client.start();
    if (!(await client.getAuthStatus()).isAuthenticated) {
      return {
        state: "unavailable",
        reason: "GitHub Copilot にログインしていません。",
        setup: COPILOT_INSTALL.slice(1),
      };
    }
    const models = copilotModelInfos(await client.listModels());
    return models.length === 0
      ? {
          state: "unavailable",
          reason: "GitHub Copilot で使えるモデルがありません。",
          setup: ["GitHub Copilot のプランとモデルの利用設定を確認する"],
        }
      : { state: "ready", models };
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    return {
      state: "unavailable",
      reason: `GitHub Copilot CLI に接続できませんでした（${detail}）。`,
      setup: [
        "GitHub Copilot CLI を最新版に更新する（例: `copilot update`）",
        ...COPILOT_INSTALL.slice(1),
      ],
    };
  } finally {
    await client.stop().catch(() => client.forceStop().catch(() => {}));
  }
};

/** 起動時に 1 回だけ調べ、結果を保持する。 */
export const createAgentStatuses = (probes: {
  codex: () => Promise<AgentStatus>;
  copilot: () => Promise<AgentStatus>;
}) => {
  const statuses: AgentStatuses = {
    codex: { state: "checking" },
    copilot: { state: "checking" },
  };
  const ready: Promise<void> = Promise.all(
    (["codex", "copilot"] as const).map(async (agent) => {
      try {
        statuses[agent] = await probes[agent]();
      } catch {
        statuses[agent] = {
          state: "unavailable",
          reason: `${AGENT_LABELS[agent]} の状態を確かめられませんでした。`,
          setup: [],
        };
      }
    }),
  ).then(() => undefined);
  return {
    get: (): AgentStatuses => ({ ...statuses }),
    ready,
  };
};

export type AgentStatusHolder = ReturnType<typeof createAgentStatuses>;
