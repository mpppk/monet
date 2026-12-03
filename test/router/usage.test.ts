import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const setup = () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const client = createRouterClient(router, { context: ctx.context });
  const send = (chatId: string, text: string) =>
    client.chat
      .send({
        chatId,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text }],
        },
      })
      .then(drain);
  return { ...ctx, client, send };
};

describe("使用量の集計と内訳（#489）", () => {
  test("会話の回答をキャッシュの読み込みあり・なしに分けて集計し、行の内訳をタスク・会話ごとに出す", async () => {
    const { client, send, usage } = setup();
    const task = await client.tasks.create({ name: "使用量を調べる" });
    const chat = await client.chats.create({ taskId: task.id });
    await send(chat.id, "1 回目");
    await send(chat.id, "2 回目");
    await send(chat.id, "3 回目");
    // 裏の処理の記録（推奨アクションなど）は、会話とは別の行
    usage.record({
      kind: "recommendation",
      agent: "claude-code",
      taskId: task.id,
      chatId: null,
      models: {
        "claude-haiku": {
          inputTokens: 300,
          outputTokens: 40,
          cacheReadTokens: 0,
          cacheCreationTokens: 0,
          costUsd: 0.002,
        },
      },
    });

    const { rows } = await client.usage.summary({ since: 0 });
    expect(
      rows.map(
        ({ kind, model, cache, calls, inputTokens, cacheReadTokens }) => ({
          kind,
          model,
          cache,
          calls,
          inputTokens,
          cacheReadTokens,
        }),
      ),
    ).toEqual([
      // resume したターンは、元のセッションの累計との差（1 ターン分）だけを数える
      {
        kind: "chat",
        model: "claude-e2e",
        cache: "read",
        calls: 2,
        inputTokens: 20,
        cacheReadTokens: 200,
      },
      {
        kind: "chat",
        model: "claude-e2e",
        cache: "none",
        calls: 1,
        inputTokens: 10,
        cacheReadTokens: 0,
      },
      {
        kind: "recommendation",
        model: "claude-haiku",
        cache: null,
        calls: 1,
        inputTokens: 300,
        cacheReadTokens: 0,
      },
    ]);
    expect(rows[0]?.costUsd).toBe(0.002);

    const breakdown = await client.usage.breakdown({
      since: 0,
      kind: "chat",
      model: "claude-e2e",
      agent: "claude-code",
      cache: "read",
    });
    expect(
      breakdown.rows.map(({ taskName, chatTitle, calls }) => ({
        taskName,
        chatTitle,
        calls,
      })),
    ).toEqual([{ taskName: "使用量を調べる", chatTitle: "1 回目", calls: 2 }]);

    // 期間の外の記録は数えない
    expect(
      (await client.usage.summary({ since: Date.now() + 60_000 })).rows,
    ).toEqual([]);
  });

  test("削除したタスク・会話の内訳は、名前を null にして残す", async () => {
    const { client, send } = setup();
    const task = await client.tasks.create({ name: "消すタスク" });
    const chat = await client.chats.create({ taskId: task.id });
    await send(chat.id, "質問");
    await client.chats.delete({ id: chat.id });
    await client.tasks.delete({ id: task.id });
    const [row] = (await client.usage.summary({ since: 0 })).rows;
    if (row === undefined) throw new Error("記録がありません");
    const { kind, model, agent, cache } = row;
    const breakdown = await client.usage.breakdown({
      since: 0,
      kind,
      model,
      agent,
      cache,
    });
    expect(
      breakdown.rows.map(({ taskName, chatTitle, calls }) => ({
        taskName,
        chatTitle,
        calls,
      })),
    ).toEqual([{ taskName: null, chatTitle: null, calls: 1 }]);
  });
});
