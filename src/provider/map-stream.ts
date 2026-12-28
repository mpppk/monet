import type {
  JSONObject,
  LanguageModelV4FinishReason,
  LanguageModelV4StreamPart,
  LanguageModelV4Usage,
  SharedV4ProviderMetadata,
} from "@ai-sdk/provider";
import type {
  FastModeDisabledReason,
  FastModeState,
  SDKMessage,
  SDKResultMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { CLAUDE_WORK_PLAN_TOOLS } from "../chat/claude-work-plan.ts";
import { ClaudeCodeApiError, ClaudeCodeExecutionError } from "./errors.ts";
import { PROVIDER_NAME } from "./types.ts";

type BlockKind = "text" | "reasoning" | "tool-input";

/**
 * メインのスレッドで最後に送ったモデルリクエストの、プロンプトキャッシュの観測値（#103）。
 * 残り時間の推定は表示側で行う。
 */
export type PromptCacheObservation = {
  /**
   * リクエストを送った時刻（エポックミリ秒）の下限。message_start の直前に届いたメッセージの時刻を使う
   * （キャッシュの期限はリクエストの開始から数えるので、遅い方に見積もらない）。
   */
  requestStartedAt: number;
  cacheReadTokens: number;
  /** TTL 5 分で書き込んだトークン。 */
  cacheWrite5mTokens: number;
  /** TTL 1 時間で書き込んだトークン。 */
  cacheWrite1hTokens: number;
  /**
   * キャッシュを使わずに読んだ入力トークン（message_start の usage.input_tokens。#516）。
   * 残すようにする前の回答には無い。
   */
  uncachedInputTokens?: number;
};

/** finish の providerMetadata["claude-code"] に入れる値。 */
export type ClaudeCodeProviderMetadata = {
  sessionId: string | undefined;
  /** このターンで最後に届いた assistant メッセージの uuid。再生成・編集の分岐点に使う。 */
  lastAssistantUuid: string | undefined;
  costUsd: number | undefined;
  durationMs: number | undefined;
  numTurns: number | undefined;
  /** canUseTool や設定で拒否されたツール呼び出し。 */
  permissionDenials: { toolName: string; toolUseId: string }[];
  /** このターンの開始時に Claude Code が報告したツール。 */
  availableTools?: string[];
  fastModeState?: FastModeState;
  fastModeDisabledReason?: FastModeDisabledReason;
  /** 最後のモデルリクエストのキャッシュ（観測できなければ undefined）。 */
  promptCache?: PromptCacheObservation;
  /**
   * モデルごとの使用量（#489）。サブエージェントや内部の呼び出しも含む。resume・fork したセッションでは、
   * 元のセッションからの累計になる（呼び出しごとの量は、元の累計との差で求める）。
   */
  modelUsage?: Record<string, ModelUsageTotals>;
};

/** モデルごとの使用量の累計（SDK の ModelUsage から、記録に使う部分）。 */
export type ModelUsageTotals = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** 費用の目安（サブスクリプションでは実際の請求ではない）。 */
  costUsd: number;
};

/** SDK の result の modelUsage を、記録に使う形にする。 */
export const toModelUsageTotals = (
  modelUsage: SDKResultMessage["modelUsage"] | undefined,
): Record<string, ModelUsageTotals> | undefined => {
  if (modelUsage === undefined || modelUsage === null) return undefined;
  const entries = Object.entries(modelUsage).map(
    ([model, usage]): [string, ModelUsageTotals] => [
      model,
      {
        inputTokens: usage.inputTokens ?? 0,
        outputTokens: usage.outputTokens ?? 0,
        cacheReadTokens: usage.cacheReadInputTokens ?? 0,
        cacheCreationTokens: usage.cacheCreationInputTokens ?? 0,
        costUsd: usage.costUSD ?? 0,
      },
    ],
  );
  return entries.length === 0 ? undefined : Object.fromEntries(entries);
};

type MessageStartUsage = {
  input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_creation?: {
    ephemeral_5m_input_tokens?: number;
    ephemeral_1h_input_tokens?: number;
  } | null;
};

export const mapFinishReason = (
  result: Pick<SDKResultMessage, "subtype" | "stop_reason">,
): LanguageModelV4FinishReason => {
  const raw = result.stop_reason ?? result.subtype;
  switch (result.subtype) {
    case "error_max_turns":
    case "error_max_budget_usd":
      return { unified: "length", raw };
    case "error_during_execution":
    case "error_max_structured_output_retries":
      return { unified: "error", raw };
    default:
      break;
  }
  switch (result.stop_reason) {
    case null:
    case undefined:
    case "end_turn":
    case "stop_sequence":
      return { unified: "stop", raw };
    case "max_tokens":
      return { unified: "length", raw };
    case "tool_use":
      return { unified: "tool-calls", raw };
    case "refusal":
      return { unified: "content-filter", raw };
    default:
      return { unified: "other", raw };
  }
};

export const mapUsage = (
  usage: SDKResultMessage["usage"] | undefined,
): LanguageModelV4Usage => {
  if (usage === undefined) {
    return {
      inputTokens: {
        total: undefined,
        noCache: undefined,
        cacheRead: undefined,
        cacheWrite: undefined,
      },
      outputTokens: { total: undefined, text: undefined, reasoning: undefined },
    };
  }
  const noCache = usage.input_tokens;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const reasoning = (
    usage as { output_tokens_details?: { thinking_tokens?: number } }
  ).output_tokens_details?.thinking_tokens;
  return {
    inputTokens: {
      total: noCache + cacheRead + cacheWrite,
      noCache,
      cacheRead,
      cacheWrite,
    },
    outputTokens: {
      total: usage.output_tokens,
      text:
        reasoning === undefined ? undefined : usage.output_tokens - reasoning,
      reasoning,
    },
  };
};

/** tool_result の content を AI SDK の result（JSON 値）にする。 */
const toToolResultValue = (content: unknown, toolName: string): string => {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((block: { type?: string; text?: string; tool_name?: unknown }) =>
        block.type === "text" && typeof block.text === "string"
          ? block.text
          : toolName === "ToolSearch" &&
              block.type === "tool_reference" &&
              typeof block.tool_name === "string" &&
              /^[\w.-]+$/.test(block.tool_name)
            ? `[tool_reference: ${block.tool_name}]`
            : `[${block.type ?? "unknown"}]`,
      )
      .join("\n");
  }
  return JSON.stringify(content ?? null);
};

/**
 * SDKMessage を LanguageModelV4 の stream part に変換する。
 * Claude Code の 1 ターン（1 回の query）につき 1 つ作る。
 *
 * - テキストと thinking は stream_event（partial）から組み立てる
 * - ツール呼び出しは assistant メッセージの tool_use から、結果は user メッセージの tool_result から作る
 * - サブエージェント内のメッセージ（parent_tool_use_id あり）は MVP では流さない
 * - 未知のメッセージは無視する（docs/spikes/sdk-messages.md）
 */
export class StreamMapper {
  private messageIndex = 0;
  private readonly openBlocks = new Map<
    number,
    { kind: BlockKind; id: string }
  >();
  private readonly toolNames = new Map<string, string>();
  private sessionId: string | undefined;
  private lastAssistantUuid: string | undefined;
  private availableTools: string[] | undefined;
  private fastModeState: FastModeState | undefined;
  private fastModeDisabledReason: FastModeDisabledReason | undefined;
  private promptCache: PromptCacheObservation | undefined;
  /** 直前にメッセージが届いた時刻（最初は query を始める前）。 */
  private lastEventAt: number;

  constructor(private readonly now: () => number = Date.now) {
    this.lastEventAt = now();
  }

  map(message: SDKMessage): LanguageModelV4StreamPart[] {
    const previousEventAt = this.lastEventAt;
    this.lastEventAt = this.now();
    if (
      message.type === "stream_event" &&
      message.event.type === "message_start" &&
      (message.parent_tool_use_id === null ||
        message.parent_tool_use_id === undefined)
    ) {
      this.observeCache(
        (message.event.message as { usage?: MessageStartUsage }).usage,
        previousEventAt,
      );
    }
    if (
      "parent_tool_use_id" in message &&
      message.parent_tool_use_id !== null &&
      message.parent_tool_use_id !== undefined
    ) {
      return [];
    }
    if ("session_id" in message && typeof message.session_id === "string") {
      this.sessionId = message.session_id;
    }

    switch (message.type) {
      case "system":
        if (message.subtype === "init") {
          this.availableTools = message.tools;
          this.fastModeState = message.fast_mode_state;
          this.fastModeDisabledReason = message.fast_mode_disabled_reason;
          return [
            {
              type: "response-metadata",
              modelId: message.model,
              timestamp: new Date(),
            },
          ];
        }
        return [];
      case "stream_event":
        return this.mapStreamEvent(message.event);
      case "assistant":
        return this.mapAssistant(message);
      case "user":
        return this.mapUser(message);
      case "result":
        return this.closeOpenBlocks().concat(this.mapResult(message));
      default:
        return [];
    }
  }

  /** 中断などで result が来ないまま終わるときに、開いているブロックを閉じる。 */
  closeOpenBlocks(): LanguageModelV4StreamPart[] {
    const parts: LanguageModelV4StreamPart[] = [];
    for (const block of this.openBlocks.values()) {
      parts.push(this.endPart(block));
    }
    this.openBlocks.clear();
    return parts;
  }

  metadata(
    result?: SDKResultMessage,
  ): ClaudeCodeProviderMetadata & SharedV4ProviderMetadata[string] {
    const modelUsage = toModelUsageTotals(result?.modelUsage);
    const fastModeState = result?.fast_mode_state ?? this.fastModeState;
    const fastModeDisabledReason =
      result?.fast_mode_disabled_reason ??
      (result?.fast_mode_state === undefined
        ? this.fastModeDisabledReason
        : undefined);
    return {
      sessionId: this.sessionId,
      lastAssistantUuid: this.lastAssistantUuid,
      costUsd: result?.total_cost_usd,
      durationMs: result?.duration_ms,
      numTurns: result?.num_turns,
      permissionDenials: (result?.permission_denials ?? []).map((denial) => ({
        toolName: denial.tool_name,
        toolUseId: denial.tool_use_id,
      })),
      ...(this.availableTools === undefined
        ? {}
        : { availableTools: this.availableTools }),
      ...(fastModeState === undefined ? {} : { fastModeState }),
      ...(fastModeDisabledReason === undefined
        ? {}
        : { fastModeDisabledReason }),
      ...(this.promptCache === undefined
        ? {}
        : { promptCache: this.promptCache }),
      ...(modelUsage === undefined ? {} : { modelUsage }),
    };
  }

  private observeCache(
    usage: MessageStartUsage | undefined,
    requestStartedAt: number,
  ) {
    if (usage === undefined) {
      this.promptCache = undefined;
      return;
    }
    const write = usage.cache_creation_input_tokens ?? 0;
    const write5m = usage.cache_creation?.ephemeral_5m_input_tokens;
    const write1h = usage.cache_creation?.ephemeral_1h_input_tokens;
    this.promptCache = {
      requestStartedAt,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      // 内訳が無ければ TTL を決めない（5 分・1 時間の両方に入れて「混在」扱いにする）
      cacheWrite5mTokens: write5m ?? (write1h === undefined ? write : 0),
      cacheWrite1hTokens: write1h ?? (write5m === undefined ? write : 0),
      ...(typeof usage.input_tokens === "number"
        ? { uncachedInputTokens: usage.input_tokens }
        : {}),
    };
  }

  private mapStreamEvent(
    event: Extract<SDKMessage, { type: "stream_event" }>["event"],
  ): LanguageModelV4StreamPart[] {
    switch (event.type) {
      case "message_start":
        this.messageIndex += 1;
        return [];
      case "content_block_start": {
        const block = event.content_block;
        const id = `${this.messageIndex}-${event.index}`;
        switch (block.type) {
          case "text":
            this.openBlocks.set(event.index, { kind: "text", id });
            return [{ type: "text-start", id }];
          case "thinking":
            this.openBlocks.set(event.index, { kind: "reasoning", id });
            return [{ type: "reasoning-start", id }];
          case "tool_use":
            this.toolNames.set(block.id, block.name);
            this.openBlocks.set(event.index, {
              kind: "tool-input",
              id: block.id,
            });
            return [
              {
                type: "tool-input-start",
                id: block.id,
                toolName: block.name,
                providerExecuted: true,
                dynamic: true,
              },
            ];
          default:
            return [];
        }
      }
      case "content_block_delta": {
        const block = this.openBlocks.get(event.index);
        if (block === undefined) {
          return [];
        }
        const delta = event.delta;
        if (delta.type === "text_delta" && block.kind === "text") {
          return [{ type: "text-delta", id: block.id, delta: delta.text }];
        }
        if (delta.type === "thinking_delta" && block.kind === "reasoning") {
          return [
            { type: "reasoning-delta", id: block.id, delta: delta.thinking },
          ];
        }
        if (delta.type === "input_json_delta" && block.kind === "tool-input") {
          return [
            {
              type: "tool-input-delta",
              id: block.id,
              delta: delta.partial_json,
            },
          ];
        }
        return [];
      }
      case "content_block_stop": {
        const block = this.openBlocks.get(event.index);
        if (block === undefined) {
          return [];
        }
        this.openBlocks.delete(event.index);
        return [this.endPart(block)];
      }
      default:
        return [];
    }
  }

  private mapAssistant(
    message: Extract<SDKMessage, { type: "assistant" }>,
  ): LanguageModelV4StreamPart[] {
    this.lastAssistantUuid = message.uuid;
    const parts: LanguageModelV4StreamPart[] = [];
    if (message.error !== undefined) {
      // 認証・課金・レート制限などのエラー。本文は Claude Code が作った説明文なので detail に残す
      const detail = message.message.content
        .map((block) => (block.type === "text" ? block.text : ""))
        .join("")
        .trim();
      parts.push({
        type: "error",
        error: new ClaudeCodeApiError({
          kind: message.error,
          detail: detail === "" ? undefined : detail,
        }),
      });
      return parts;
    }
    for (const block of message.message.content) {
      if (block.type === "tool_use") {
        this.toolNames.set(block.id, block.name);
        parts.push({
          type: "tool-call",
          toolCallId: block.id,
          toolName: block.name,
          input: JSON.stringify(block.input ?? {}),
          providerExecuted: true,
          dynamic: true,
        });
      }
    }
    return parts;
  }

  private mapUser(
    message: Extract<SDKMessage, { type: "user" }>,
  ): LanguageModelV4StreamPart[] {
    const content = message.message.content;
    if (!Array.isArray(content)) {
      return [];
    }
    const parts: LanguageModelV4StreamPart[] = [];
    const singleResult =
      content.filter((block) => block.type === "tool_result").length === 1;
    for (const block of content) {
      if (block.type === "tool_result") {
        const toolName = this.toolNames.get(block.tool_use_id) ?? "unknown";
        // TaskCreate が払い出した ID など、Claude Code の構造化した結果を保存する。
        const structuredResult =
          singleResult &&
          block.is_error !== true &&
          CLAUDE_WORK_PLAN_TOOLS.has(toolName) &&
          typeof message.tool_use_result === "object" &&
          message.tool_use_result !== null
            ? (message.tool_use_result as JSONObject)
            : undefined;
        parts.push({
          type: "tool-result",
          toolCallId: block.tool_use_id,
          toolName,
          result:
            structuredResult ?? toToolResultValue(block.content, toolName),
          ...(block.is_error === true ? { isError: true } : {}),
          dynamic: true,
        });
      }
    }
    return parts;
  }

  private mapResult(result: SDKResultMessage): LanguageModelV4StreamPart[] {
    const parts: LanguageModelV4StreamPart[] = [];
    if (result.subtype !== "success") {
      parts.push({
        type: "error",
        error: new ClaudeCodeExecutionError({
          subtype: result.subtype,
          errors: result.errors,
        }),
      });
    }
    return [
      ...parts,
      {
        type: "finish",
        usage: mapUsage(result.usage),
        finishReason: mapFinishReason(result),
        providerMetadata: { [PROVIDER_NAME]: this.metadata(result) },
      },
    ];
  }

  private endPart(block: {
    kind: BlockKind;
    id: string;
  }): LanguageModelV4StreamPart {
    switch (block.kind) {
      case "text":
        return { type: "text-end", id: block.id };
      case "reasoning":
        return { type: "reasoning-end", id: block.id };
      case "tool-input":
        return { type: "tool-input-end", id: block.id };
    }
  }
}
