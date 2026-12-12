import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
  SharedV4Warning,
} from "@ai-sdk/provider";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import {
  type CopilotSession,
  createAttributedPermissionResult,
  type PermissionHandler,
  type PermissionRequest,
  type SessionOptionsBase,
  type Tool,
} from "@microsoft/copilot-sdk";
import { Result } from "@praha/byethrow";
import type { StdioMcpServer } from "../../mcp/command.ts";
import { readCallOptions } from "../call-options.ts";
import { collectStream } from "../collect-stream.ts";
import { extractLatestUserPrompt } from "../convert-prompt.ts";
import type { ProviderPromptCacheObservation } from "../prompt-cache.ts";
import { PROVIDER_NAME } from "../types.ts";
import { CopilotError, type CreateCopilotClient } from "./client.ts";

type CopilotSettings = {
  createClient: CreateCopilotClient;
  canUseTool?: CanUseTool | undefined;
  appendSystemPrompt?: string | undefined;
  /** 標準入出力でつなぐ MCP サーバ（タスク管理スレッドの monet のツール。#554）。 */
  mcpServers?: Record<string, StdioMcpServer> | undefined;
  /** 評価ケース専用。設定探索・組み込みツール・コネクタを読み込まない新規セッション。 */
  evaluationTools?: readonly Tool[] | undefined;
};

type StreamPart = LanguageModelV4StreamPart;

const permissionTool = (
  request: PermissionRequest,
): { name: string; input: Record<string, unknown> } => {
  switch (request.kind) {
    case "shell":
      return {
        name: "Bash",
        input: { ...request, command: request.fullCommandText },
      };
    case "write":
      return {
        name: "Edit",
        input: { ...request, file_path: request.fileName },
      };
    case "url":
      return { name: "WebFetch", input: { ...request } };
    case "mcp":
      return {
        name: `${request.serverDisplayName ?? request.serverName}: ${request.toolTitle || request.toolName}`,
        input:
          typeof request.args === "object" &&
          request.args !== null &&
          !Array.isArray(request.args)
            ? (request.args as Record<string, unknown>)
            : { ...request },
      };
    default:
      return { name: `Copilot (${request.kind})`, input: { ...request } };
  }
};

const onPermissionRequest =
  (
    signal: AbortSignal,
    canUseTool: CanUseTool | undefined,
  ): PermissionHandler =>
  async (request) => {
    if (signal.aborted || canUseTool === undefined) {
      return { kind: "user-not-available" };
    }
    const { name, input } = permissionTool(request);
    const requestId = crypto.randomUUID();
    const result = await canUseTool(name, input, {
      signal,
      requestId,
      toolUseID:
        "toolCallId" in request ? (request.toolCallId ?? requestId) : requestId,
      ...("intention" in request ? { description: request.intention } : {}),
    });
    if (signal.aborted || result === null)
      return { kind: "user-not-available" };
    return createAttributedPermissionResult(
      result.behavior === "allow"
        ? { kind: "approve-once", approvedInteractively: true }
        : { kind: "reject", feedback: result.message },
      {
        source: "human_response",
        responseCapability: "interactive",
        surface: "sdk",
        outcome: "prompted_user",
      },
    );
  };

const toolNameOf = (name: string): string => {
  switch (name) {
    case "bash":
    case "powershell":
      return "Bash";
    case "view":
      return "Read";
    case "edit":
    case "str_replace_editor":
      return "Edit";
    case "create":
      return "Write";
    default:
      return name;
  }
};

/** Copilot のセッションイベントを Monet が使う AI SDK のストリームに変換する。 */
const streamEvents = (
  session: CopilotSession,
  emit: (part: StreamPart) => void,
) => {
  const open = new Map<string, "text" | "reasoning">();
  const tools = new Map<string, string>();
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  let cacheRead: number | undefined;
  let cacheWrite: number | undefined;
  let promptCache: ProviderPromptCacheObservation | undefined;

  const append = (kind: "text" | "reasoning", id: string, delta: string) => {
    if (delta === "") return;
    if (!open.has(id)) {
      open.set(id, kind);
      emit({ type: kind === "text" ? "text-start" : "reasoning-start", id });
    }
    emit({
      type: kind === "text" ? "text-delta" : "reasoning-delta",
      id,
      delta,
    });
  };

  const close = (id: string) => {
    const kind = open.get(id);
    if (kind === undefined) return;
    open.delete(id);
    emit({ type: kind === "text" ? "text-end" : "reasoning-end", id });
  };

  const unsubscribe = session.on((event) => {
    // サブエージェントの文章は親の回答に混ぜない。
    if (event.agentId) return;
    switch (event.type) {
      case "assistant.message_delta":
        append("text", event.data.messageId, event.data.deltaContent);
        break;
      case "assistant.message":
        if (!open.has(event.data.messageId)) {
          append("text", event.data.messageId, event.data.content);
        }
        close(event.data.messageId);
        break;
      case "assistant.reasoning_delta":
        append("reasoning", event.data.reasoningId, event.data.deltaContent);
        break;
      case "assistant.reasoning":
        if (!open.has(event.data.reasoningId)) {
          append("reasoning", event.data.reasoningId, event.data.content);
        }
        close(event.data.reasoningId);
        break;
      case "tool.execution_start": {
        const { toolCallId, toolName, arguments: input } = event.data;
        const name = toolNameOf(toolName);
        tools.set(toolCallId, name);
        emit({
          type: "tool-call",
          toolCallId,
          toolName: name,
          input: JSON.stringify(input ?? {}),
          dynamic: true,
          providerExecuted: true,
        });
        break;
      }
      case "tool.execution_complete": {
        const { toolCallId, result, success, error } = event.data;
        const name = tools.get(toolCallId);
        if (name === undefined) break;
        tools.delete(toolCallId);
        emit({
          type: "tool-result",
          toolCallId,
          toolName: name,
          result:
            result?.detailedContent ?? result?.content ?? error?.message ?? "",
          isError: !success,
          dynamic: true,
        });
        break;
      }
      case "assistant.usage": {
        const usage = event.data;
        const expiresAt = Date.parse(usage.cacheExpiresAt ?? "");
        const observedAt = Date.parse(event.timestamp);
        promptCache = {
          source: "copilot",
          observedAt: Number.isFinite(observedAt) ? observedAt : Date.now(),
          ...(Number.isFinite(expiresAt) ? { expiresAt } : {}),
          ...(usage.model === undefined ? {} : { model: usage.model }),
          ...(usage.cacheReadTokens === undefined
            ? {}
            : { cacheReadTokens: usage.cacheReadTokens }),
          ...(usage.cacheWriteTokens === undefined
            ? {}
            : { cacheWriteTokens: usage.cacheWriteTokens }),
          ...(usage.inputTokens === undefined
            ? {}
            : {
                uncachedInputTokens:
                  usage.inputTokens -
                  (usage.cacheReadTokens ?? 0) -
                  (usage.cacheWriteTokens ?? 0),
              }),
        };
        if (usage.inputTokens !== undefined)
          inputTokens = (inputTokens ?? 0) + usage.inputTokens;
        if (usage.outputTokens !== undefined)
          outputTokens = (outputTokens ?? 0) + usage.outputTokens;
        if (usage.cacheReadTokens !== undefined)
          cacheRead = (cacheRead ?? 0) + usage.cacheReadTokens;
        if (usage.cacheWriteTokens !== undefined)
          cacheWrite = (cacheWrite ?? 0) + usage.cacheWriteTokens;
        break;
      }
    }
  });
  return {
    finish: () => {
      for (const id of open.keys()) close(id);
      emit({
        type: "finish",
        finishReason: { unified: "stop", raw: undefined },
        ...(promptCache === undefined
          ? {}
          : { providerMetadata: { copilot: { promptCache } } }),
        usage: {
          inputTokens: {
            total: inputTokens,
            noCache:
              inputTokens === undefined
                ? undefined
                : inputTokens - (cacheRead ?? 0) - (cacheWrite ?? 0),
            cacheRead,
            cacheWrite,
          },
          outputTokens: {
            total: outputTokens,
            text: undefined,
            reasoning: undefined,
          },
        },
      });
    },
    unsubscribe,
  };
};

const reasoningEffort = (
  reasoning: LanguageModelV4CallOptions["reasoning"],
) => {
  switch (reasoning) {
    case undefined:
    case "none":
    case "provider-default":
      return undefined;
    default:
      return reasoning;
  }
};

/**
 * Copilot CLI で接続済みの GitHub Copilot Connectors（Slack 等）をセッションの MCP サーバに反映する（#580）。
 * コネクタ非対応の環境や通信エラーでも会話自体は続けられるよう、失敗は握りつぶす。
 */
const reconcileConnectors = async (
  session: CopilotSession,
  signal: AbortSignal,
): Promise<void> => {
  if (signal.aborted) return;
  try {
    const connectors = session.rpc?.connectors;
    if (connectors === undefined) return;
    const capabilities = await connectors.getCapabilities();
    if (signal.aborted || capabilities.availability !== "enabled") return;
    const account = await connectors.getAccount();
    if (signal.aborted || account === null) return;
    await connectors.reconcile({ accountId: account.accountId });
  } catch {
    // コネクタ非対応の CLI や通信エラーでも会話自体は続けられるようにする
  }
};

export class CopilotLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = "copilot";
  readonly supportedUrls: Record<string, RegExp[]> = {};

  constructor(
    readonly modelId: string,
    private readonly settings: CopilotSettings,
  ) {}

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
    const call = readCallOptions(options);
    const warnings: SharedV4Warning[] = [...prompt.value.warnings];
    if (prompt.value.images.length > 0) {
      warnings.push({
        type: "unsupported",
        feature: "images",
        details: "Monet は GitHub Copilot への画像送信に対応していません。",
      });
    }
    const text = [call.context, prompt.value.text]
      .filter((part) => part !== undefined && part !== "")
      .join("\n\n");
    const cancelled = new AbortController();
    const signal = AbortSignal.any(
      options.abortSignal === undefined
        ? [cancelled.signal]
        : [cancelled.signal, options.abortSignal],
    );
    const stream = new ReadableStream<StreamPart>({
      start: (controller) => {
        controller.enqueue({ type: "stream-start", warnings });
        const emit = (part: StreamPart) => {
          if (!signal.aborted) controller.enqueue(part);
        };
        void this.runTurn({ call, text, options, signal, emit })
          .catch((error: unknown) => emit({ type: "error", error }))
          .finally(() => {
            if (!cancelled.signal.aborted) controller.close();
          });
      },
      cancel: () => cancelled.abort(),
    });
    return { stream, request: { body: { model: this.modelId } } };
  }

  private async runTurn({
    call,
    text,
    options,
    signal,
    emit,
  }: {
    call: ReturnType<typeof readCallOptions>;
    text: string;
    options: LanguageModelV4CallOptions;
    signal: AbortSignal;
    emit: (part: StreamPart) => void;
  }): Promise<void> {
    if (signal.aborted) return;
    const client = this.settings.createClient();
    let session: CopilotSession | undefined;
    let events: ReturnType<typeof streamEvents> | undefined;
    const stop = () => {
      if (session === undefined) void client.forceStop().catch(() => {});
      else void session.abort().catch(() => client.forceStop().catch(() => {}));
    };
    signal.addEventListener("abort", stop, { once: true });

    try {
      await client.start();
      signal.throwIfAborted();
      const reasoning = reasoningEffort(options.reasoning);
      const evaluationTools = this.settings.evaluationTools;
      const evaluating = evaluationTools !== undefined;
      const evaluationNames = new Set(evaluationTools?.map(({ name }) => name));
      const config: SessionOptionsBase = {
        clientName: "monet",
        enableConfigDiscovery: !evaluating,
        ...(evaluating
          ? {
              tools: {
                definitions: evaluationTools,
                availableTools: evaluationTools.map(
                  ({ name }) => `custom:${name}`,
                ),
                manageScheduleEnabled: false,
              },
              experiments: { flags: { MANAGED_MCP_SERVERS: false } },
              extensions: { enabled: false },
              instructions: {
                skipCustomInstructions: true,
                onDemandDiscovery: false,
              },
              skills: { enabled: false },
              git: { enableHostGitOperations: false },
              hooks: {
                enableRepositoryHooks: false,
                handlers: {
                  onPreToolUse: ({ toolName }) =>
                    evaluationNames.has(toolName)
                      ? undefined
                      : {
                          permissionDecision: "deny",
                          permissionDecisionReason:
                            "評価の再実行中はこのツールを実行できません。",
                        },
                },
              },
              state: {
                infiniteSessions: { enabled: false },
                memory: { enabled: false },
                enableCrossSessionStore: false,
              },
            }
          : {
              // Copilot CLI で接続済みの Connectors（管理対象 MCP サーバ）を有効にする（#580）
              experiments: { flags: { MANAGED_MCP_SERVERS: true } },
            }),
        ...(this.modelId === "default" ? {} : { model: this.modelId }),
        ...(reasoning === undefined
          ? {}
          : { inference: { reasoningEffort: reasoning } }),
        ...(call.cwd === undefined ? {} : { workingDirectory: call.cwd }),
        ...(call.additionalDirectories === undefined
          ? {}
          : {
              filesystem: { additionalDirectories: call.additionalDirectories },
            }),
        ...(this.settings.appendSystemPrompt === undefined
          ? {}
          : {
              systemMessage: {
                mode: evaluating ? "replace" : "append",
                content: this.settings.appendSystemPrompt,
              },
            }),
        mcp: {
          // 対話 CLI で OS キーチェーンに保存したリモート MCP の OAuth トークンを引き継ぐ（#580）
          oauthTokenStorage: evaluating ? "in-memory" : "persistent",
          ...(evaluating || this.settings.mcpServers === undefined
            ? {}
            : {
                servers: Object.fromEntries(
                  Object.entries(this.settings.mcpServers).map(
                    ([name, server]) => [name, { type: "stdio", ...server }],
                  ),
                ),
              }),
        },
        events: { streaming: true, includeSubAgentStreamingEvents: false },
        permissions: {
          mode: "manual",
          onRequest: evaluating
            ? async () => ({ kind: "reject" })
            : onPermissionRequest(signal, this.settings.canUseTool),
        },
      };
      const compactAutomatically =
        !evaluating &&
        options.providerOptions?.[PROVIDER_NAME]?.compactAutomatically === true;
      let sessionId = evaluating ? undefined : call.sessionId;
      if (compactAutomatically) {
        if (client.rpc === undefined || sessionId === undefined) {
          throw new Error(
            "GitHub Copilot のセッションをコンパクションできません。",
          );
        }
        // 元の会話から分岐できるよう、要約はセッションのコピーに適用する。
        const fork = await client.rpc.sessions.fork({ sessionId });
        sessionId = fork.sessionId;
      }
      session =
        sessionId === undefined
          ? await client.createSession({ ...config, name: "Monet" })
          : await client.resumeSession(sessionId, config);
      signal.throwIfAborted();
      if (session.permissionModeResult?.mode !== "manual") {
        throw new CopilotError({
          detail:
            "Copilot のツール承認を手動に設定できませんでした。Copilot CLI のバージョンと権限設定を確認してください。",
        });
      }
      if (!evaluating) await reconcileConnectors(session, signal);
      signal.throwIfAborted();
      if (options.includeRawChunks === true) {
        emit({
          type: "raw",
          rawValue: {
            type: "system",
            subtype: "init",
            session_id: session.sessionId,
          },
        });
      }
      events = streamEvents(session, emit);
      if (compactAutomatically) {
        const compacted = await session.rpc.history.compact();
        if (!compacted.success)
          throw new Error("GitHub Copilot のコンパクションに失敗しました。");
        const post = compacted.contextWindow?.currentTokens;
        if (options.includeRawChunks === true) {
          emit({
            type: "raw",
            rawValue: {
              type: "system",
              subtype: "compact_boundary",
              session_id: session.sessionId,
              compact_metadata:
                post === undefined
                  ? {}
                  : {
                      pre_tokens: post + compacted.tokensRemoved,
                      post_tokens: post,
                    },
            },
          });
        }
      } else {
        await session.sendAndWait({ prompt: text }, 60 * 60 * 1000);
      }
      events.finish();
    } catch (cause) {
      emit({
        type: "error",
        error:
          cause instanceof CopilotError
            ? cause
            : new CopilotError({
                detail: cause instanceof Error ? cause.message : String(cause),
                cause,
              }),
      });
    } finally {
      signal.removeEventListener("abort", stop);
      events?.unsubscribe();
      if (
        this.settings.evaluationTools !== undefined &&
        session !== undefined
      ) {
        await client.deleteSession?.(session.sessionId).catch(() => {});
      }
      await client.stop().catch(() => client.forceStop().catch(() => {}));
    }
  }
}
