/**
 * Codex App Server を AI SDK の LanguageModel（spec v4）として包む（#265）。
 * 1 回の呼び出しが Codex のスレッドの 1 ターンに対応する。会話の続きは thread/resume で再開する。
 *
 * - 本文・推論の要約・コマンド実行・ファイル変更を、Claude Code と同じ形のストリームに変換する
 *   （コマンドは Bash、ファイル変更は Edit / Write のツールとして出す）
 * - コマンド実行・ファイル変更の承認は、Monet の承認（canUseTool）に回す
 * - 新しいスレッドの ID は、Claude Code の system/init と同じ形の raw チャンクで知らせる
 *   （ChatService がセッション ID として保存し、次の送信で再開する）
 */
import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  LanguageModelV4Usage,
  SharedV4Warning,
} from "@ai-sdk/provider";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import {
  type ActiveMcpCall,
  ELICITATION_TOOL,
  elicitationContent,
  readComputerUseApp,
  readElicitation,
} from "../../chat/elicitation.ts";
import {
  normalizeCodexRateLimits,
  type RateLimitSnapshot,
} from "../../chat/rate-limit.ts";
import type { StdioMcpServer } from "../../mcp/command.ts";
import { readCallOptions } from "../call-options.ts";
import { collectStream } from "../collect-stream.ts";
import {
  extractLatestUserPrompt,
  type PromptImage,
} from "../convert-prompt.ts";
import type { ProviderPromptCacheObservation } from "../prompt-cache.ts";
import { PROVIDER_NAME } from "../types.ts";
import {
  type CodexAppServer,
  CodexAppServerError,
  CodexImageInputError,
  CodexResumeBusyError,
  connectCodex,
  type SpawnAppServer,
  spawnCodexAppServer,
} from "./app-server.ts";

export const CODEX_PROVIDER_NAME = "codex";

export type CodexProviderSettings = {
  /** App Server の起動（テストでは差し替える）。既定は PATH 上の `codex app-server`。 */
  spawn?: SpawnAppServer;
  /** initialize で名乗るバージョン。 */
  clientVersion?: string;
  /** ツールの承認（Monet の承認 UI）。無ければ承認を求められた操作は断る。 */
  canUseTool?: CanUseTool;
  /** 開発者向けの指示（出典の付け方など）。 */
  appendSystemPrompt?: string;
  /** 標準入出力でつなぐ MCP サーバ（monet のツール。#554）。 */
  mcpServers?: Record<string, StdioMcpServer>;
  /** 利用枠を取得・更新したときに呼ぶ（#549）。 */
  onRateLimit?: (snapshot: RateLimitSnapshot) => void;
  /**
   * 隔離実行で使うツール。渡すと、保存しない新しいスレッドで、このツールだけを使って答える。
   * シェル・Web 検索・プラグイン・利用者の MCP サーバなどは止め、サンドボックスは読み取り専用にする。
   */
  isolatedTools?: readonly CodexIsolatedTool[];
};

/** 隔離実行で Codex に渡すツール（App Server の dynamicTools）。 */
export type CodexIsolatedTool = {
  name: string;
  description: string;
  /** 入力の JSON Schema。 */
  inputSchema: unknown;
  run: (input: unknown) => Promise<{ text: string; isError: boolean }>;
};

/**
 * 隔離実行で止める Codex の機能。ファイルの読み取りは指定されたツールに限り、
 * コマンドの実行・外部サービス・記憶・画像の生成を使わせない。
 */
const ISOLATED_DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "image_generation",
  "memories",
  "multi_agent",
  "tool_search",
  "standalone_web_search",
  "web_search_request",
] as const;

/**
 * 隔離実行のスレッドの設定。利用者の設定にある MCP サーバは 1 つずつ止める
 * （設定の表を空で上書きしても、既存のサーバは消えないため）。
 */
const isolatedThreadConfig = (mcpServers: readonly string[]) => ({
  features: Object.fromEntries(
    ISOLATED_DISABLED_FEATURES.map((name) => [name, false]),
  ),
  web_search: "disabled",
  ...Object.fromEntries(
    mcpServers.map((name) => [`mcp_servers.${name}.enabled`, false]),
  ),
});

type Item = { type: string; id: string } & Record<string, unknown>;

/**
 * Codex の本文（agentMessage）の種類。途中のコメント（commentary）か最終回答（final_answer）か（#300）。
 * 本文のパーツの `providerMetadata.codex.phase` に入れ、画面で作業の経過と最終回答を分けるのに使う。
 */
export type AgentMessagePhase = "commentary" | "final_answer";

const phaseOf = (item: Item): AgentMessagePhase | undefined =>
  item.phase === "commentary" || item.phase === "final_answer"
    ? item.phase
    : undefined;

/** Codex の effort。AI SDK の reasoning から変換する。 */
const toCodexEffort = (
  reasoning: LanguageModelV4CallOptions["reasoning"],
): string | undefined => {
  switch (reasoning) {
    case undefined:
    case "provider-default":
      return undefined;
    case "max":
      return "xhigh";
    default:
      return reasoning;
  }
};

/**
 * Codex App Server に渡す serviceTier。
 * - true: "fast"（Fast モードを明示指定）
 * - false: null（config.toml やモデルの既定を上書きして標準速度を明示指定）
 * - undefined: 省略（Codex の設定に任せる）
 */
const toCodexServiceTier = (
  fastMode: boolean | undefined,
): "fast" | null | undefined =>
  fastMode === undefined ? undefined : fastMode ? "fast" : null;

const emptyUsage = (): LanguageModelV4Usage => ({
  inputTokens: {
    total: undefined,
    noCache: undefined,
    cacheRead: undefined,
    cacheWrite: undefined,
  },
  outputTokens: { total: undefined, text: undefined, reasoning: undefined },
});

/** コマンド実行・ファイル変更を、Monet のツールの表示（Bash / Edit / Write）に合わせる。 */
const toolOf = (
  item: Item,
): { name: string; input: Record<string, unknown> } | undefined => {
  switch (item.type) {
    case "commandExecution":
      return {
        name: "Bash",
        input: { command: String(item.command ?? ""), cwd: item.cwd },
      };
    case "fileChange": {
      const changes = Array.isArray(item.changes)
        ? (item.changes as { path?: unknown; kind?: { type?: unknown } }[])
        : [];
      const [first] = changes;
      return {
        name: first?.kind?.type === "add" ? "Write" : "Edit",
        input: {
          file_path: typeof first?.path === "string" ? first.path : "",
          changes,
        },
      };
    }
    case "mcpToolCall":
      return {
        name: `mcp__${String(item.server)}__${String(item.tool)}`,
        input: (item.arguments as Record<string, unknown>) ?? {},
      };
    case "webSearch":
      return { name: "WebSearch", input: { query: item.query ?? "" } };
    // 隔離実行で渡したツール
    case "dynamicToolCall":
      return {
        name: String(item.tool),
        input: (item.arguments as Record<string, unknown>) ?? {},
      };
    default:
      return undefined;
  }
};

/** ツールの結果。 */
const toolResultOf = (item: Item): { result: unknown; isError: boolean } => {
  switch (item.type) {
    case "commandExecution":
      return {
        result: String(item.aggregatedOutput ?? ""),
        isError:
          item.status === "failed" ||
          item.status === "declined" ||
          (typeof item.exitCode === "number" && item.exitCode !== 0),
      };
    case "fileChange":
      return {
        result: item.status === "completed" ? "変更しました。" : item.status,
        isError: item.status !== "completed",
      };
    case "mcpToolCall":
      return {
        result: item.result ?? item.error ?? "",
        isError: item.status === "failed",
      };
    case "dynamicToolCall":
      return {
        result: (Array.isArray(item.contentItems)
          ? (item.contentItems as { text?: unknown }[])
          : []
        )
          .flatMap((content) =>
            typeof content.text === "string" ? [content.text] : [],
          )
          .join("\n"),
        isError: item.success === false || item.status === "failed",
      };
    default:
      return { result: "", isError: false };
  }
};

/** 先行の App Server が終了するまで、同じスレッドを別のプロセスで再開しない。 */
const activeWriters = new Map<string, Promise<void>>();
const reserveWriter = (threadId: string, exited: Promise<void>) => {
  const previous = activeWriters.get(threadId);
  const tail = previous === undefined ? exited : previous.then(() => exited);
  activeWriters.set(threadId, tail);
  void tail.then(() => {
    if (activeWriters.get(threadId) === tail) activeWriters.delete(threadId);
  });
  return previous;
};

/** Codex App Server の `turn/start` に渡す入力要素（#850）。 */
export type CodexTurnInput =
  | { type: "text"; text: string; text_elements: never[] }
  | { type: "image"; url: string };

/** テキストと添付画像から Codex App Server の `turn/start` の `input` を組み立てる（#850）。 */
export const toCodexTurnInput = (
  text: string,
  images: readonly PromptImage[],
): CodexTurnInput[] => {
  const imageInputs: CodexTurnInput[] = images.map((image) => ({
    type: "image",
    url: `data:${image.mediaType};base64,${image.base64}`,
  }));
  if (imageInputs.length === 0) {
    return [{ type: "text", text, text_elements: [] }];
  }
  return text === ""
    ? imageInputs
    : [{ type: "text", text, text_elements: [] }, ...imageInputs];
};

const CODEX_IMAGE_ERROR_PATTERN =
  /image|vision|modalit|unsupported.*(file|input|media|mime)|invalid.*(image|data.?url|base64|mime)|does not support/i;

const CODEX_TRANSPORT_ERROR_PATTERN =
  /^Codex App Server (が終了しました|との接続|に書き込めませんでした)/;

const unsupportedFileDetail = (
  warnings: readonly SharedV4Warning[],
  images: readonly PromptImage[],
): string | undefined => {
  const fileWarning = warnings.find(
    (warning): warning is Extract<SharedV4Warning, { type: "unsupported" }> =>
      warning.type === "unsupported" && warning.feature.startsWith("file part"),
  );
  if (fileWarning !== undefined) {
    return fileWarning.feature;
  }
  if (images.some((image) => image.base64.trim() === "")) {
    return "empty image data";
  }
  return undefined;
};

const toCodexTurnError = (
  detail: string,
  hasImages: boolean,
  options?: { fromTurnStart?: boolean; cause?: unknown },
): CodexAppServerError | CodexImageInputError => {
  if (
    hasImages &&
    (CODEX_IMAGE_ERROR_PATTERN.test(detail) ||
      (options?.fromTurnStart === true &&
        !CODEX_TRANSPORT_ERROR_PATTERN.test(detail)))
  ) {
    return new CodexImageInputError(
      options?.cause === undefined
        ? { detail }
        : { detail, cause: options.cause },
    );
  }
  return new CodexAppServerError(
    options?.cause === undefined
      ? { detail }
      : { detail, cause: options.cause },
  );
};

export class CodexLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = CODEX_PROVIDER_NAME;
  readonly modelId: string;
  readonly supportedUrls: Record<string, RegExp[]> = {};
  private readonly settings: CodexProviderSettings;

  constructor(modelId: string, settings: CodexProviderSettings = {}) {
    this.modelId = modelId;
    this.settings = settings;
  }

  async doGenerate(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4GenerateResult> {
    const { stream, request } = await this.doStream(options);
    const collected = await collectStream(stream);
    if (collected.hasError) throw collected.error;
    return {
      content: collected.content,
      finishReason: collected.finishReason,
      usage: collected.usage,
      providerMetadata: collected.providerMetadata,
      request,
      response: collected.response,
      warnings: collected.warnings,
    };
  }

  async doStream(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4StreamResult> {
    const prompt = extractLatestUserPrompt(options.prompt);
    if (Result.isFailure(prompt)) throw prompt.error;
    const isolatedTools = this.settings.isolatedTools;
    // 隔離実行は、元のスレッドを再開・分岐せず、保存しない新しいスレッドで答える
    const call =
      isolatedTools === undefined
        ? readCallOptions(options)
        : {
            ...readCallOptions(options),
            sessionId: undefined,
            resumeSessionAt: undefined,
            forkSession: false,
            fastMode: undefined,
          };
    const warnings: SharedV4Warning[] = [...prompt.value.warnings];
    const imageProblem = unsupportedFileDetail(warnings, prompt.value.images);
    const text = [call.context, prompt.value.text]
      .filter((part): part is string => part !== undefined && part !== "")
      .join("\n\n");
    const turnInput = toCodexTurnInput(text, prompt.value.images);
    const hasImages = prompt.value.images.length > 0;
    const effort = toCodexEffort(options.reasoning);
    const serviceTier = toCodexServiceTier(call.fastMode);
    const model = this.modelId === "default" ? undefined : this.modelId;
    const settings = this.settings;
    const includeRaw = options.includeRawChunks === true;
    const signal = options.abortSignal;

    let server: CodexAppServer | undefined;
    let cancelled = false;
    const requests = new AbortController();
    const requestSignal = signal
      ? AbortSignal.any([signal, requests.signal])
      : requests.signal;
    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start: async (controller) => {
        controller.enqueue({ type: "stream-start", warnings });
        const enqueue = (part: LanguageModelV4StreamPart) => {
          try {
            controller.enqueue(part);
          } catch {
            // 閉じたあと（停止後など）は捨てる
          }
        };
        if (imageProblem !== undefined) {
          if (!signal?.aborted && !cancelled) {
            enqueue({
              type: "error",
              error: new CodexImageInputError({ detail: imageProblem }),
            });
          }
          if (!cancelled) controller.close();
          return;
        }
        const released = Promise.withResolvers<void>();
        const resumedThreadId = call.forkSession ? undefined : call.sessionId;
        if (resumedThreadId !== undefined) {
          await reserveWriter(resumedThreadId, released.promise);
        }
        if (signal?.aborted || cancelled) {
          released.resolve();
          if (!cancelled) controller.close();
          return;
        }
        const connected = await connectCodex(
          settings.spawn ?? spawnCodexAppServer(),
          settings.clientVersion ?? "0",
          // 指定されたツール（dynamicTools）は実験的な項目
          { experimentalApi: isolatedTools !== undefined },
        );
        if (Result.isFailure(connected)) {
          released.resolve();
          if (!signal?.aborted && !cancelled) {
            enqueue({ type: "error", error: connected.error });
          }
          if (!cancelled) controller.close();
          return;
        }
        server = connected.value;
        const app = server;
        void app.exited.then(() => released.resolve());
        if (signal?.aborted || cancelled) {
          app.close();
          if (!cancelled) controller.close();
          return;
        }
        const done = Promise.withResolvers<void>();
        let threadId: string | undefined;
        let turnId: string | undefined;
        let usage = emptyUsage();
        let promptCache: ProviderPromptCacheObservation | undefined;
        /** 開いている本文・推論のブロック（item id → 種類）。 */
        const open = new Map<string, "text" | "reasoning">();
        const started = new Set<string>();
        let failed = false;

        const close = (id: string, phase?: AgentMessagePhase) => {
          const kind = open.get(id);
          if (kind === undefined) return;
          open.delete(id);
          enqueue({
            type: kind === "text" ? "text-end" : "reasoning-end",
            id,
            // 途中のコメントか最終回答か（#300）。本文のパーツの providerMetadata に残る
            ...(phase === undefined
              ? {}
              : { providerMetadata: { codex: { phase } } }),
          });
        };
        const delta = (
          id: string,
          kind: "text" | "reasoning",
          value: string,
        ) => {
          if (!open.has(id)) {
            open.set(id, kind);
            enqueue({
              type: kind === "text" ? "text-start" : "reasoning-start",
              id,
            });
          }
          enqueue({
            type: kind === "text" ? "text-delta" : "reasoning-delta",
            id,
            delta: value,
          });
        };
        const startTool = (item: Item) => {
          const tool = toolOf(item);
          if (tool === undefined || started.has(item.id)) return;
          started.add(item.id);
          enqueue({
            type: "tool-call",
            toolCallId: item.id,
            toolName: tool.name,
            input: JSON.stringify(tool.input),
            providerExecuted: true,
            dynamic: true,
          });
        };

        /** 実行中の MCP ツール（Computer Use の確認の出どころを照合する）。 */
        const activeMcpCalls = new Map<string, ActiveMcpCall>();
        app.onNotification((method, raw) => {
          const params = (raw ?? {}) as Record<string, unknown>;
          if (
            threadId !== undefined &&
            params.threadId !== undefined &&
            params.threadId !== threadId
          ) {
            return;
          }
          switch (method) {
            case "turn/started":
              turnId = (params.turn as { id?: string } | undefined)?.id;
              return;
            case "item/agentMessage/delta":
              delta(String(params.itemId), "text", String(params.delta ?? ""));
              return;
            case "item/reasoning/summaryTextDelta":
            case "item/reasoning/textDelta":
              delta(
                `${String(params.itemId)}:reasoning`,
                "reasoning",
                String(params.delta ?? ""),
              );
              return;
            case "item/started": {
              const item = params.item as Item;
              if (item.type === "mcpToolCall")
                activeMcpCalls.set(item.id, {
                  server: String(item.server),
                  pluginId:
                    typeof item.pluginId === "string"
                      ? item.pluginId
                      : undefined,
                });
              startTool(item);
              return;
            }
            case "item/completed": {
              const item = params.item as Item;
              activeMcpCalls.delete(item.id);
              if (item.type === "agentMessage") {
                // 差分が届かなかった本文は、まとめて出す
                if (!open.has(item.id) && typeof item.text === "string") {
                  if (item.text !== "") delta(item.id, "text", item.text);
                }
                close(item.id, phaseOf(item));
                return;
              }
              if (item.type === "reasoning") {
                close(`${item.id}:reasoning`);
                return;
              }
              const tool = toolOf(item);
              if (tool === undefined) return;
              startTool(item);
              const { result, isError } = toolResultOf(item);
              enqueue({
                type: "tool-result",
                toolCallId: item.id,
                toolName: tool.name,
                result: result as never,
                ...(isError ? { isError: true } : {}),
                dynamic: true,
              });
              return;
            }
            case "thread/tokenUsage/updated": {
              const last = (
                params.tokenUsage as
                  | {
                      last?: {
                        inputTokens?: number;
                        cachedInputTokens?: number;
                        cacheWriteInputTokens?: number;
                        outputTokens?: number;
                        reasoningOutputTokens?: number;
                      };
                    }
                  | undefined
              )?.last;
              if (last === undefined) return;
              usage = {
                inputTokens: {
                  total: last.inputTokens,
                  noCache:
                    last.inputTokens === undefined
                      ? undefined
                      : Math.max(
                          0,
                          last.inputTokens -
                            (last.cachedInputTokens ?? 0) -
                            (last.cacheWriteInputTokens ?? 0),
                        ),
                  cacheRead: last.cachedInputTokens,
                  cacheWrite: last.cacheWriteInputTokens,
                },
                outputTokens: {
                  total: last.outputTokens,
                  text:
                    last.outputTokens === undefined
                      ? undefined
                      : last.outputTokens - (last.reasoningOutputTokens ?? 0),
                  reasoning: last.reasoningOutputTokens,
                },
              };
              promptCache = {
                source: "codex",
                observedAt: Date.now(),
                ...(model === undefined ? {} : { model }),
                ...(last.cachedInputTokens === undefined
                  ? {}
                  : { cacheReadTokens: last.cachedInputTokens }),
                ...(last.cacheWriteInputTokens === undefined
                  ? {}
                  : { cacheWriteTokens: last.cacheWriteInputTokens }),
                ...(usage.inputTokens.noCache === undefined
                  ? {}
                  : { uncachedInputTokens: usage.inputTokens.noCache }),
              };
              return;
            }
            case "error": {
              const error = params.error as
                | { message?: string; additionalDetails?: string }
                | undefined;
              if (params.willRetry === true) {
                if (includeRaw)
                  enqueue({
                    type: "raw",
                    rawValue: {
                      type: "system",
                      subtype: "api_retry",
                      error: error?.message,
                      details: error?.additionalDetails,
                      attempt: params.attempt,
                      max_retries: params.maxRetries,
                      retry_delay_ms: params.retryDelayMs,
                    },
                  });
                return;
              }
              failed = true;
              enqueue({
                type: "error",
                error: toCodexTurnError(
                  error?.message ?? "Codex でエラーが起きました。",
                  hasImages,
                ),
              });
              return;
            }
            case "account/rateLimits/updated": {
              const snapshot = normalizeCodexRateLimits(params, Date.now());
              if (snapshot !== null) settings.onRateLimit?.(snapshot);
              return;
            }
            case "turn/completed": {
              const turn = params.turn as
                | {
                    id?: string;
                    status?: string;
                    error?: { message?: string } | null;
                  }
                | undefined;
              for (const id of [...open.keys()]) close(id);
              if (turn?.status === "failed" && !failed) {
                failed = true;
                enqueue({
                  type: "error",
                  error: toCodexTurnError(
                    turn.error?.message ?? "Codex の回答が失敗しました。",
                    hasImages,
                  ),
                });
              }
              if (!failed) {
                enqueue({
                  type: "finish",
                  finishReason: {
                    unified: turn?.status === "completed" ? "stop" : "other",
                    raw: turn?.status,
                  },
                  usage,
                  providerMetadata: {
                    [CODEX_PROVIDER_NAME]: {
                      threadId: threadId ?? null,
                      ...(promptCache === undefined ? {} : { promptCache }),
                      ...(turn?.status === "completed" && turn.id !== undefined
                        ? { turnId: turn.id }
                        : {}),
                    },
                  },
                });
              }
              done.resolve();
              return;
            }
          }
        });

        // コマンド実行・ファイル変更の承認は、Monet の承認に回す
        const approve = async (
          toolName: string,
          input: Record<string, unknown>,
          toolUseID: string,
          description: string | undefined,
        ): Promise<"accept" | "decline"> => {
          if (settings.canUseTool === undefined) return "decline";
          const result = await settings.canUseTool(toolName, input, {
            signal: requestSignal,
            toolUseID,
            ...(description === undefined ? {} : { description }),
          } as Parameters<CanUseTool>[2]);
          return result?.behavior === "allow" ? "accept" : "decline";
        };
        app.onServerRequest(async (method, raw) => {
          const params = (raw ?? {}) as Record<string, unknown>;
          switch (method) {
            case "mcpServer/elicitation/request": {
              const decline = { action: "decline", content: null };
              const cancel = { action: "cancel", content: null };
              if (
                requestSignal.aborted ||
                !threadId ||
                params.threadId !== threadId ||
                (params.turnId != null && params.turnId !== turnId)
              )
                return cancel;
              const form = readElicitation(params);
              if (!form || !settings.canUseTool || isolatedTools !== undefined)
                return decline;
              const target = readComputerUseApp(params, turnId, (callId) =>
                activeMcpCalls.get(callId),
              );
              const result = await settings.canUseTool(
                ELICITATION_TOOL,
                target === undefined ? form : { ...form, app: target },
                {
                  signal: requestSignal,
                  toolUseID: crypto.randomUUID(),
                  displayName: `Codex / ${form.server}`,
                  description: form.message,
                } as Parameters<CanUseTool>[2],
              );
              if (requestSignal.aborted) return cancel;
              if (result?.behavior !== "allow") return decline;
              const content = elicitationContent(
                form,
                result.updatedInput?.answers ?? {},
              );
              // 「この会話では許可」は monet が覚える。Codex に保存を求める _meta.persist は返さない
              return content ? { action: "accept", content } : decline;
            }
            case "item/commandExecution/requestApproval":
              return {
                decision: await approve(
                  "Bash",
                  { command: String(params.command ?? ""), cwd: params.cwd },
                  String(params.itemId),
                  typeof params.reason === "string" ? params.reason : undefined,
                ),
              };
            case "item/fileChange/requestApproval":
              return {
                decision: await approve(
                  "Edit",
                  { file_path: "", reason: params.reason },
                  String(params.itemId),
                  typeof params.reason === "string" ? params.reason : undefined,
                ),
              };
            case "applyPatchApproval":
            case "execCommandApproval":
              return { decision: "denied" };
            // 隔離実行で渡したツール
            case "item/tool/call": {
              const tool = isolatedTools?.find(
                ({ name }) => name === params.tool,
              );
              const output =
                tool === undefined
                  ? {
                      text: "再実行中はこのツールを使えません。",
                      isError: true,
                    }
                  : await tool.run(params.arguments);
              return {
                success: !output.isError,
                contentItems: [{ type: "inputText", text: output.text }],
              };
            }
            default:
              throw new Error(`${method} には対応していません。`);
          }
        });

        const onAbort = () => {
          if (threadId !== undefined && turnId !== undefined) {
            void app.request("turn/interrupt", { threadId, turnId });
          }
          // 少し待ってから止める（中断を伝えるため）
          setTimeout(() => app.close(), 500);
          done.resolve();
        };
        if (signal?.aborted) {
          onAbort();
        } else {
          signal?.addEventListener("abort", onAbort, { once: true });
        }

        try {
          // 隔離実行: 利用者の設定にある MCP サーバを、名前を読んで 1 つずつ止める
          let isolatedParams: Record<string, unknown> | undefined;
          if (isolatedTools !== undefined) {
            const read = await app.request<{
              config?: { mcp_servers?: Record<string, unknown> | null };
            }>("config/read", { cwd: call.cwd ?? null });
            if (Result.isFailure(read)) {
              if (!signal?.aborted) {
                enqueue({
                  type: "error",
                  error: new CodexAppServerError({
                    detail:
                      "Codex の設定を読めなかったため、隔離セッションを開始できませんでした。",
                    cause: read.error,
                  }),
                });
              }
              return;
            }
            isolatedParams = {
              approvalPolicy: "never",
              sandbox: "read-only",
              ephemeral: true,
              config: isolatedThreadConfig(
                Object.keys(read.value.config?.mcp_servers ?? {}),
              ),
              dynamicTools: isolatedTools.map(
                ({ name, description, inputSchema }) => ({
                  type: "function",
                  name,
                  description,
                  inputSchema,
                }),
              ),
            };
          }
          const threadParams = {
            ...(model === undefined ? {} : { model }),
            ...(serviceTier === undefined ? {} : { serviceTier }),
            ...(call.cwd === undefined ? {} : { cwd: call.cwd }),
            approvalPolicy: "on-request",
            sandbox: "workspace-write",
            ...(settings.appendSystemPrompt === undefined
              ? {}
              : { developerInstructions: settings.appendSystemPrompt }),
            ...(call.additionalDirectories === undefined &&
            settings.mcpServers === undefined
              ? {}
              : {
                  config: {
                    ...(call.additionalDirectories === undefined
                      ? {}
                      : {
                          sandbox_workspace_write: {
                            writable_roots: call.additionalDirectories,
                          },
                        }),
                    ...(settings.mcpServers === undefined
                      ? {}
                      : { mcp_servers: settings.mcpServers }),
                  },
                }),
            ...isolatedParams,
          };
          const method =
            call.sessionId === undefined
              ? "thread/start"
              : call.forkSession
                ? "thread/fork"
                : "thread/resume";
          if (method === "thread/fork" && call.resumeSessionAt === undefined) {
            enqueue({
              type: "error",
              error: new CodexAppServerError({
                detail: "Codex の分岐点を特定できませんでした。",
              }),
            });
            return;
          }
          const thread = await app.request<{ thread: { id: string } }>(method, {
            ...threadParams,
            ...(call.sessionId === undefined
              ? {}
              : { threadId: call.sessionId }),
            ...(method === "thread/fork"
              ? { lastTurnId: call.resumeSessionAt, excludeTurns: true }
              : {}),
          });
          if (Result.isFailure(thread)) {
            if (!signal?.aborted) {
              enqueue({
                type: "error",
                error:
                  method === "thread/resume" &&
                  /\balready has an active writer\b/i.test(thread.error.detail)
                    ? new CodexResumeBusyError({ cause: thread.error })
                    : thread.error,
              });
            }
            return;
          }
          threadId = thread.value.thread.id;
          if (resumedThreadId === undefined) {
            reserveWriter(threadId, released.promise);
          }
          if (signal?.aborted || cancelled) return;
          if (includeRaw && method !== "thread/resume") {
            // ChatService は system/init のセッション ID を会話に保存する
            enqueue({
              type: "raw",
              rawValue: {
                type: "system",
                subtype: "init",
                session_id: threadId,
              },
            });
          }
          enqueue({
            type: "response-metadata",
            id: threadId,
            modelId: model ?? "default",
            timestamp: new Date(),
          });
          const turn = await app.request<{ turn: { id: string } }>(
            "turn/start",
            {
              threadId,
              input: turnInput,
              ...(call.cwd === undefined ? {} : { cwd: call.cwd }),
              ...(model === undefined ? {} : { model }),
              ...(serviceTier === undefined ? {} : { serviceTier }),
              ...(effort === undefined ? {} : { effort }),
            },
          );
          if (Result.isFailure(turn)) {
            if (!signal?.aborted) {
              enqueue({
                type: "error",
                error: toCodexTurnError(turn.error.detail, hasImages, {
                  fromTurnStart: true,
                  cause: turn.error,
                }),
              });
            }
            return;
          }
          turnId ??= turn.value.turn.id;
          await done.promise;
          if (!signal?.aborted && settings.onRateLimit !== undefined) {
            const limits = await Promise.race([
              app.request<unknown>("account/rateLimits/read", {}),
              new Promise<undefined>((resolve) =>
                setTimeout(() => resolve(undefined), 5_000),
              ),
            ]);
            if (limits !== undefined && Result.isSuccess(limits)) {
              const snapshot = normalizeCodexRateLimits(
                limits.value,
                Date.now(),
              );
              if (snapshot !== null) settings.onRateLimit(snapshot);
            }
          }
        } finally {
          requests.abort();
          signal?.removeEventListener("abort", onAbort);
          for (const id of [...open.keys()]) close(id);
          if (!signal?.aborted) app.close();
          try {
            controller.close();
          } catch {
            // すでに閉じている
          }
        }
      },
      cancel: () => {
        requests.abort();
        cancelled = true;
        server?.close();
      },
    });

    return {
      stream,
      request: {
        body: {
          prompt: prompt.value.text,
          images: prompt.value.images.map((image) => image.mediaType),
          context: call.context,
          model: this.modelId,
          threadId: call.sessionId,
          effort,
          ...(serviceTier === undefined ? {} : { serviceTier }),
        },
      },
    };
  }
}

/** providerOptions を Claude Code と共有する（cwd・sessionId・context など）。 */
export const CODEX_CALL_OPTIONS_KEY = PROVIDER_NAME;

export const createCodex =
  (settings: CodexProviderSettings = {}) =>
  (modelId: string) =>
    new CodexLanguageModel(modelId, settings);

/**
 * Codex App Server に接続して `account/rateLimits/read` で最新の利用枠を取得する（#549）。
 * 取得できない場合（枠が空など）は成功値 null、接続・要求に失敗した場合は失敗を返す。
 */
export const readCodexRateLimits = async (
  options: {
    spawn?: SpawnAppServer;
    clientVersion?: string;
    now?: () => number;
    timeoutMs?: number;
  } = {},
): Promise<Result.Result<RateLimitSnapshot | null, CodexAppServerError>> => {
  const spawn = options.spawn ?? spawnCodexAppServer();
  const connected = await connectCodex(spawn, options.clientVersion ?? "0");
  if (Result.isFailure(connected)) return connected;
  const app = connected.value;
  try {
    const timeoutMs = options.timeoutMs ?? 8_000;
    const response = await Promise.race([
      app.request<unknown>("account/rateLimits/read", {}),
      new Promise<undefined>((resolve) =>
        setTimeout(() => resolve(undefined), timeoutMs),
      ),
    ]);
    if (response === undefined) {
      return Result.succeed(null);
    }
    if (Result.isFailure(response)) return response;
    return Result.succeed(
      normalizeCodexRateLimits(response.value, (options.now ?? Date.now)()),
    );
  } finally {
    app.close();
  }
};
