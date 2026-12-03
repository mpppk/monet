import { describe, expect, test } from "bun:test";
import type { UsageAmount } from "../../src/db/schema.ts";
import {
  breakdownUsage,
  summarizeUsage,
  type UsageRecordInput,
  usageSince,
} from "../../src/usage/usage.ts";

const amount = (
  input: number,
  output: number,
  read = 0,
  write = 0,
  costUsd: number | null = 0,
): UsageAmount => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: read,
  cacheCreationTokens: write,
  costUsd,
});

describe("resume したセッションの、今回の呼び出しの分（#489）", () => {
  test("元のセッションの累計との差を今回の分にし、使っていないモデルは除く", () => {
    const base = {
      opus: amount(10, 100, 1000, 500, 0.2),
      haiku: amount(5, 5, 0, 0, 0.001),
    };
    const current = {
      opus: amount(12, 150, 2500, 600, 0.3),
      haiku: amount(5, 5, 0, 0, 0.001),
    };
    expect(usageSince(current, base)).toEqual({
      opus: amount(2, 50, 1500, 100, 0.1),
    });
  });

  test("基準が無い・累計が減った（数え直した）モデルは、今回の累計をそのまま今回の分にする", () => {
    expect(usageSince({ opus: amount(1, 2, 3, 4, 0.5) }, undefined)).toEqual({
      opus: amount(1, 2, 3, 4, 0.5),
    });
    expect(
      usageSince(
        { opus: amount(1, 2, 3, 4, 0.5), sonnet: amount(1, 1) },
        { opus: amount(5, 5, 5, 5, 1) },
      ),
    ).toEqual({ opus: amount(1, 2, 3, 4, 0.5), sonnet: amount(1, 1) });
  });
});

const record = (
  kind: string,
  models: Record<string, UsageAmount>,
  scope: { taskId?: string; chatId?: string; agent?: string } = {},
): UsageRecordInput => ({
  kind,
  agent: scope.agent ?? "claude-code",
  taskId: scope.taskId ?? null,
  chatId: scope.chatId ?? null,
  models,
});

describe("使用量の集計（#489）", () => {
  const records = [
    record(
      "chat",
      { opus: amount(10, 100, 5000, 0, 0.1) },
      { taskId: "t1", chatId: "c1" },
    ),
    record(
      "chat",
      { opus: amount(10, 50, 0, 8000, 0.3) },
      { taskId: "t1", chatId: "c1" },
    ),
    record(
      "chat",
      { opus: amount(1, 1, 0, 100, 0.01), haiku: amount(2, 2, 0, 0, 0.001) },
      { taskId: "t2", chatId: "c2" },
    ),
    record(
      "recommendation",
      { haiku: amount(300, 40, 0, 0, 0.002) },
      {
        taskId: "t1",
      },
    ),
    record(
      "recommendation",
      { haiku: amount(200, 30, 0, 0, 0.001) },
      {
        taskId: "t2",
      },
    ),
    record(
      "task-manager",
      { opus: amount(5, 5, 10, 0, 0.05) },
      {
        taskId: "t1",
        chatId: "m1",
      },
    ),
    record(
      "chat",
      { "gpt-5": amount(100, 10, 50, 0, null) },
      {
        chatId: "x1",
        agent: "codex",
      },
    ),
    record("unknown-kind", { opus: amount(1, 1) }),
  ];

  test("処理の種類・モデルごとに、会話の回答はキャッシュの読み込みあり・なしに分けて集計する", () => {
    const rows = summarizeUsage(records).map(
      ({ kind, model, agent, cache, calls, costUsd, costUnknownCalls }) => ({
        kind,
        model,
        agent,
        cache,
        calls,
        costUsd,
        costUnknownCalls,
      }),
    );
    expect(rows).toEqual([
      {
        kind: "chat",
        model: "opus",
        agent: "claude-code",
        cache: "none",
        calls: 2,
        costUsd: 0.31,
        costUnknownCalls: 0,
      },
      {
        kind: "chat",
        model: "opus",
        agent: "claude-code",
        cache: "read",
        calls: 1,
        costUsd: 0.1,
        costUnknownCalls: 0,
      },
      {
        kind: "chat",
        model: "haiku",
        agent: "claude-code",
        cache: "none",
        calls: 1,
        costUsd: 0.001,
        costUnknownCalls: 0,
      },
      {
        kind: "chat",
        model: "gpt-5",
        agent: "codex",
        cache: "read",
        calls: 1,
        costUsd: 0,
        costUnknownCalls: 1,
      },
      {
        kind: "task-manager",
        model: "opus",
        agent: "claude-code",
        cache: "read",
        calls: 1,
        costUsd: 0.05,
        costUnknownCalls: 0,
      },
      {
        kind: "recommendation",
        model: "haiku",
        agent: "claude-code",
        cache: null,
        calls: 2,
        costUsd: 0.003,
        costUnknownCalls: 0,
      },
    ]);
    const recommendation = summarizeUsage(records).find(
      (row) => row.kind === "recommendation",
    );
    expect(recommendation).toMatchObject({
      inputTokens: 500,
      outputTokens: 70,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
    });
  });

  test("回答の中で別のモデルを呼んだ分も、その回答のキャッシュの読み込みの有無の側に入れる", () => {
    const rows = summarizeUsage([
      record("chat", {
        opus: amount(2, 100, 20000, 0, 0.01),
        haiku: amount(1400, 20, 0, 0, 0.0001),
      }),
      record("chat", {
        opus: amount(2, 100, 0, 17000, 0.15),
        haiku: amount(1400, 20, 0, 0, 0.0001),
      }),
    ]);
    expect(
      rows.map(({ model, cache, calls }) => [model, cache, calls]),
    ).toEqual([
      ["opus", "none", 1],
      ["opus", "read", 1],
      ["haiku", "read", 1],
      ["haiku", "none", 1],
    ]);
  });

  test("行の内訳を、タスク・会話ごとに費用の目安の大きい順に出す", () => {
    expect(
      breakdownUsage(records, {
        kind: "recommendation",
        model: "haiku",
        agent: "claude-code",
        cache: null,
      }).map(({ taskId, chatId, calls, inputTokens }) => ({
        taskId,
        chatId,
        calls,
        inputTokens,
      })),
    ).toEqual([
      { taskId: "t1", chatId: null, calls: 1, inputTokens: 300 },
      { taskId: "t2", chatId: null, calls: 1, inputTokens: 200 },
    ]);
    expect(
      breakdownUsage(records, {
        kind: "chat",
        model: "opus",
        agent: "claude-code",
        cache: "none",
      }).map(({ taskId, chatId, calls, costUsd }) => ({
        taskId,
        chatId,
        calls,
        costUsd,
      })),
    ).toEqual([
      { taskId: "t1", chatId: "c1", calls: 1, costUsd: 0.3 },
      { taskId: "t2", chatId: "c2", calls: 1, costUsd: 0.01 },
    ]);
  });
});
