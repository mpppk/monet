/**
 * Claude などを呼んだときの使用量を記録する（#489）。記録に失敗しても、呼び出し元（回答・裏の処理）には
 * 影響させない。
 */
import { Result } from "@praha/byethrow";
import type { LanguageModelUsage } from "ai";
import type { AgentId, UsageAmount } from "../db/schema.ts";
import type { UsageRepository } from "../db/usage-repository.ts";
import type { ClaudeCodeProviderMetadata } from "../provider/map-stream.ts";
import type { UsageKind, UsageScope } from "./kinds.ts";
import { type UsageTotals, usageSince } from "./usage.ts";

/** AI SDK の使用量（Codex・GitHub Copilot、SDK がモデルごとの量を返さなかったとき）を、記録の形にする。 */
export const amountOfUsage = (
  usage: LanguageModelUsage | undefined,
  costUsd: number | null,
): UsageAmount | undefined => {
  if (usage === undefined) return undefined;
  const cacheRead = usage.inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = usage.inputTokenDetails?.cacheWriteTokens ?? 0;
  const input =
    usage.inputTokenDetails?.noCacheTokens ??
    Math.max(0, (usage.inputTokens ?? 0) - cacheRead - cacheWrite);
  const amount: UsageAmount = {
    inputTokens: input,
    outputTokens: usage.outputTokens ?? 0,
    cacheReadTokens: cacheRead,
    cacheCreationTokens: cacheWrite,
    costUsd,
  };
  return amount.inputTokens +
    amount.outputTokens +
    amount.cacheReadTokens +
    amount.cacheCreationTokens ===
    0 && !costUsd
    ? undefined
    : amount;
};

const totalsOf = (
  metadata: ClaudeCodeProviderMetadata | undefined,
): UsageTotals | undefined =>
  metadata?.modelUsage === undefined
    ? undefined
    : Object.fromEntries(
        Object.entries(metadata.modelUsage).map(([model, usage]) => [
          model,
          { ...usage, costUsd: usage.costUsd },
        ]),
      );

/** 累計のうち、いちばん多く出力したモデル（会話の本体のモデルとみなす）。 */
const mainModelOf = (totals: UsageTotals): string | undefined =>
  Object.entries(totals).sort(
    ([, a], [, b]) => b.outputTokens - a.outputTokens,
  )[0]?.[0];

/** 使用量の記録を残す期間（これより古い記録は起動時に消す）。 */
export const USAGE_RETENTION_MS = 365 * 24 * 60 * 60 * 1000;

export const createUsageRecorder = (deps: {
  repository: Pick<UsageRepository, "record" | "totalsOf" | "conversationOf">;
  onError?: ((error: unknown) => void) | undefined;
}) => {
  const onError =
    deps.onError ??
    ((error: unknown) => console.warn("使用量を記録できませんでした:", error));

  const save = (input: Parameters<UsageRepository["record"]>[0]) => {
    // 量が無くても、次の resume の基準になる累計は残す
    if (Object.keys(input.models).length === 0 && input.totals == null) return;
    const saved = deps.repository.record(input);
    if (Result.isFailure(saved)) onError(saved.error);
  };

  /** 会話からタスクを補う。 */
  const taskOf = (scope: UsageScope | undefined): string | null => {
    if (scope?.taskId != null) return scope.taskId;
    if (scope?.chatId == null) return null;
    const conversation = deps.repository.conversationOf(scope.chatId);
    return Result.isSuccess(conversation)
      ? (conversation.value?.taskId ?? null)
      : null;
  };

  return {
    /**
     * 裏の処理（推奨アクション・タイトルなど）の 1 回分を記録する。セッションを保存しない呼び出しなので、
     * SDK の累計がそのまま今回の分。
     */
    recordCall: (input: {
      kind: UsageKind;
      agent?: AgentId | undefined;
      /** 呼び出しに指定したモデル（SDK がモデルごとの量を返さなかったときに使う）。 */
      model: string;
      metadata: ClaudeCodeProviderMetadata | undefined;
      usage?: LanguageModelUsage | undefined;
      scope?: UsageScope | undefined;
    }) => {
      try {
        const totals = totalsOf(input.metadata);
        const fallback = amountOfUsage(
          input.usage,
          input.metadata?.costUsd ?? null,
        );
        save({
          kind: input.kind,
          agent: input.agent ?? "claude-code",
          taskId: taskOf(input.scope),
          chatId: input.scope?.chatId ?? null,
          models:
            totals ??
            (fallback === undefined ? {} : { [input.model]: fallback }),
        });
      } catch (error) {
        onError(error);
      }
    },

    /**
     * 会話の回答の 1 回分を記録する。resume・fork したセッションでは SDK の値が元のセッションからの累計なので、
     * resume した時点の累計（前の回答で記録したもの）との差を今回の分にする。前の累計が分からない
     * （記録を始める前からの会話）ときは、本体のやり取りの量だけを残し、費用の目安は分からないものとする。
     */
    recordAnswer: (input: {
      chatId: string;
      agent: string;
      /** 会話で選んだモデル。 */
      model: string;
      metadata: ClaudeCodeProviderMetadata | undefined;
      usage: LanguageModelUsage | undefined;
      /** 担当の状況の知らせで始まった、CoS の回答か（#1244）。 */
      event?: boolean | undefined;
      /** resume・fork したセッションと、fork の分岐点の assistant メッセージ。 */
      resume?: { sessionId: string; at?: string | undefined } | undefined;
    }) => {
      try {
        const conversation = deps.repository.conversationOf(input.chatId);
        if (Result.isFailure(conversation)) {
          onError(conversation.error);
          return;
        }
        const kind = input.event
          ? "cos-event"
          : (conversation.value?.kind ?? "chat");
        const taskId = conversation.value?.taskId ?? null;
        const totals = totalsOf(input.metadata);
        let models: UsageTotals;
        if (totals === undefined) {
          // Codex・GitHub Copilot など。費用の目安は Claude Code のものだけ
          const amount = amountOfUsage(
            input.usage,
            input.agent === "claude-code"
              ? (input.metadata?.costUsd ?? null)
              : null,
          );
          models = amount === undefined ? {} : { [input.model]: amount };
        } else if (input.resume === undefined) {
          models = totals;
        } else {
          const base = deps.repository.totalsOf(
            input.resume.sessionId,
            input.resume.at,
          );
          if (Result.isFailure(base)) onError(base.error);
          const baseline = Result.isSuccess(base) ? base.value : undefined;
          if (baseline !== undefined) {
            models = usageSince(totals, baseline);
          } else {
            const amount = amountOfUsage(input.usage, null);
            const main = mainModelOf(totals) ?? input.model;
            models = amount === undefined ? {} : { [main]: amount };
          }
        }
        save({
          kind,
          agent: input.agent,
          taskId,
          chatId: input.chatId,
          models,
          sessionId: input.metadata?.sessionId ?? null,
          assistantUuid: input.metadata?.lastAssistantUuid ?? null,
          totals: totals ?? null,
        });
      } catch (error) {
        onError(error);
      }
    },
  };
};

export type UsageRecorder = ReturnType<typeof createUsageRecorder>;
