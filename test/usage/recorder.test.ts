import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import type { LanguageModelUsage } from "ai";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createGoalRunRepository } from "../../src/db/goal-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import type { UsageAmount } from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  createUsageRepository,
  type UsageRepository,
} from "../../src/db/usage-repository.ts";
import type { ClaudeCodeProviderMetadata } from "../../src/provider/index.ts";
import {
  createUsageRecorder,
  type UsageRecorder,
} from "../../src/usage/recorder.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const totals = (
  input: number,
  output: number,
  read: number,
  write: number,
  costUsd: number,
) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheCreationTokens: write,
  costUsd,
});

const metadata = (
  sessionId: string,
  assistantUuid: string,
  modelUsage: Record<string, ReturnType<typeof totals>>,
): ClaudeCodeProviderMetadata => ({
  sessionId,
  lastAssistantUuid: assistantUuid,
  costUsd: Object.values(modelUsage).reduce((sum, u) => sum + u.costUsd, 0),
  durationMs: 1,
  numTurns: 1,
  permissionDenials: [],
  modelUsage,
});

const sdkUsage = (
  input: number,
  output: number,
  read: number,
  write: number,
): LanguageModelUsage =>
  ({
    inputTokens: input + read + write,
    outputTokens: output,
    totalTokens: input + read + write + output,
    inputTokenDetails: {
      noCacheTokens: input,
      cacheReadTokens: read,
      cacheWriteTokens: write,
    },
    outputTokenDetails: {
      textTokens: output,
      reasoningTokens: undefined,
    },
  }) as LanguageModelUsage;

let usage: UsageRepository;
let recorder: UsageRecorder;
let taskId: string;
let chatId: string;
let goalChatId: string;
let managerChatId: string;
const errors: unknown[] = [];

beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  usage = createUsageRepository(db);
  errors.length = 0;
  recorder = createUsageRecorder({
    repository: usage,
    onError: (error) => errors.push(error),
  });
  const tasks = createTaskRepository(db);
  const chats = createChatRepository(db);
  taskId = unwrap(tasks.createTask({ name: "使用量", directories: ["/w"] })).id;
  chatId = unwrap(chats.createChat({ cwd: "/w", taskId })).id;
  goalChatId = unwrap(chats.createChat({ cwd: "/w", taskId })).id;
  unwrap(
    createGoalRunRepository(db).start({
      taskId,
      chatId: goalChatId,
      goal: "テストが通る",
    }),
  );
  managerChatId = unwrap(
    chats.getOrCreateManagerChat({ taskId, title: "管理", cwd: "/w" }),
  ).id;
});

const all = () => unwrap(usage.listSince(new Date(0)));
const modelsOf = (index: number): Record<string, UsageAmount> | undefined =>
  all()[index]?.models;

describe("使用量の記録（#489）", () => {
  test("会話の回答は、resume した時点の累計との差を記録する。fork は分岐点の累計との差", () => {
    // 1 回目: 新しいセッション。累計がそのまま今回の分
    recorder.recordAnswer({
      chatId,
      agent: "claude-code",
      model: "default",
      metadata: metadata("s1", "u1", { opus: totals(10, 100, 0, 5000, 0.2) }),
      usage: sdkUsage(10, 100, 0, 5000),
    });
    // 2 回目: s1 を resume。SDK の値は s1 の累計
    recorder.recordAnswer({
      chatId,
      agent: "claude-code",
      model: "default",
      metadata: metadata("s1", "u2", {
        opus: totals(12, 150, 5000, 5200, 0.3),
      }),
      usage: sdkUsage(2, 50, 5000, 200),
      resume: { sessionId: "s1" },
    });
    // 分岐: s1 の 1 回目の回答（u1）から fork。分岐点の累計との差
    recorder.recordAnswer({
      chatId,
      agent: "claude-code",
      model: "default",
      metadata: metadata("s2", "u3", {
        opus: totals(11, 130, 5000, 5100, 0.25),
      }),
      usage: sdkUsage(1, 30, 5000, 100),
      resume: { sessionId: "s1", at: "u1" },
    });
    expect(all().map((row) => row.kind)).toEqual(["chat", "chat", "chat"]);
    expect(all().map((row) => row.taskId)).toEqual([taskId, taskId, taskId]);
    expect(modelsOf(0)).toEqual({ opus: totals(10, 100, 0, 5000, 0.2) });
    expect(modelsOf(1)).toEqual({ opus: totals(2, 50, 5000, 200, 0.1) });
    expect(modelsOf(2)).toEqual({ opus: totals(1, 30, 5000, 100, 0.05) });
    expect(errors).toEqual([]);
  });

  test("記録を始める前からの会話は、本体のやり取りの量だけを残し、費用の目安は分からないものとする", () => {
    recorder.recordAnswer({
      chatId,
      agent: "claude-code",
      model: "default",
      metadata: metadata("old", "u9", {
        "claude-opus": totals(100, 9000, 90000, 20000, 3),
        "claude-haiku": totals(50, 10, 0, 0, 0.01),
      }),
      usage: sdkUsage(3, 40, 30000, 500),
      resume: { sessionId: "old" },
    });
    expect(modelsOf(0)).toEqual({
      "claude-opus": {
        inputTokens: 3,
        outputTokens: 40,
        cacheReadTokens: 30000,
        cacheCreationTokens: 500,
        costUsd: null,
      },
    });
    // 次の回答からは、この累計との差になる
    recorder.recordAnswer({
      chatId,
      agent: "claude-code",
      model: "default",
      metadata: metadata("old", "u10", {
        "claude-opus": totals(101, 9010, 120000, 20000, 3.02),
        "claude-haiku": totals(50, 10, 0, 0, 0.01),
      }),
      usage: sdkUsage(1, 10, 30000, 0),
      resume: { sessionId: "old" },
    });
    expect(modelsOf(1)).toEqual({
      "claude-opus": totals(1, 10, 30000, 0, 0.02),
    });
  });

  test("ゴールの実行・タスク管理スレッド・Codex の会話を分けて記録する", () => {
    for (const id of [goalChatId, managerChatId]) {
      recorder.recordAnswer({
        chatId: id,
        agent: "claude-code",
        model: "default",
        metadata: metadata(`s-${id}`, "u", { opus: totals(1, 1, 0, 0, 0.01) }),
        usage: sdkUsage(1, 1, 0, 0),
      });
    }
    recorder.recordAnswer({
      chatId,
      agent: "codex",
      model: "gpt-5",
      metadata: undefined,
      usage: sdkUsage(100, 20, 300, 0),
    });
    expect(all().map((row) => [row.kind, row.agent])).toEqual([
      ["goal", "claude-code"],
      ["task-manager", "claude-code"],
      ["chat", "codex"],
    ]);
    expect(modelsOf(2)).toEqual({
      "gpt-5": {
        inputTokens: 100,
        outputTokens: 20,
        cacheReadTokens: 300,
        cacheCreationTokens: 0,
        costUsd: null,
      },
    });
  });

  test("裏の処理は SDK の値をそのまま記録し、会話だけ分かればタスクを補う", () => {
    recorder.recordCall({
      kind: "answer-summary",
      model: "haiku",
      metadata: metadata("x", "y", {
        "claude-haiku": totals(300, 20, 0, 0, 0.001),
      }),
      scope: { chatId },
    });
    // モデルごとの量が無ければ、AI SDK の使用量を呼び出したモデルで残す
    recorder.recordCall({
      kind: "tags",
      model: "haiku",
      metadata: undefined,
      usage: sdkUsage(10, 5, 0, 0),
    });
    // 何も使っていなければ残さない
    recorder.recordCall({
      kind: "tags",
      model: "haiku",
      metadata: undefined,
      usage: sdkUsage(0, 0, 0, 0),
    });
    const rows = all();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      kind: "answer-summary",
      taskId,
      chatId,
      sessionId: null,
      totals: null,
    });
    expect(rows[1]?.models).toEqual({
      haiku: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 0,
        cacheCreationTokens: 0,
        costUsd: null,
      },
    });
  });

  test("古い記録を消す", () => {
    unwrap(
      usage.record({
        kind: "chat",
        agent: "claude-code",
        taskId: null,
        chatId: null,
        models: { opus: totals(1, 1, 0, 0, 0) },
        createdAt: new Date("2025-01-01T00:00:00Z"),
      }),
    );
    unwrap(
      usage.record({
        kind: "chat",
        agent: "claude-code",
        taskId: null,
        chatId: null,
        models: { opus: totals(1, 1, 0, 0, 0) },
        createdAt: new Date("2026-06-01T00:00:00Z"),
      }),
    );
    expect(unwrap(usage.pruneBefore(new Date("2026-01-01T00:00:00Z")))).toBe(1);
    expect(all()).toHaveLength(1);
    expect(unwrap(usage.listSince(new Date("2026-07-01T00:00:00Z")))).toEqual(
      [],
    );
  });
});
