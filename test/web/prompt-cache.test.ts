import { describe, expect, test } from "bun:test";
import type { ChatUIMessage } from "../../src/chat/chat-service.ts";
import type { PromptCacheObservation } from "../../src/provider/map-stream.ts";
import {
  estimateFromObservations,
  estimatePromptCache,
  formatRemaining,
  promptCacheBreakdown,
} from "../../src/web/lib/prompt-cache.ts";

const user: ChatUIMessage = {
  id: crypto.randomUUID(),
  role: "user",
  parts: [{ type: "text", text: "質問" }],
};

const answer = (
  promptCache: Partial<PromptCacheObservation> | undefined,
  model = "opus",
): ChatUIMessage => ({
  id: crypto.randomUUID(),
  role: "assistant",
  parts: [{ type: "text", text: "回答" }],
  metadata: {
    model,
    claudeCode: {
      sessionId: "s",
      lastAssistantUuid: "u",
      costUsd: undefined,
      durationMs: undefined,
      numTurns: undefined,
      permissionDenials: [],
      ...(promptCache === undefined
        ? {}
        : {
            promptCache: {
              requestStartedAt: 0,
              cacheReadTokens: 0,
              cacheWrite5mTokens: 0,
              cacheWrite1hTokens: 0,
              ...promptCache,
            },
          }),
    },
  },
});

describe("estimatePromptCache", () => {
  test("回答が無ければ何も出さない", () => {
    expect(estimatePromptCache([user], "opus")).toEqual({ state: "none" });
  });

  test("最後のリクエストの開始時刻に、書き込んだ TTL を足す", () => {
    expect(
      estimatePromptCache(
        [user, answer({ requestStartedAt: 1_000, cacheWrite1hTokens: 10 })],
        "opus",
      ),
    ).toEqual({
      state: "active",
      expiresAt: 1_000 + 3_600_000,
      ttlSeconds: 3600,
    });
    expect(
      estimatePromptCache(
        [user, answer({ requestStartedAt: 1_000, cacheWrite5mTokens: 10 })],
        "opus",
      ),
    ).toEqual({ state: "active", expiresAt: 1_000 + 300_000, ttlSeconds: 300 });
  });

  test("読み込みだけなら、前に書き込んだときの TTL で延長する", () => {
    expect(
      estimatePromptCache(
        [
          user,
          answer({ requestStartedAt: 0, cacheWrite5mTokens: 10 }),
          user,
          answer({ requestStartedAt: 60_000, cacheReadTokens: 500 }),
        ],
        "opus",
      ),
    ).toMatchObject({ state: "active", expiresAt: 60_000 + 300_000 });
  });

  test("中断して観測の無い回答は飛ばし、それより前のリクエストを使う", () => {
    expect(
      estimatePromptCache(
        [
          user,
          answer({ requestStartedAt: 5, cacheWrite1hTokens: 10 }),
          user,
          answer(undefined),
        ],
        "opus",
      ),
    ).toMatchObject({ state: "active", expiresAt: 5 + 3_600_000 });
  });

  test("観測できない・使っていない・TTL が混在・TTL が分からない・モデルを変えたときは不明", () => {
    const cases: [ChatUIMessage[], string][] = [
      [[user, answer(undefined)], "opus"],
      [[user, answer({})], "opus"],
      [
        [user, answer({ cacheWrite5mTokens: 1, cacheWrite1hTokens: 1 })],
        "opus",
      ],
      [[user, answer({ cacheReadTokens: 100 })], "opus"],
      [[user, answer({ cacheWrite1hTokens: 1 })], "sonnet"],
    ];
    for (const [messages, model] of cases) {
      expect(estimatePromptCache(messages, model).state).toBe("unknown");
    }
  });
});

test("Codex の読み込み・書き込みのどちらかを観測すると、実測にもとづいて 30 分を目安にする（#682）", () => {
  const cache = { source: "codex" as const, observedAt: 1_000 };
  for (const tokens of [{ cacheReadTokens: 1 }, { cacheWriteTokens: 1 }]) {
    expect(
      estimateFromObservations(
        [{ cache: { ...cache, ...tokens }, model: "gpt" }],
        "gpt",
      ),
    ).toMatchObject({
      state: "active",
      expiresAt: 1_000 + 30 * 60 * 1000,
      ttlSeconds: 30 * 60,
    });
  }
  expect(
    estimateFromObservations(
      [
        {
          cache: { ...cache, cacheReadTokens: 0, cacheWriteTokens: 0 },
          model: "gpt",
        },
      ],
      "gpt",
    ).state,
  ).toBe("unknown");
});

test("formatRemaining", () => {
  expect(formatRemaining(260_000)).toBe("4:20");
  expect(formatRemaining(3_600_000)).toBe("1:00:00");
  expect(formatRemaining(500)).toBe("0:01");
  expect(formatRemaining(-5)).toBe("0:00");
});

describe("promptCacheBreakdown（#516）", () => {
  test("回答が無ければ出さず、キャッシュの情報が無ければ取得できていないとする", () => {
    expect(promptCacheBreakdown([user])).toEqual({ state: "none" });
    expect(promptCacheBreakdown([user, answer(undefined)])).toEqual({
      state: "unknown",
    });
  });

  test("最後に観測できた回答の読み込み・書き込み（TTL）・キャッシュなしを出す", () => {
    expect(
      promptCacheBreakdown([
        user,
        answer({ cacheReadTokens: 1, cacheWrite5mTokens: 2 }),
        user,
        answer({
          cacheReadTokens: 42_800,
          cacheWrite1hTokens: 2_100,
          uncachedInputTokens: 310,
        }),
        // 中断などで観測が無い回答は飛ばす
        user,
        answer(undefined),
      ]),
    ).toEqual({
      state: "observed",
      rows: [
        { label: "読み込み", tokens: 42_800 },
        { label: "書き込み", tokens: 2_100, note: "TTL 1 時間" },
        { label: "キャッシュなし", tokens: 310 },
      ],
    });
  });

  test("古い回答（キャッシュなしを残していない）では、その行を出さない。TTL が分からない書き込みは「TTL 不明」", () => {
    expect(
      promptCacheBreakdown([
        user,
        answer({ cacheWrite5mTokens: 100, cacheWrite1hTokens: 100 }),
      ]),
    ).toEqual({
      state: "observed",
      rows: [
        { label: "読み込み", tokens: 0 },
        { label: "書き込み", tokens: 100, note: "TTL 不明" },
      ],
    });
    expect(
      promptCacheBreakdown([user, answer({ cacheReadTokens: 5 })]),
    ).toEqual({
      state: "observed",
      rows: [
        { label: "読み込み", tokens: 5 },
        { label: "書き込み", tokens: 0 },
      ],
    });
  });
});
