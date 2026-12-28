import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  chats,
  messages,
  taskChecklistItems,
  tasks as taskTable,
} from "../../src/db/schema.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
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
    preferences: context.preferences,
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

test("担当への直接の指示と再起動で最新の結果を読み、進捗メモを重複させない", async () => {
  const { db, tools, target, id, task, tasks } = setup();
  const service = createCosDelegations(db, tasks, () => ({
    thread_id: target.groupId,
    chat_id: target.id,
    queued: false,
  }));
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const job = service.list(id)[0];
  if (!job) throw Error();
  service.act(id, job.id, false);
  const state = (status: typeof target.status) =>
    db.update(chats).set({ status }).where(eq(chats.id, target.id)).run();
  const report = () => service.list(id)[0]?.report;
  state("running");
  expect(report()?.state).toBe("生成中");
  state("awaiting_approval");
  expect(report()?.state).toBe("承認待ち");
  expect(
    service.list(id, () => [{ toolName: "AskUserQuestion" }])[0]?.report?.state,
  ).toBe("入力待ち");
  state("error");
  expect(report()?.state).toBe("エラー");
  state("idle");
  const add = (
    seq: number,
    role: "assistant" | "user",
    text: string,
    aborted = false,
  ) =>
    db
      .insert(messages)
      .values({
        chatId: target.id,
        id: String(seq),
        seq,
        role,
        parts: [{ type: "text", text }],
        metadata: { aborted },
      })
      .run();
  add(0, "user", "調査");
  add(1, "assistant", "処理中", true);
  expect(report()?.state).toBe("中断");
  add(2, "user", "追加指示");
  add(4, "assistant", "詳細\n\n結論はAです。次はBです。補足です。");
  add(3, "assistant", "前の回答");
  expect(report()).toMatchObject({
    state: "回答終了",
    summary: "結論はAです。次はBです。",
  });
  const resumed = createCosDelegations(db, tasks, () => ({ error: "unused" }));
  expect(resumed.list(id)[0]?.report).toEqual(report());
  expect(resumed.saveProgress(id, job.id, "3")).toBe(false);
  for (let i = 0; i < 2; i++)
    expect(resumed.saveProgress(id, job.id, "4")).toBe(true);
  const updated = db
    .select()
    .from(taskTable)
    .where(eq(taskTable.id, task.id))
    .get();
  expect(updated?.progressNote).toBe("【認証調査】結論はAです。次はBです。");
  expect(updated?.status).toBe(task.status);
});

test("アーカイブ・削除した担当は委任先の一覧から外れる（#1142）", async () => {
  const { db, tools, id, task, target, service } = setup();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const job = service.list(id)[0];
  if (!job) throw Error();
  expect(service.act(id, job.id, false).error).toBeNull();
  const condition = eq(chats.id, target.id);
  db.update(chats).set({ archivedAt: new Date() }).where(condition).run();
  expect(service.list(id)).toEqual([]);
  db.update(chats).set({ archivedAt: null }).where(condition).run();
  expect(service.list(id)[0]?.chatId).toBe(target.id);
  db.delete(chats).where(condition).run();
  expect(service.list(id)).toEqual([]);
});

test("送信済みの依頼は見送りにできず、タスクの状態を返して追跡を続ける（#1224）", async () => {
  const { db, tools, id, task, target, service } = setup();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  await tools.propose({ ...proposal, title: "未送信", new_task: "新規" });
  const find = (title: string) =>
    service.list(id).find((row) => row.proposal.title === title);
  const sent = find("認証調査");
  const unsent = find("未送信");
  if (!sent || !unsent) throw Error();
  expect(unsent.taskStatus).toBeNull();
  expect(service.act(id, sent.id, false).error).toBeNull();
  // 送信前の一覧を表示したままの画面から、✕を押した場合
  expect(service.act(id, sent.id, true).error).toContain("送信済み");
  expect(service.act(id, unsent.id, true).error).toBeNull();
  expect(find("未送信")).toBeUndefined();
  for (const status of ["done", "in_progress"] as const) {
    db.update(taskTable).set({ status }).where(eq(taskTable.id, task.id)).run();
    // 完了した依頼も一覧と cos_tasks には残す。欄から外すのは画面側で行う
    expect(find("認証調査")).toMatchObject({
      chatId: target.id,
      taskStatus: status,
    });
    const detail = await tools.inspect({ task_id: task.id });
    expect(
      JSON.parse(detail.content[0]?.text ?? "{}").delegations,
    ).toMatchObject([{ title: "認証調査", state: "送信済み" }]);
  }
});

async function automatic() {
  const ctx = setup();
  const { db, tools, task, target, id, preferences, service } = ctx;
  const limits = createRateLimitRepository(db);
  const restart = () => createCosAuto(db, service, preferences, limits, "/tmp");
  const auto = restart();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const requestId = service.list(id)[0]?.id;
  if (!requestId) throw Error();
  const add = (after: string | null = null) =>
    auto.configure(id, { kind: "add", requestId, after });
  const quota = (
    status: "allowed" | "rejected" = "allowed",
    observedAt = Date.now(),
  ) =>
    unwrap(
      limits.save({
        status,
        observedAt,
        resetsAt: null,
        windows: [],
        rateLimitType: null,
      }),
    );
  return {
    ...ctx,
    auto,
    restart,
    add,
    quota,
    reason: () => auto.status(id)?.waiting[0]?.reason,
  };
}

test("自動委任は明示した提案だけ。停止・枠不足・古い観測では送らず、待機解除と再起動で重複しない", async () => {
  const { auto, add, quota, reason, restart, queue, target, id, other } =
    await automatic();
  const count = () => unwrap(queue.list(target.id)).length;
  auto.poll();
  expect(count()).toBe(0);
  expect(add(other.id)).toBe(false);
  expect(add()).toBe(true);
  expect(reason()).toContain("不明");
  quota("rejected");
  expect(reason()).toContain("不足");
  auto.poll();
  quota("allowed", Date.now() - 3600000);
  expect(reason()).toContain("不明");
  auto.configure(id, { kind: "stop" });
  quota();
  restart().poll();
  expect(count()).toBe(0);
  add();
  restart().poll();
  auto.poll();
  expect(count()).toBe(1);
});
test("循環・保留・失敗・未完了の項目を区別し、前提を勝手に完了させない", async () => {
  const {
    auto,
    add,
    quota,
    reason,
    tasks,
    task,
    db,
    target,
    queue,
    tools,
    id,
    service,
  } = await automatic();
  if (!task.environmentId) throw Error();
  const dep = unwrap(
    tasks.createTask({ name: "設計", environmentId: task.environmentId }),
  );
  quota();
  add(dep.id);
  await tools.propose({ ...proposal, title: "設計作業", task_id: dep.id });
  const requestId = service.list(id).find((j) => j.taskId === dep.id)?.id;
  if (!requestId) throw Error();
  auto.configure(id, { kind: "add", requestId, after: task.id });
  expect(reason()).toContain("循環");
  auto.configure(id, { kind: "remove", requestId });
  expect(reason()).toContain("完了待ち");
  db.update(taskTable)
    .set({ status: "on_hold" })
    .where(eq(taskTable.id, dep.id))
    .run();
  auto.poll();
  expect(reason()).toContain("保留");
  expect(unwrap(tasks.getTask(dep.id)).status).toBe("on_hold");
  db.update(taskTable)
    .set({ status: "done" })
    .where(eq(taskTable.id, dep.id))
    .run();
  db.insert(taskChecklistItems)
    .values({ id: "step", taskId: dep.id, body: "確認", position: 0 })
    .run();
  expect(reason()).toContain("未完了");
  db.update(taskChecklistItems).set({ done: true }).run();
  db.update(chats)
    .set({ status: "error" })
    .where(eq(chats.id, target.id))
    .run();
  expect(reason()).toContain("失敗");
  auto.poll();
  db.update(chats).set({ status: "idle" }).where(eq(chats.id, target.id)).run();
  auto.poll();
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
});
test("同時実行上限を増やしても重なる作業場所は直列にする", async () => {
  const { auto, add, quota, reason, id, db, target, queue } = await automatic();
  quota();
  add();
  db.update(chats)
    .set({ status: "running" })
    .where(eq(chats.id, target.id))
    .run();
  expect(reason()).toContain("上限");
  auto.configure(id, { kind: "limit", limit: 2 });
  expect(reason()).toContain("作業場所");
  auto.poll();
  expect(unwrap(queue.list(target.id))).toHaveLength(0);
});
