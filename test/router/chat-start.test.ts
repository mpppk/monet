import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { DatabaseError } from "../../src/db/chat-repository.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const setup = async () => {
  const fake = createFakeQuery(await loadFixture("text-partial"));
  const ctx = createTestContext({ query: fake.query });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, ...fake, client };
};

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text", text }],
});

describe("chats.start（タスクに会話を作って最初の質問を送る。#371）", () => {
  test("タスクの環境のディレクトリで会話を作り、最初の質問から生成を始める", async () => {
    const { client, calls } = await setup();
    const environment = await client.environments.create({
      name: "env",
      directories: [process.cwd()],
    });
    const task = await client.tasks.create({
      name: "認可",
      environmentId: environment.id,
    });
    const chatId = crypto.randomUUID();
    const result = await client.chats.start({
      taskId: task.id,
      chatId,
      message: message("RBAC と ReBAC の違いは？"),
      model: "haiku",
      effort: "low",
    });
    expect(result).toEqual({ chatId });
    await drain(await client.chat.reconnect({ chatId }));

    expect(calls).toHaveLength(1);
    expect(calls[0]?.options?.model).toBe("haiku");
    const { chat, messages } = await client.chats.get({ id: chatId });
    expect(chat).toMatchObject({
      taskId: task.id,
      cwd: process.cwd(),
      model: "haiku",
      effort: "low",
      agent: "claude-code",
      title: "RBAC と ReBAC の違いは？",
    });
    expect(messages.map((entry) => entry.role)).toEqual(["user", "assistant"]);
    expect((await client.chats.list()).map((entry) => entry.id)).toEqual([
      chatId,
    ]);
  });

  test("会話に使う AI を選べる。使えない AI なら会話を作らない", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "t" });
    await expect(
      client.chats.start({
        taskId: task.id,
        chatId: crypto.randomUUID(),
        agent: "copilot",
        message: message("こんにちは"),
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(await client.chats.list()).toEqual([]);
  });

  test("無いタスクには作らない", async () => {
    const { client } = await setup();
    await expect(
      client.chats.start({
        taskId: "missing",
        chatId: crypto.randomUUID(),
        message: message("こんにちは"),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await client.chats.list()).toEqual([]);
  });

  test("送信を始められなければ、作った会話を消して空のスレッドを残さない", async () => {
    const { client, chats } = await setup();
    const task = await client.tasks.create({ name: "t" });
    chats.saveMessage = () =>
      Result.fail(new DatabaseError({ cause: new Error("disk full") }));
    await expect(
      client.chats.start({
        taskId: task.id,
        chatId: crypto.randomUUID(),
        message: message("こんにちは"),
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect(await client.chats.list()).toEqual([]);
  });

  test("同じ id の会話がすでにあれば、その会話を消さずに失敗する", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "t" });
    const existing = await client.chats.create({ taskId: task.id });
    await expect(
      client.chats.start({
        taskId: task.id,
        chatId: existing.id,
        message: message("こんにちは"),
      }),
    ).rejects.toBeDefined();
    expect((await client.chats.list()).map((entry) => entry.id)).toEqual([
      existing.id,
    ]);
  });
});
