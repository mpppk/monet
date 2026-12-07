import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { activePromptCaches } from "../../src/chat/prompt-cache-expiry.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import type { PromptCacheObservation } from "../../src/provider/map-stream.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const MINUTE = 60 * 1000;

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const repo = createChatRepository(db);
  let seq = 0;
  const answer = (
    chatId: string,
    cache: Partial<PromptCacheObservation> | undefined,
    model = "default",
  ) =>
    unwrap(
      repo.saveMessage(chatId, {
        id: `m${seq++}`,
        role: "assistant",
        parts: [{ type: "text", text: "回答" }],
        metadata: {
          model,
          claudeCode:
            cache === undefined
              ? {}
              : {
                  promptCache: {
                    requestStartedAt: 0,
                    cacheReadTokens: 0,
                    cacheWrite5mTokens: 0,
                    cacheWrite1hTokens: 0,
                    ...cache,
                  },
                },
        },
      }),
    );
  return { repo, answer };
};

describe("activePromptCaches（#515）", () => {
  test("会話ごとに、回答の下のタイマーと同じ考え方で期限を見積もる", () => {
    const { repo, answer } = setup();
    const now = Date.now();
    const write1h = unwrap(repo.createChat({ cwd: "/w" }));
    answer(write1h.id, {
      requestStartedAt: now - 20 * MINUTE,
      cacheWrite1hTokens: 100,
    });
    // 読み込みだけの最後のリクエストは、前に書き込んだときの TTL で延長されたとみなす
    const readOnly = unwrap(repo.createChat({ cwd: "/w" }));
    answer(readOnly.id, {
      requestStartedAt: now - 50 * MINUTE,
      cacheWrite1hTokens: 1,
    });
    answer(readOnly.id, undefined);
    answer(readOnly.id, {
      requestStartedAt: now - 2 * MINUTE,
      cacheReadTokens: 1,
    });
    // 5 分の TTL で、期限を過ぎた
    const expired = unwrap(repo.createChat({ cwd: "/w" }));
    answer(expired.id, {
      requestStartedAt: now - 6 * MINUTE,
      cacheWrite5mTokens: 100,
    });
    // モデルを変えた・観測が無い・回答が無い
    const switched = unwrap(repo.createChat({ cwd: "/w", model: "sonnet" }));
    answer(
      switched.id,
      { requestStartedAt: now, cacheWrite1hTokens: 1 },
      "opus",
    );
    const unobserved = unwrap(repo.createChat({ cwd: "/w" }));
    answer(unobserved.id, undefined);
    const blank = unwrap(repo.createChat({ cwd: "/w" }));

    const chats = unwrap(repo.listChats());
    expect(chats.map((chat) => chat.id).sort()).toEqual(
      [write1h, readOnly, expired, switched, unobserved, blank]
        .map((chat) => chat.id)
        .sort(),
    );
    const expiries = activePromptCaches(repo, chats, now);
    expect(Object.fromEntries(expiries)).toEqual({
      [write1h.id]: {
        state: "active",
        expiresAt: now + 40 * MINUTE,
        ttlSeconds: 3600,
      },
      [readOnly.id]: {
        state: "active",
        expiresAt: now + 58 * MINUTE,
        ttlSeconds: 3600,
      },
    });
  });

  test("1 時間より前に更新した会話は、メッセージを読まずに飛ばす", () => {
    const { repo, answer } = setup();
    const now = Date.now();
    const chat = unwrap(repo.createChat({ cwd: "/w" }));
    answer(chat.id, { requestStartedAt: now, cacheWrite1hTokens: 1 });
    const read: string[][] = [];
    const counting = {
      listPromptCacheObservations: (ids: readonly string[]) => {
        read.push([...ids]);
        return repo.listPromptCacheObservations(ids);
      },
    };
    const [row] = unwrap(repo.listChats());
    if (row === undefined) throw new Error("会話がありません");
    expect(
      activePromptCaches(
        counting,
        [{ ...row, updatedAt: new Date(now - 61 * MINUTE) }],
        now,
      ).size,
    ).toBe(0);
    expect(read).toEqual([]);
    expect(activePromptCaches(counting, [row], now).get(chat.id)).toEqual({
      state: "active",
      expiresAt: now + 60 * MINUTE,
      ttlSeconds: 3600,
    });
    expect(read).toEqual([[chat.id]]);
  });
});
