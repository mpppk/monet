import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

const setup = () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  return createRouterClient(router, { context: ctx.context });
};

type Client = ReturnType<typeof setup>;

/** 会話の質問（user メッセージの本文）を、count 件そろうまで待って返す。 */
const questionsOf = async (client: Client, chatId: string, count: number) => {
  for (let i = 0; i < 100; i++) {
    const { chat, messages } = await client.chats.get({ id: chatId });
    const questions = messages
      .filter((message) => message.role === "user")
      .map((message) => JSON.stringify(message.parts));
    if (questions.length >= count && chat.status === "idle") return questions;
    await Bun.sleep(20);
  }
  throw new Error("質問がそろいませんでした");
};

test("状態はすぐ保存し、そのタスクのタスク管理スレッドに理由を添えたイベントを送る（#391）", async () => {
  const client = setup();
  const a = await client.tasks.create({ name: "タスクA" });
  const b = await client.tasks.create({ name: "タスクB" });
  expect(a.managerChatId).toBeNull();
  await client.taskEvents.update({ enabled: true });

  // AI の応答を待たずに、保存した状態を返す
  const saved = await client.tasks.updateProgress({
    id: a.id,
    status: "done",
    source: "command_palette",
    reason: "リリースした",
  });
  expect(saved.status).toBe("done");
  expect(saved.managerChatId).not.toBeNull();
  await client.tasks.updateProgress({ id: b.id, progressNote: "メモ" });

  const tasks = await client.tasks.list();
  const managerOf = (id: string) =>
    tasks.find((task) => task.id === id)?.managerChatId ?? "";
  expect(managerOf(a.id)).toBe(saved.managerChatId ?? "");
  expect(managerOf(b.id)).not.toBe(managerOf(a.id));

  // タスク管理スレッドは一覧の会話に含め（開けるように）、管理するタスクで見分けられる
  const chats = await client.chats.list();
  expect(chats.find((chat) => chat.id === managerOf(a.id))?.managesTaskId).toBe(
    a.id,
  );

  // イベントはそれぞれのタスクのスレッドに届く
  const [questionA] = await questionsOf(client, managerOf(a.id), 1);
  expect(questionA).toContain("command_palette");
  expect(questionA).toContain("リリースした");
  const questionsB = await questionsOf(client, managerOf(b.id), 1);
  expect(questionsB).toHaveLength(1);
  expect(questionsB[0]).toContain("タスクB");

  // 検索には出さない
  const hits = await client.search.query({ q: "タスク管理スレッド" });
  expect(hits.titles).toHaveLength(0);
});
