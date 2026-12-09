import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createRouterClient } from "@orpc/server";
import { and, eq } from "drizzle-orm";
import { messages as messageRows } from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const userMessage = (text: string, id: string = crypto.randomUUID()) => ({
  id,
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const setup = async (options: { agent?: "codex"; model?: string } = {}) => {
  const lines = await loadFixture("text-partial");
  const fake = createFakeQuery(lines);
  const ctx = createTestContext({ query: fake.query });
  const client = createRouterClient(router, { context: ctx.context });
  const chat = await client.chats.create(options);
  const sessionId = (
    lines.find((l) => l.type === "result") as Extract<
      SDKMessage,
      { type: "result" }
    >
  ).session_id;
  const lastAssistantUuid = (
    lines.findLast((l) => l.type === "assistant") as Extract<
      SDKMessage,
      { type: "assistant" }
    >
  ).uuid;
  /** 2 往復した会話を作る。 */
  const twoTurns = async () => {
    await drain(
      await client.chat.send({
        chatId: chat.id,
        message: userMessage("1", "u1"),
      }),
    );
    await drain(
      await client.chat.send({
        chatId: chat.id,
        message: userMessage("2", "u2"),
      }),
    );
  };
  const messages = async () =>
    (await client.chats.get({ id: chat.id })).messages.map((m) => [
      m.role === "user" ? m.id : "assistant",
      m.parts.find((p) => (p as { type: string }).type === "text"),
    ]);
  return {
    ...ctx,
    client,
    chat,
    calls: fake.calls,
    sessionId,
    lastAssistantUuid,
    twoTurns,
    messages,
  };
};

describe("chat.regenerate", () => {
  test("最後の回答を消し、直前のターンから fork して作り直す", async () => {
    const {
      client,
      chat,
      calls,
      twoTurns,
      sessionId,
      lastAssistantUuid,
      messages,
    } = await setup();
    await twoTurns();
    await drain(await client.chat.regenerate({ chatId: chat.id }));
    expect(calls).toHaveLength(3);
    expect(calls[2]?.prompt).toBe("2");
    expect(calls[2]?.options).toMatchObject({
      resume: sessionId,
      resumeSessionAt: lastAssistantUuid,
      forkSession: true,
    });
    expect((await messages()).map(([id]) => id)).toEqual([
      "u1",
      "assistant",
      "u2",
      "assistant",
    ]);
  });

  test("1 往復目の再生成は新しいセッションで送り直す", async () => {
    const { client, chat, calls } = await setup();
    await drain(
      await client.chat.send({
        chatId: chat.id,
        message: userMessage("1", "u1"),
      }),
    );
    await drain(await client.chat.regenerate({ chatId: chat.id }));
    expect(calls[1]?.options?.resume).toBeUndefined();
    expect(calls[1]?.options?.forkSession).toBeUndefined();
  });

  test("ユーザー発話が無ければ BAD_REQUEST", async () => {
    const { client, chat } = await setup();
    expect(client.chat.regenerate({ chatId: chat.id })).rejects.toMatchObject({
      code: "BAD_REQUEST",
    });
  });
});

describe("chat.edit", () => {
  test("発話を書き換え、以降を消して、その直前から fork する", async () => {
    const {
      client,
      chat,
      calls,
      twoTurns,
      sessionId,
      lastAssistantUuid,
      messages,
    } = await setup();
    await twoTurns();
    await drain(
      await client.chat.edit({ chatId: chat.id, messageId: "u2", text: "二" }),
    );
    expect(calls[2]?.prompt).toBe("二");
    expect(calls[2]?.options).toMatchObject({
      resume: sessionId,
      resumeSessionAt: lastAssistantUuid,
      forkSession: true,
    });
    const after = await messages();
    expect(after.map(([id]) => id)).toEqual([
      "u1",
      "assistant",
      "u2",
      "assistant",
    ]);
    expect(after[2]?.[1]).toEqual({ type: "text", text: "二" });
  });

  test("最初の発話を編集すると、新しいセッションで最初からやり直す", async () => {
    const { client, chat, calls, twoTurns, messages } = await setup();
    await twoTurns();
    await drain(
      await client.chat.edit({ chatId: chat.id, messageId: "u1", text: "一" }),
    );
    expect(calls[2]?.options?.resume).toBeUndefined();
    expect((await messages()).map(([id]) => id)).toEqual(["u1", "assistant"]);
  });

  test("存在しない発話は NOT_FOUND", async () => {
    const { client, chat, twoTurns } = await setup();
    await twoTurns();
    expect(
      client.chat.edit({ chatId: chat.id, messageId: "nope", text: "x" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  test("生成中は CONFLICT で、メッセージは消さない", async () => {
    const { client, chat, twoTurns, registry, messages } = await setup();
    await twoTurns();
    // 生成中の状態を作る
    registry.start(chat.id, () => new ReadableStream());
    expect(
      client.chat.edit({ chatId: chat.id, messageId: "u1", text: "x" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(await messages()).toHaveLength(4);
  });
});

describe("Codex の会話の再生成・編集", () => {
  /**
   * 2 往復した Codex の会話を作る。テストでは Codex の会話も差し替えた query() で答えるので、
   * 回答に Codex の完了したターン（スレッド ID・ターン ID）を付け直す。
   */
  const codexTwoTurns = async () => {
    const ctx = await setup({ agent: "codex", model: "gpt-test" });
    await ctx.twoTurns();
    const assistants = ctx.db
      .select()
      .from(messageRows)
      .where(
        and(
          eq(messageRows.chatId, ctx.chat.id),
          eq(messageRows.role, "assistant"),
        ),
      )
      .orderBy(messageRows.seq)
      .all();
    ctx.db
      .update(messageRows)
      .set({ sdkUuid: null })
      .where(eq(messageRows.chatId, ctx.chat.id))
      .run();
    const anchor = (turnId: string) => ({ threadId: "codex-thread", turnId });
    const [first, second] = assistants;
    if (first === undefined || second === undefined) {
      throw new Error("回答が 2 件ありません");
    }
    ctx.chats.saveCodexAnchor(ctx.chat.id, first.id, anchor("turn-1"));
    ctx.chats.saveCodexAnchor(ctx.chat.id, second.id, anchor("turn-2"));
    return ctx;
  };

  test("最後の回答を消し、直前の完了したターンまでを fork して作り直す", async () => {
    const { client, chat, calls, messages } = await codexTwoTurns();
    await drain(await client.chat.regenerate({ chatId: chat.id }));
    expect(calls).toHaveLength(3);
    expect(calls[2]?.prompt).toBe("2");
    expect(calls[2]?.options).toMatchObject({
      resume: "codex-thread",
      resumeSessionAt: "turn-1",
      forkSession: true,
    });
    expect((await messages()).map(([id]) => id)).toEqual([
      "u1",
      "assistant",
      "u2",
      "assistant",
    ]);
  });

  test("途中の発話を編集すると、その直前の完了したターンまでを fork してやり直す", async () => {
    const { client, chat, calls } = await codexTwoTurns();
    await drain(
      await client.chat.edit({ chatId: chat.id, messageId: "u2", text: "二" }),
    );
    expect(calls[2]?.prompt).toBe("二");
    expect(calls[2]?.options).toMatchObject({
      resume: "codex-thread",
      resumeSessionAt: "turn-1",
      forkSession: true,
    });
  });

  test("完了したターンが分からない回答しか無ければ、途中からの再生成は BAD_REQUEST", async () => {
    const { client, chat, twoTurns, messages } = await setup({
      agent: "codex",
      model: "gpt-test",
    });
    await twoTurns();
    await expect(
      client.chat.regenerate({ chatId: chat.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await messages()).toHaveLength(4);
  });
});
