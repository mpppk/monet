import type {
  LanguageModelV4,
  LanguageModelV4CallOptions,
  LanguageModelV4GenerateResult,
  LanguageModelV4StreamPart,
  LanguageModelV4StreamResult,
} from "@ai-sdk/provider";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import {
  type Query,
  type SDKControlGetContextUsageResponse,
  query as sdkQuery,
} from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import { isSubagentSdkEvent } from "../chat/subagent.ts";
import {
  backgroundWaitCeilingMs,
  createBackgroundWait,
  isTurnActivity,
} from "./background-wait.ts";
import { collectWarnings, readCallOptions } from "./call-options.ts";
import { collectStream } from "./collect-stream.ts";
import {
  buildQueryOptions,
  extractLatestUserPrompt,
  holdOpen,
  toQueryPrompt,
} from "./convert-prompt.ts";
import { classifyThrownError } from "./errors.ts";
import { StreamMapper } from "./map-stream.ts";
import { echoedSteeringUuids, startedSteeringUuid } from "./steering.ts";
import {
  type ClaudeCodeModelId,
  type ClaudeCodeProviderSettings,
  PROVIDER_NAME,
  type QueryFunction,
} from "./types.ts";

/** コンテキストの使用量の問い合わせを待つ時間。答えが無ければ取らずに進む。 */
const CONTEXT_USAGE_TIMEOUT_MS = 5000;

/** 差し込みが取り込まれるのを待つ時間と、取り込まれてから回答が始まるのを待つ時間。 */
const STEERING_ACCEPT_TIMEOUT_MS = 2_000;
const STEERING_START_TIMEOUT_MS = 60_000;

const WAIT_EXPIRED_NOTICE =
  "バックグラウンドの作業が終わらないため、待つのをやめて作業を停止しました。";

/**
 * 回答のあとのコンテキストの使用量（#245）。query() が getContextUsage を持たない（テストの差し替えなど）・
 * 失敗した・時間内に答えなかったときは undefined。
 */
const readContextUsage = async (
  messages: Query | AsyncIterable<unknown>,
): Promise<SDKControlGetContextUsageResponse | undefined> => {
  if (!("getContextUsage" in messages)) return undefined;
  if (typeof messages.getContextUsage !== "function") return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      messages.getContextUsage({ detail: "summary" }),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), CONTEXT_USAGE_TIMEOUT_MS);
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
};

/**
 * Claude Agent SDK の `query()` を包む AI SDK の LanguageModel（spec v4）。
 * 1 回の呼び出しが Claude Code の 1 ターンに対応する。
 */
export class ClaudeCodeLanguageModel implements LanguageModelV4 {
  readonly specificationVersion = "v4";
  readonly provider = PROVIDER_NAME;
  readonly modelId: ClaudeCodeModelId;
  /** URL の画像などは扱わない。 */
  readonly supportedUrls: Record<string, RegExp[]> = {};

  readonly settings: ClaudeCodeProviderSettings;
  protected readonly query: QueryFunction;

  constructor(
    modelId: ClaudeCodeModelId,
    settings: ClaudeCodeProviderSettings,
  ) {
    this.modelId = modelId;
    this.settings = settings;
    this.query = settings.query ?? sdkQuery;
  }

  /** doStream の結果をまとめて返す。途中でエラーが起きたら例外にする（AI SDK との境界）。 */
  async doGenerate(
    options: LanguageModelV4CallOptions,
  ): Promise<LanguageModelV4GenerateResult> {
    const { stream, request } = await this.doStream(options);
    const collected = await collectStream(stream);
    if (collected.hasError) {
      throw collected.error;
    }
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
    if (Result.isFailure(prompt)) {
      // AI SDK との境界なので例外にする
      throw prompt.error;
    }
    const warnings = [...collectWarnings(options), ...prompt.value.warnings];

    const abortController = new AbortController();
    const abort = () => abortController.abort(options.abortSignal?.reason);
    if (options.abortSignal?.aborted) {
      abort();
    } else {
      options.abortSignal?.addEventListener("abort", abort, { once: true });
    }

    // バックグラウンドの作業を待って回答が続く間は、入力を開けておく（#1272）
    let waitExpired = false;
    const backgroundWait = createBackgroundWait({
      ceilingMs: backgroundWaitCeilingMs(this.settings.env ?? process.env),
      onSettled: () => closeInput(),
      onExpired: () => {
        // 入力を閉じるだけでは Claude Code が作業の終わりを待ち続けるので、プロセスごと終える
        waitExpired = true;
        abortController.abort();
      },
    });
    const { canUseTool } = this.settings;
    const queryOptions = buildQueryOptions({
      modelId: this.modelId,
      settings:
        canUseTool === undefined
          ? this.settings
          : {
              ...this.settings,
              canUseTool: (...args) =>
                backgroundWait.duringApproval(() => canUseTool(...args)),
            },
      callOptions: options,
      abortController,
    });
    const mapper = new StreamMapper();
    const includeRaw = options.includeRawChunks === true;
    // コンテキストの使用量を取るなら、回答のあとに聞き終えるまで入力を開けておく（#245）
    const onContextUsage = prompt.value.text.trimStart().startsWith("/")
      ? undefined
      : this.settings.onContextUsage;
    const steering = this.settings.steering;
    const steeringPrompt =
      steering === undefined
        ? undefined
        : { messages: steering.messages, initialUuid: crypto.randomUUID() };
    // MCP サーバ・承認・フックの応答も入力で返すので、使うなら回答が終わるまで開けておく（#1272）
    const holdsInput =
      onContextUsage !== undefined ||
      steering !== undefined ||
      canUseTool !== undefined ||
      this.settings.mcpServers !== undefined ||
      this.settings.hooks !== undefined;
    let releaseInput = () => {};
    const inputDone = new Promise<void>((resolve) => {
      releaseInput = resolve;
    });
    const closeInput = () => {
      steering?.close();
      releaseInput();
    };
    abortController.signal.addEventListener("abort", closeInput, {
      once: true,
    });

    const stream = new ReadableStream<LanguageModelV4StreamPart>({
      start: async (controller) => {
        controller.enqueue({ type: "stream-start", warnings });
        let heldResult: SDKResultMessage | undefined;
        let inputTimeout: ReturnType<typeof setTimeout> | undefined;
        const flushHeldResult = () => {
          if (heldResult === undefined) return;
          for (const part of mapper.map(heldResult)) controller.enqueue(part);
          heldResult = undefined;
        };
        const armInputTimeout = (ms: number) => {
          clearTimeout(inputTimeout);
          inputTimeout = setTimeout(() => {
            inputTimeout = undefined;
            if (backgroundWait.expectsFollowUp()) backgroundWait.start();
            else closeInput();
          }, ms);
        };
        const clearInputTimeout = () => {
          clearTimeout(inputTimeout);
          inputTimeout = undefined;
        };
        try {
          const queryPrompt = toQueryPrompt({
            ...prompt.value,
            context: readCallOptions(options).context,
          });
          const messages = this.query({
            prompt: holdsInput
              ? holdOpen(queryPrompt, inputDone, steeringPrompt)
              : queryPrompt,
            options:
              steering === undefined
                ? queryOptions
                : {
                    ...queryOptions,
                    extraArgs: {
                      ...queryOptions.extraArgs,
                      "replay-user-messages": null,
                    },
                  },
          });
          for await (const message of messages) {
            // abort 後も SDK はバッファ済みのメッセージを流してくるので捨てる（docs/spikes/sdk-messages.md）
            if (abortController.signal.aborted) {
              break;
            }
            backgroundWait.observe(message);
            if (includeRaw) {
              controller.enqueue({ type: "raw", rawValue: message });
            }
            if (message.type === "rate_limit_event") {
              this.settings.onRateLimit?.(message.rate_limit_info);
            }
            if (isSubagentSdkEvent(message)) {
              try {
                this.settings.onSubagentEvent?.(message);
              } catch {
                // サブエージェントの進捗表示は回答の本体に影響させない
              }
            }
            if (steering !== undefined) {
              const hadPending = steering.hasPending();
              const started = startedSteeringUuid(message);
              if (started !== undefined) {
                if (started === steeringPrompt?.initialUuid) steering.enable();
                else steering.accept(started);
              }
              for (const uuid of echoedSteeringUuids(message))
                steering.accept(uuid);
              if (isTurnActivity(message)) {
                clearInputTimeout();
              } else if (
                inputTimeout !== undefined &&
                hadPending &&
                !steering.hasPending()
              ) {
                armInputTimeout(STEERING_START_TIMEOUT_MS);
              }
              if (message.type === "result") {
                const abortedBySteering =
                  (message.terminal_reason === "aborted_streaming" ||
                    message.terminal_reason === "aborted_tools") &&
                  (steering.hasPending() || steering.hasAccepted());
                if (
                  abortedBySteering ||
                  (steering.hasPending() && !message.is_error)
                ) {
                  // 差し込みのあとに別の結果が届くことがある。取り込まれなければ予約に戻す。
                  for (const part of mapper.closeOpenBlocks())
                    controller.enqueue(part);
                  heldResult = message;
                  armInputTimeout(
                    steering.hasPending()
                      ? STEERING_ACCEPT_TIMEOUT_MS
                      : STEERING_START_TIMEOUT_MS,
                  );
                  continue;
                }
                heldResult = undefined;
                clearInputTimeout();
                if (!backgroundWait.expectsFollowUp()) steering.close();
              }
            }
            for (const part of mapper.map(message)) {
              controller.enqueue(part);
            }
            if (message.type === "result") {
              if (onContextUsage !== undefined) {
                const usage = await readContextUsage(messages);
                if (usage !== undefined) {
                  try {
                    onContextUsage(usage);
                  } catch {
                    // 使用量の記録は回答に影響させない
                  }
                }
              }
              if (backgroundWait.expectsFollowUp()) backgroundWait.start();
              else closeInput();
            }
          }
          if (!abortController.signal.aborted) flushHeldResult();
        } catch (error) {
          if (!abortController.signal.aborted) {
            controller.enqueue({
              type: "error",
              error: classifyThrownError(
                error,
                this.settings.pathToClaudeCodeExecutable,
              ),
            });
          }
        } finally {
          clearInputTimeout();
          backgroundWait.stop();
          closeInput();
          // 待つのをやめただけなので、取っておいた結果で回答を終える
          if (waitExpired) {
            const id = "background-wait-expired";
            controller.enqueue({ type: "text-start", id });
            controller.enqueue({
              type: "text-delta",
              id,
              delta: WAIT_EXPIRED_NOTICE,
            });
            controller.enqueue({ type: "text-end", id });
            flushHeldResult();
          }
          options.abortSignal?.removeEventListener("abort", abort);
          if (abortController.signal.aborted) {
            for (const part of mapper.closeOpenBlocks()) {
              controller.enqueue(part);
            }
          }
          controller.close();
        }
      },
      cancel: () => {
        abortController.abort();
      },
    });

    return {
      stream,
      request: {
        body: {
          prompt: prompt.value.text,
          images: prompt.value.images.map((image) => image.mediaType),
          context: readCallOptions(options).context,
          model: queryOptions.model,
          resume: queryOptions.resume,
          resumeSessionAt: queryOptions.resumeSessionAt,
          forkSession: queryOptions.forkSession,
          effort: queryOptions.effort,
        },
      },
    };
  }
}
