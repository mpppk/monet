import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { messages, tasks as taskTable } from "../../src/db/schema.ts";
import {
  cosTools,
  createCosDelegations,
} from "../../src/task/cos-delegations.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
const proposal = {
  title: "認証調査",
  prompt: "移行案を比較",
  background: "移行予定",
  sources: "議事録",
  completion: "比較表",
  exclusions: "実装",
};
function setup() {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, context, chats, tasks, queue, chatService, environments } = ctx;
  const [a, b] = ["仕事", "個人"].map((name) =>
    unwrap(environments.createEnvironment({ name, directories: ["/tmp"] })),
  );
  if (!a || !b) throw Error();
  const source = unwrap(
    chats.openCos({ id: cosChatId(a.id), environmentId: a.id, cwd: "/tmp" }),
  );
  const id = source.id;
  db.insert(messages)
    .values({
      id: crypto.randomUUID(),
      chatId: id,
      seq: 0,
      role: "user",
      parts: [],
    })
    .run();
  const task = unwrap(tasks.createTask({ name: "認証", environmentId: a.id }));
  const other = unwrap(
    tasks.createTask({ name: "非公開", environmentId: b.id }),
  );
  const target = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const submit = createThreadSubmit({
    chats,
    tasks,
    queue,
    chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: "/tmp",
    dispatch: () => {},
  });
  return {
    db,
    id,
    task,
    other,
    target,
    tools: cosTools(db, id),
    service: createCosDelegations(db, tasks, submit),
    tasks,
    queue,
  };
}

test("別環境・自身への委任を拒否し、確認後の環境変更も再検証する", async () => {
  const { db, tools, service, id, task, other } = setup();
  expect((await tools.inspect({})).content[0]?.text).not.toContain(other.name);
  expect((await tools.inspect({ task_id: other.id })).isError).toBe(true);
  for (const target of [
    { task_id: other.id },
    { task_id: task.id, chat_id: id },
    { new_task: "新規", task_id: task.id },
    {},
  ])
    expect((await tools.propose({ ...proposal, ...target })).isError).toBe(
      true,
    );
  await tools.propose({ ...proposal, task_id: task.id });
  const row = service.list(id)[0];
  if (!row) throw Error();
  db.update(taskTable)
    .set({ environmentId: other.environmentId })
    .where(eq(taskTable.id, task.id))
    .run();
  expect(service.act(id, row.id, false).error).toBeTruthy();
  expect(service.list(id)).toEqual([]);
});
test("提案の再登録・二重開始で既存担当への予約が重複しない", async () => {
  const { tools, service, id, task, target, queue } = setup();
  for (let i = 0; i < 2; i++)
    await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const rows = service.list(id);
  expect(rows).toHaveLength(1);
  const row = rows[0];
  if (!row) throw Error();
  expect(unwrap(queue.list(target.id))).toHaveLength(0);
  for (let i = 0; i < 2; i++)
    expect(service.act(id, row.id, false).error).toBeNull();
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
  expect(service.list(id)[0]).toMatchObject({
    threadId: target.groupId,
    chatId: target.id,
    queued: true,
  });
  expect(JSON.stringify(unwrap(queue.list(target.id)))).toContain("比較表");
});
test("新規タスクは確認後に作り、開始失敗後も同じタスクで再試行する", async () => {
  const { db, tools, tasks, id } = setup();
  let attempts = 0;
  const service = createCosDelegations(db, tasks, () =>
    ++attempts === 1
      ? { error: "busy" }
      : { thread_id: "thread", chat_id: "chat", queued: false },
  );
  await tools.propose({ ...proposal, new_task: "新規" });
  expect(unwrap(tasks.listTasks())).toHaveLength(2);
  const row = service.list(id)[0];
  if (!row) throw Error();
  expect(service.act(id, row.id, false).error).toBe("busy");
  expect(service.act(id, row.id, false).error).toBeNull();
  expect(unwrap(tasks.listTasks())).toHaveLength(3);
});
