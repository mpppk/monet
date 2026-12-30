import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  createThreadSubmit,
  pollThreadRequests,
  requestThread,
} from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

test("monet mcp の依頼で Codex の回答を開始し、生成中の質問を一度だけ送る", async () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, context, chats, tasks, queue, chatService, environments } = ctx;
  const submit = createThreadSubmit({
    chats,
    tasks,
    queue,
    chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: "/tmp",
    dispatch: (id) => context.queueDispatcher.dispatch(id),
  });
  const task = tasks.createTask({ name: "調査", directories: ["/tmp"] });
  if (Result.isFailure(task)) throw task.error;
  const pending = requestThread(db, {
    agent: "codex",
    prompt: "質問",
    task_id: task.value.id,
  });
  pollThreadRequests(db, submit, () => []);
  pollThreadRequests(db, submit, () => []);
  const result = await pending;
  if ("error" in result) throw Error(result.error);
  const id = result.thread_id;
  const row = chats.getChatRow(id);
  if (Result.isFailure(row)) throw row.error;
  expect(row.value).toMatchObject({
    agent: "codex",
    taskId: task.value.id,
    model: "gpt-test",
  });
  const sent = submit({ thread_id: id, prompt: "続き" });
  expect(sent).toMatchObject({ thread_id: id });
  for (let i = 0; i < 150; i++) {
    const chat = chats.getChat(id);
    if (
      Result.isSuccess(chat) &&
      chat.value.messages.length === 4 &&
      !ctx.registry.get(id)
    )
      break;
    await Bun.sleep(20);
  }
  const chat = chats.getChat(id);
  if (Result.isFailure(chat)) throw chat.error;
  expect(chat.value.messages.map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "user",
    "assistant",
  ]);
});
test("停止中に期限切れになった質問は起動後も実行しない", async () => {
  const { db } = createTestContext();
  expect(await requestThread(db, { prompt: "調査" }, 0)).toMatchObject({
    error: expect.stringContaining("起動"),
  });
  const late = () => {
    throw Error("期限切れ");
  };
  pollThreadRequests(db, late, late);
});
