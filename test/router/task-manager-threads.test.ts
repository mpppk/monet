import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

test("状態・進捗メモを変えてもタスク管理スレッドを作らず、以前の履歴は開ける。検索には出さない（#1243）", async () => {
  const { context } = createTestContext({ query: createScriptedQuery() });
  const client = createRouterClient(router, { context });
  const a = await client.tasks.create({ name: "タスクA" });
  const saved = await client.tasks.updateProgress({
    id: a.id,
    status: "done",
    progressNote: "メモ",
    source: "command_palette",
    reason: "リリースした",
  });
  expect(saved.status).toBe("done");
  expect(saved.managerChatId).toBeNull();
  expect(await client.chats.list()).toHaveLength(0);

  const legacy = context.chats.createChat({
    cwd: "/work",
    taskId: a.id,
    managesTaskId: a.id,
    title: "タスク管理スレッド（タスクA）",
  });
  if (Result.isFailure(legacy)) throw legacy.error;
  const { id } = legacy.value;
  context.chats.saveMessage(id, {
    id: "event",
    role: "user",
    parts: [{ type: "text", text: "[monet:task-event] 以前のイベント" }],
  });
  const task = (await client.tasks.list()).find((row) => row.id === a.id);
  expect(task?.managerChatId).toBe(id);
  expect((await client.chats.get({ id })).messages).toHaveLength(1);
  // 既定の AI との同期は無くなったので、ふつうの会話と同じように AI を選べる
  await client.chats.setAgent({
    id,
    agent: "codex",
    model: "gpt-test",
    effort: null,
  });
  expect((await client.chats.get({ id })).chat.agent).toBe("codex");
  const hits = await client.search.query({ q: "タスク管理スレッド" });
  expect(hits.titles).toHaveLength(0);
});
