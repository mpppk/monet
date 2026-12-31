import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { asc, eq } from "drizzle-orm";
import { pendingContext } from "../../src/chat/branch-summary.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import type { RunnerRegistry } from "../../src/chat/runner-registry.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  appState,
  chats,
  cosDelegations,
  messages,
  queuedMessages,
  taskChecklistItems,
  tasks as taskTable,
} from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  cosTools,
  createCosDelegations,
} from "../../src/task/cos-delegations.ts";
import { prepareWorktree } from "../../src/task/git-worktree.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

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
function setup(dir = "/tmp") {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, context, chats, tasks, queue, chatService, environments } = ctx;
  const { registry } = ctx;
  const [a, b] = ["仕事", "個人"].map((name) =>
    unwrap(environments.createEnvironment({ name, directories: [dir] })),
  );
  if (!a || !b) throw Error();
  const source = unwrap(
    chats.openCos({ id: cosChatId(a.id), environmentId: a.id, cwd: dir }),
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
  const target = unwrap(chats.createChat({ taskId: task.id, cwd: dir }));
  const submit = createThreadSubmit({
    chats,
    tasks,
    queue,
    chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: dir,
    dispatch: () => {},
  });
  return {
    context,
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
    registry,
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
  // 予約が残ったまま一時停止し、担当が動いていないときだけ、利用者の再開が要ると示す
  const pausedWith = (status: typeof target.status, queued: boolean) => {
    db.delete(queuedMessages).run();
    if (queued)
      db.insert(queuedMessages)
        .values({ id: "q", chatId: target.id, position: 0, parts: [] })
        .run();
    state(status);
    return report()?.paused;
  };
  expect(pausedWith("idle", true)).toBe(false);
  db.update(chats)
    .set({ queuePaused: true })
    .where(eq(chats.id, target.id))
    .run();
  expect(pausedWith("idle", true)).toBe(true);
  expect(pausedWith("running", true)).toBe(false);
  expect(pausedWith("idle", false)).toBe(false);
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
  // 中断のあとにタスクの状態の変更などの記録が足されても、回答が終わったことにしない
  for (const [index, type] of [
    "data-thread-note",
    "data-branch-summary",
    "data-merge-receipt",
  ].entries()) {
    db.insert(messages)
      .values({
        chatId: target.id,
        id: type,
        seq: 10 + index,
        role: "assistant",
        parts: [{ type, data: {} }],
      })
      .run();
    expect(report()).toMatchObject({ state: "中断", answerId: "1" });
  }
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
  // 開始で「進行中」になり、回答が終わっても「完了」や「要確認」にはしない（#1256）
  expect(updated?.status).toBe("in_progress");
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
  const restart = () =>
    createCosAuto(db, service, preferences, limits, "/tmp", (n) =>
      ctx.registry.hasCapacity(n),
    );
  const auto = restart();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const requestId = service.list(id)[0]?.id;
  if (!requestId) throw Error();
  const add = (after: string | null = null) =>
    auto.configure(id, { kind: "add", requestId, after, worktree: false });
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
test("提案に前提タスクと理由を付けられ、指定できない前提は理由を返して登録しない（#1216）", async () => {
  const { db, tools, service, id, task, other, tasks } = setup();
  const create = (name: string) =>
    unwrap(tasks.createTask({ name, environmentId: task.environmentId ?? "" }));
  const dep = create("設計");
  const archived = create("旧設計");
  db.update(taskTable)
    .set({ archivedAt: new Date() })
    .where(eq(taskTable.id, archived.id))
    .run();
  const propose = (extra: object) =>
    tools.propose({ ...proposal, task_id: task.id, ...extra });
  for (const [extra, message] of [
    [{ after_task_id: other.id }, "この環境に見つかりません"],
    [{ after_task_id: "missing" }, "この環境に見つかりません"],
    [{ after_task_id: archived.id }, "アーカイブ済み"],
    [{ after_task_id: task.id }, "提案先と同じ"],
    [{ after_reason: "理由だけ" }, "after_task_ids と一緒に"],
  ] as const) {
    const result = await propose(extra);
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain(message);
    expect(result.content[0]?.text).not.toContain(other.name);
  }
  expect(service.list(id)).toEqual([]);

  const extra = { after_task_id: dep.id, after_reason: "設計で範囲が決まる" };
  const registered = await propose(extra);
  expect(registered.isError).toBe(false);
  expect(registered.content[0]?.text).toContain(
    "手動では未完了でも開始できます",
  );
  // 1 件だけ渡す以前の形も、一覧として保存する
  expect(service.list(id)[0]?.proposal).toMatchObject({
    after_task_ids: [dep.id],
    after_reason: extra.after_reason,
  });
  const delegations = async () =>
    JSON.parse(
      (await tools.inspect({ task_id: task.id })).content[0]?.text ?? "",
    ).delegations;
  expect(await delegations()).toEqual([
    {
      proposal_id: service.list(id)[0]?.id,
      title: "認証調査",
      chat_id: null,
      state: "確認待ち",
      after_reason: extra.after_reason,
      after_tasks: [{ task_id: dep.id, name: "設計" }],
    },
  ]);
  // 提案のあとで別の環境に移ったタスクの名前は返さない
  db.update(taskTable)
    .set({ environmentId: other.environmentId })
    .where(eq(taskTable.id, dep.id))
    .run();
  expect((await delegations())[0].after_tasks[0].name).toContain(
    "見つかりません",
  );
});

test("前提付きの提案も自動では始めず、手動の開始は前提が未完了でもできる（#1216）", async () => {
  const {
    auto,
    quota,
    restart,
    tools,
    service,
    queue,
    tasks,
    task,
    target,
    id,
  } = await automatic();
  const dep = unwrap(
    tasks.createTask({ name: "設計", environmentId: task.environmentId ?? "" }),
  );
  quota();
  await tools.propose({
    ...proposal,
    title: "前提付き",
    task_id: task.id,
    chat_id: target.id,
    after_task_id: dep.id,
  });
  auto.poll();
  restart().poll();
  expect(auto.status(id)?.waiting).toEqual([]);
  expect(unwrap(queue.list(target.id))).toHaveLength(0);
  const row = service.list(id).find((r) => r.proposal.title === "前提付き");
  if (!row) throw Error();
  expect(service.act(id, row.id, false).error).toBeNull();
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
});

test("前提が未完了の理由は、自動委任の待機と同じ判定で候補ごとに返す（#1216）", async () => {
  const { auto, add, quota, reason, tasks, task, db, id } = await automatic();
  const dep = unwrap(
    tasks.createTask({ name: "設計", environmentId: task.environmentId ?? "" }),
  );
  quota();
  const unmet = () =>
    auto.status(id)?.choices.find((c) => c.id === dep.id)?.unmet;
  const set = (values: Partial<typeof taskTable.$inferInsert>) =>
    db.update(taskTable).set(values).where(eq(taskTable.id, dep.id)).run();
  // 自動委任を 1 件も登録していなくても判定する
  expect(unmet()).toBe("設計 の完了待ち");
  add(dep.id);
  expect(reason()).toBe("設計 の完了待ち");
  set({ status: "on_hold" });
  expect(unmet()).toContain("保留");
  expect(reason()).toBe(unmet());
  set({ status: "done" });
  db.insert(taskChecklistItems)
    .values({ id: "step", taskId: dep.id, body: "確認", position: 0 })
    .run();
  expect(unmet()).toContain("未完了");
  expect(reason()).toBe(unmet());
  db.update(taskChecklistItems).set({ done: true }).run();
  expect(unmet()).toBeNull();
  expect(reason()).toBeNull();
  // 完了したあとでアーカイブしても、済んだ前提として扱う
  set({ archivedAt: new Date() });
  expect(unmet()).toBeNull();
  expect(reason()).toBeNull();
  // 終わらないままアーカイブすると候補から外れ、待ち続ける
  set({ status: "in_progress" });
  expect(unmet()).toBeUndefined();
  expect(reason()).toBe("タスクが見つかりません");
});

test("完了待ちの前提タスクは、名前ではなく ID で担当の会話と対応付ける", async () => {
  const { auto, add, quota, tasks, task, db, id, tools, service, context } =
    await automatic();
  const environmentId = task.environmentId ?? "";
  // 名前が同じタスクがあっても取り違えない
  const [dep, twin, root] = ["設計", "設計", "調査"].map((name) =>
    unwrap(tasks.createTask({ name, environmentId })),
  );
  if (!dep || !twin || !root) throw Error();
  const chat = (taskId: string) =>
    unwrap(context.chats.createChat({ taskId, cwd: "/tmp" }));
  chat(twin.id);
  quota();
  const waiting = () =>
    auto.status(id)?.waiting.find((w) => w.after.includes(dep.id));
  const opened = () =>
    waiting()?.prerequisites[0]?.task?.chats.map((c) => c.id);

  add(dep.id);
  expect(waiting()?.prerequisites[0]?.task).toEqual({
    taskId: dep.id,
    name: "設計",
    chats: [],
  });
  const first = chat(dep.id);
  expect(opened()).toEqual([first.id]);
  const second = chat(dep.id);
  expect(opened()?.toSorted()).toEqual([first.id, second.id].toSorted());
  // 選んでいる間に回答が進んでも、並びを変えない
  const order = opened();
  for (const { id: chatId } of [first, second]) {
    db.update(chats)
      .set({ updatedAt: new Date(Date.now() + 60_000) })
      .where(eq(chats.id, chatId))
      .run();
    expect(opened()).toEqual(order);
  }

  // 開けない会話は候補にしない
  const archive = (chatId: string, archivedAt: Date | null) =>
    db.update(chats).set({ archivedAt }).where(eq(chats.id, chatId)).run();
  archive(second.id, new Date());
  expect(opened()).toEqual([first.id]);
  archive(second.id, null);

  // CoS から依頼を送った会話があれば、それを担当とする
  await tools.propose({
    ...proposal,
    title: "設計の依頼",
    task_id: dep.id,
    chat_id: second.id,
  });
  const job = service.list(id).find((j) => j.taskId === dep.id);
  if (!job) throw Error();
  expect(opened()).toHaveLength(2);
  // 前提の前提を待っているときは、実際に待っているタスクの担当を返す
  const rootChat = chat(root.id);
  auto.configure(id, {
    kind: "add",
    requestId: job.id,
    after: root.id,
    worktree: false,
  });
  expect(waiting()).toMatchObject({
    reason: "調査 の完了待ち",
    prerequisites: [
      { task: { taskId: root.id, chats: [{ id: rootChat.id }] } },
    ],
  });
  auto.configure(id, { kind: "remove", requestId: job.id });
  expect(service.act(id, job.id, false).error).toBeNull();
  expect(opened()).toEqual([second.id]);

  // 完了待ちのほかの理由では返さない
  db.update(taskTable)
    .set({ status: "on_hold" })
    .where(eq(taskTable.id, dep.id))
    .run();
  expect(waiting()).toMatchObject({
    reason: "設計 は保留中",
    prerequisites: [{ text: "設計 は保留中", task: null }],
  });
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
  auto.configure(id, {
    kind: "add",
    requestId,
    after: task.id,
    worktree: false,
  });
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
  expect(reason()).toContain("エラー");
  auto.poll();
  db.update(chats).set({ status: "idle" }).where(eq(chats.id, target.id)).run();
  auto.poll();
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
});
test("同時実行上限を増やしても重なる作業場所は直列にする", async () => {
  const { auto, add, quota, reason, task, db, target, queue } =
    await automatic();
  quota();
  add();
  db.update(chats)
    .set({ status: "running" })
    .where(eq(chats.id, target.id))
    .run();
  expect(reason()).toContain("上限");
  if (!task.environmentId) throw Error();
  auto.saveSettings(task.environmentId, {
    limit: 2,
    worktree: false,
    events: true,
  });
  expect(reason()).toContain("作業場所");
  auto.poll();
  expect(unwrap(queue.list(target.id))).toHaveLength(0);
});

type TestDb = ReturnType<typeof setup>["db"];
const history = (db: TestDb, id: string) =>
  db
    .select()
    .from(messages)
    .where(eq(messages.chatId, id))
    .orderBy(asc(messages.seq))
    .all();
const entriesOf = (db: TestDb, id: string) =>
  history(db, id).flatMap((m) => threadNoteOf(m.parts)?.entries ?? []);
const addMessage = (
  db: TestDb,
  chatId: string,
  role: "user" | "assistant",
  text: string,
) =>
  db
    .insert(messages)
    .values({
      id: crypto.randomUUID(),
      chatId,
      seq: history(db, chatId).length,
      role,
      parts: [{ type: "text", text }],
    })
    .run();
const cosRow = (db: TestDb, id: string) =>
  db.select().from(chats).where(eq(chats.id, id)).get();

test("手動の開始をCoSの会話に一度だけ記録し、未読・生成にせず次の送信で一度だけ渡す（#1214）", async () => {
  const { db, tools, service, id, task, target } = setup();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const row = service.list(id)[0];
  if (!row) throw Error();
  for (let i = 0; i < 2; i++) service.act(id, row.id, false);
  expect(entriesOf(db, id)).toEqual([
    {
      key: `${row.id}:started`,
      text: "開始（手動・予約）: 認証調査 / タスク「認証」",
      action: { kind: "started", title: "認証調査", taskName: "認証" },
      taskId: task.id,
      chatId: target.id,
    },
  ]);
  expect(cosRow(db, id)).toMatchObject({ status: "idle", unreadToken: null });
  const context = pendingContext(history(db, id));
  expect(context).toHaveLength(1);
  // 画面用の値（#1274）は渡さず、これまでと同じ文面にする
  expect(context[0]?.split("\n").slice(1, 4)).toEqual([
    "<thread-note>",
    "推奨アクションの記録",
    `- 開始（手動・予約）: 認証調査 / タスク「認証」 (task_id: ${task.id}, chat_id: ${target.id})`,
  ]);
  expect(context[0]).toContain("利用者の画面操作");
  addMessage(db, id, "user", "次は？");
  expect(pendingContext(history(db, id))).toEqual([]);
  // 開始済みの依頼の見送りは断り、見送りとは記録しない
  service.act(id, row.id, true);
  expect(entriesOf(db, id)).toHaveLength(1);
});

test("続けて起きた開始・見送りは1件の記録にまとめ、AIに渡したあとは新しい記録にする（#1214）", async () => {
  const { db, tools, service, id, task, target } = setup();
  for (const title of ["A", "B", "C", "D"])
    await tools.propose({
      ...proposal,
      title,
      task_id: task.id,
      chat_id: target.id,
    });
  const act = (title: string, dismiss = false) => {
    const row = service.list(id).find((r) => r.proposal.title === title);
    if (!row) throw Error(title);
    // 見送りの二重実行は対象なしになる
    for (let i = 0; i < 2; i++) service.act(id, row.id, dismiss);
  };
  act("A");
  act("B");
  act("C", true);
  expect(history(db, id)).toHaveLength(2);
  expect(entriesOf(db, id).map((e) => e.text.split(" / ")[0])).toEqual([
    "開始（手動・予約）: A",
    "開始（手動・予約）: B",
    "見送り: C",
  ]);
  addMessage(db, id, "user", "続き");
  act("D");
  expect(history(db, id)).toHaveLength(4);
  const context = pendingContext(history(db, id));
  expect(context).toHaveLength(1);
  expect(context[0]).toContain(": D");
  expect(context[0]).not.toContain(": A");
});

test("開始失敗は理由付きで記録し、同じ失敗を重ねず、再試行の開始も残す（#1214）", async () => {
  const { db, tools, tasks, id, target } = setup();
  let attempts = 0;
  const service = createCosDelegations(db, tasks, () =>
    ++attempts <= 2
      ? { error: "busy\n詳細" }
      : { thread_id: target.groupId, chat_id: target.id, queued: false },
  );
  await tools.propose({ ...proposal, new_task: "新規" });
  const row = service.list(id)[0];
  if (!row) throw Error();
  for (let i = 0; i < 2; i++) service.act(id, row.id, false);
  expect(entriesOf(db, id).map((e) => e.text)).toEqual([
    "開始失敗（手動）: 認証調査 / タスク「新規」 / 理由: busy 詳細",
  ]);
  expect(entriesOf(db, id)[0]?.action).toEqual({
    kind: "failed",
    title: "認証調査",
    taskName: "新規",
    reason: "busy 詳細",
  });
  service.act(id, row.id, false);
  expect(entriesOf(db, id).map((e) => e.key)).toEqual([
    `${row.id}:failed`,
    `${row.id}:started`,
  ]);
});

test("自動委任は生成中でも一度だけ記録して未読にし、回答のあとの送信で渡す（#1214）", async () => {
  const { auto, add, quota, restart, db, id } = await automatic();
  quota();
  add();
  addMessage(db, id, "user", "生成中の質問");
  auto.poll();
  restart().poll();
  addMessage(db, id, "assistant", "あとから保存された回答");
  expect(entriesOf(db, id).map((e) => e.text)).toEqual([
    "開始（自動委任・予約）: 認証調査 / タスク「認証」",
  ]);
  expect(history(db, id).map((m) => m.seq)).toEqual([0, 1, 2, 3]);
  expect(cosRow(db, id)?.unreadToken).toBeTruthy();
  expect(pendingContext(history(db, id))).toHaveLength(1);
});

test("記録に失敗しても送信は成功のままで、二重送信しない（#1214）", async () => {
  const { db, tools, service, id, task, target, queue } = setup();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const row = service.list(id)[0];
  if (!row) throw Error();
  db.run(
    "CREATE TRIGGER reject_note BEFORE INSERT ON messages WHEN NEW.role = 'assistant' BEGIN SELECT RAISE(ABORT, 'rejected'); END",
  );
  for (let i = 0; i < 2; i++)
    expect(service.act(id, row.id, false).error).toBeNull();
  expect(entriesOf(db, id)).toEqual([]);
  expect(service.list(id)[0]?.chatId).toBe(target.id);
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
});

test("worktree を準備できない開始失敗も記録する（#1214）", async () => {
  const { db, tools, service, id, task } = setup();
  await tools.propose({ ...proposal, task_id: task.id });
  const row = service.list(id)[0];
  if (!row) throw Error();
  const error = await service.prepare(id, row.id);
  expect(error).toBeTruthy();
  expect(entriesOf(db, id)[0]?.text).toContain("開始失敗（手動）: 認証調査");
});

test("生成中の開始を1枚に記録し、登録した自動委任は回答のあとに始め、次の送信で一度だけ渡す（#1226）", async () => {
  const { auto, quota, db, tools, service, id, task, target, queue, reason } =
    await automatic();
  quota();
  for (const title of ["B", "C"])
    await tools.propose({
      ...proposal,
      title,
      task_id: task.id,
      chat_id: target.id,
    });
  db.update(chats).set({ status: "running" }).where(eq(chats.id, id)).run();
  const rowOf = (title: string) => {
    const row = service.list(id).find((r) => r.proposal.title === title);
    if (!row) throw Error(title);
    return row;
  };
  const selected = rowOf(proposal.title);
  expect(
    auto.configure(id, {
      kind: "add",
      requestId: selected.id,
      after: null,
      worktree: false,
    }),
  ).toBe(true);
  auto.poll();
  // CoS と作業場所が重なる自動委任は、これまでどおり生成が終わるまで待つ
  expect(rowOf(proposal.title).chatId).toBeNull();
  expect(reason()).toContain("作業場所");
  // まとめて開始は、押した時点の提案を順に始める
  const shown = [rowOf("B"), rowOf("C")];
  await tools.propose({
    ...proposal,
    title: "D",
    task_id: task.id,
    chat_id: target.id,
  });
  for (const row of [...shown, ...shown]) service.act(id, row.id, false);
  expect(rowOf("D").chatId).toBeNull();
  // 開始の操作は、CoS の生成中の状態を変えない
  expect(cosRow(db, id)?.status).toBe("running");
  addMessage(db, id, "assistant", "途中まで");
  db.update(chats).set({ status: "error" }).where(eq(chats.id, id)).run();
  expect(entriesOf(db, id).map((e) => e.text.split(" / ")[0])).toEqual([
    "開始（手動・予約）: B",
    "開始（手動・予約）: C",
  ]);
  expect(history(db, id).map((m) => m.role)).toEqual([
    "user",
    "assistant",
    "assistant",
  ]);
  expect(unwrap(queue.list(target.id))).toHaveLength(2);
  // 回答のあとに始めた分は、回答より後ろの新しい記録になる
  service.act(id, rowOf("D").id, false);
  expect(history(db, id)).toHaveLength(4);
  // 担当への予約が片付くと、登録しておいた自動委任が始まる
  db.delete(queuedMessages).run();
  auto.poll();
  auto.poll();
  expect(entriesOf(db, id).map((e) => e.text.split(" / ")[0])).toEqual([
    "開始（手動・予約）: B",
    "開始（手動・予約）: C",
    "開始（手動・予約）: D",
    "開始（自動委任・予約）: 認証調査",
  ]);
  expect(pendingContext(history(db, id))).toHaveLength(2);
  addMessage(db, id, "user", "次は？");
  expect(pendingContext(history(db, id))).toEqual([]);
});

test("生成中にworktree付きで開始した提案を、同じ回答で再登録しても増やさない（#1226）", async () => {
  const { db, tools, service, id, task } = setup();
  const input = { ...proposal, task_id: task.id };
  await tools.propose(input);
  const row = service.list(id)[0];
  if (!row) throw Error();
  const workspace = {
    path: "/tmp/w",
    branch: "monet/w",
    root: "/tmp",
    commit: "0".repeat(40),
  } as unknown as NonNullable<typeof row.proposal.workspace>;
  db.update(cosDelegations)
    .set({ proposal: { ...row.proposal, workspace } })
    .where(eq(cosDelegations.id, row.id))
    .run();
  expect((await tools.propose(input)).isError).toBe(false);
  expect(service.list(id)).toHaveLength(1);
  await tools.propose({ ...input, title: "別の調査" });
  expect(service.list(id)).toHaveLength(2);
  // 次の質問では、同じ内容でも新しい提案として登録できる
  addMessage(db, id, "user", "もう一度提案して");
  await tools.propose(input);
  expect(service.list(id)).toHaveLength(3);
});

/** 一時ディレクトリの環境で、新しい担当への提案を自動委任する。 */
async function inRepository(
  run: (
    ctx: Awaited<ReturnType<typeof worktreeContext>>,
  ) => Promise<void> | void,
  git = true,
) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "monet-auto-")));
  try {
    await run(await worktreeContext(tmp, git));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
async function worktreeContext(tmp: string, initialize: boolean) {
  const root = join(tmp, "project");
  mkdirSync(root);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
  const commit = () => {
    git(root, "commit", "--allow-empty", "-m", "commit");
    return git(root, "rev-parse", "HEAD");
  };
  if (initialize) {
    git(root, "init", "-b", "main");
    commit();
  }
  const ctx = setup(root);
  const { db, id, service, tools, task, preferences } = ctx;
  const env = task.environmentId;
  if (!env) throw Error();
  const limits = createRateLimitRepository(db);
  const restart = () =>
    createCosAuto(db, service, preferences, limits, root, (n) =>
      ctx.registry.hasCapacity(n),
    );
  const auto = restart();
  unwrap(
    limits.save({
      status: "allowed",
      observedAt: Date.now(),
      resetsAt: null,
      windows: [],
      rateLimitType: null,
    }),
  );
  const row = (title: string) => {
    const found = service.list(id).find((r) => r.proposal.title === title);
    if (!found) throw Error(title);
    return found;
  };
  const propose = async (title: string, chat_id?: string) => {
    await tools.propose({
      ...proposal,
      title,
      task_id: task.id,
      ...(chat_id ? { chat_id } : {}),
    });
    return row(title).id;
  };
  const add = (requestId: string, worktree: boolean) =>
    auto.configure(id, { kind: "add", requestId, after: null, worktree });
  const cwdOf = (title: string) =>
    db
      .select()
      .from(chats)
      .where(eq(chats.id, row(title).chatId ?? ""))
      .get()?.cwd;
  const worktrees = () =>
    readdirSync(tmp).filter((name) => name.startsWith(".monet-worktree-"));
  const waiting = (requestId: string) =>
    auto.status(id)?.waiting.find((w) => w.id === requestId);
  const setStatus = (chatId: string, status: "running" | "idle") =>
    db.update(chats).set({ status }).where(eq(chats.id, chatId)).run();
  return {
    ...ctx,
    tmp,
    root,
    git,
    commit,
    env,
    auto,
    restart,
    row,
    propose,
    add,
    cwdOf,
    worktrees,
    waiting,
    setStatus,
  };
}

test("以前の保存値の同時実行数と待機中の依頼を引き継ぎ、設定の変更で待機中の選択を変えない（#1228）", async () => {
  await inRepository(async ({ db, auto, env, propose, restart, waiting }) => {
    expect(auto.settings(env)).toEqual({
      limit: 1,
      worktree: false,
      start: "confirm",
      events: true,
      daily: true,
    });
    const id = await propose("A");
    db.insert(appState)
      .values({
        key: `cos-auto:${env}`,
        value: { limit: 3, entries: [{ id, after: null }] },
        updatedAt: new Date(),
      })
      .run();
    expect(auto.settings(env)).toEqual({
      limit: 3,
      worktree: false,
      start: "confirm",
      events: true,
      daily: true,
    });
    auto.saveSettings(env, { limit: 2, worktree: true, events: true });
    expect(restart().settings(env)).toEqual({
      limit: 2,
      worktree: true,
      start: "confirm",
      events: true,
      daily: true,
    });
    expect(waiting(id)).toMatchObject({ worktree: false });
  });
});

test("待つ間に進んだ基点から worktree を作り、再起動後も登録時の選択で一度だけ始める（#1228）", async () => {
  await inRepository(
    async ({
      auto,
      propose,
      add,
      restart,
      commit,
      row,
      cwdOf,
      worktrees,
      env,
    }) => {
      const id = await propose("A");
      expect(add(id, true)).toBe(true);
      auto.saveSettings(env, { limit: 1, worktree: false, events: true });
      const latest = commit();
      const next = restart();
      await Promise.all([next.poll(), next.poll()]);
      await next.poll();
      expect(row("A").proposal.workspace).toMatchObject({
        ref: "refs/heads/main",
        commit: latest,
      });
      expect(cwdOf("A")).toBe(row("A").proposal.workspace?.path);
      expect(worktrees()).toHaveLength(1);
    },
  );
});

test("環境のディレクトリで会話が動いていても、worktree を使う提案は上限まで並行して始める（#1228）", async () => {
  await inRepository(
    async ({ auto, propose, add, row, env, waiting, worktrees, ...ctx }) => {
      ctx.setStatus(ctx.target.id, "running");
      auto.saveSettings(env, { limit: 3, worktree: true, events: true });
      const plain = await propose("元の場所");
      const ids = [];
      for (const title of ["A", "B", "C"]) ids.push(await propose(title));
      add(plain, false);
      for (const id of ids) add(id, true);
      expect(waiting(plain)?.reason).toContain("作業場所");
      const running = auto.poll();
      expect(ids.map((id) => waiting(id)?.creating)).toEqual([
        true,
        true,
        false,
      ]);
      await running;
      for (const title of ["A", "B"]) {
        const chatId = row(title).chatId;
        if (!chatId) throw Error(title);
        ctx.setStatus(chatId, "running");
      }
      await auto.poll();
      expect(row("C").chatId).toBeNull();
      expect(waiting(ids[2] ?? "")?.reason).toContain("上限");
      expect(row("元の場所").chatId).toBeNull();
      expect(worktrees()).toHaveLength(2);
    },
  );
});

/** 台本の生成が終わるのを待つ。あとから終わると、テストで決めた会話の状態が上書きされる。 */
const finished = (registry: RunnerRegistry) =>
  waitFor(() => registry.runningChatIds().length === 0, 10_000);

test("worktree を使う自動委任でも、独立した 2 件は別のスレッドで始まり、続きは元の会話と作業場所に届く", async () => {
  await inRepository(
    async ({ auto, propose, add, row, cwdOf, env, worktrees, ...ctx }) => {
      auto.saveSettings(env, { limit: 3, worktree: true, events: true });
      for (const title of ["調査", "実装"]) add(await propose(title), true);
      await auto.poll();
      await finished(ctx.registry);
      const first = row("調査").chatId;
      if (!first) throw Error();
      expect(new Set([ctx.target.id, first, row("実装").chatId]).size).toBe(3);
      expect(cwdOf("調査")).not.toBe(cwdOf("実装"));
      expect(row("調査").taskId).toBe(row("実装").taskId);
      add(await propose("調査の続き", first), true);
      await auto.poll();
      expect(row("調査の続き").chatId).toBe(first);
      expect(worktrees()).toHaveLength(2);
      expect(unwrap(ctx.queue.list(ctx.target.id))).toEqual([]);
      await finished(ctx.registry);
    },
  );
});

test("同時実行数を 5 件・8 件にすると、その数まで始めて次は待ち、空いたら 1 件だけ始める", async () => {
  await inRepository(
    async ({ auto, restart, propose, add, row, env, waiting, ...ctx }) => {
      const titles = Array.from({ length: 10 }, (_, i) => `提案${i + 1}`);
      for (const title of titles) add(await propose(title), true);
      const started = () => titles.filter((title) => row(title).chatId);
      let next = auto;
      for (const limit of [5, 8]) {
        next.saveSettings(env, { limit, worktree: true, events: true });
        // 再起動しても、保存した値と待機中の登録を使う
        next = restart();
        expect(next.settings(env).limit).toBe(limit);
        await next.poll();
        await finished(ctx.registry);
        for (const title of started())
          ctx.setStatus(row(title).chatId ?? "", "running");
        await next.poll();
        expect(started()).toHaveLength(limit);
      }
      const rest = titles.filter((title) => !row(title).chatId);
      expect(rest).toHaveLength(2);
      for (const title of rest)
        expect(waiting(row(title).id)?.reason).toBe(
          "同時実行の上限に達しています",
        );

      const [first = ""] = started();
      ctx.setStatus(row(first).chatId ?? "", "idle");
      await next.poll();
      expect(started()).toHaveLength(9);
    },
  );
}, 30_000);

/** 別の会話の生成で、全体の空きを left 件まで減らす。返す関数で 1 件ずつ空ける。 */
function occupy(registry: RunnerRegistry, left = 0) {
  const ends: (() => Promise<void>)[] = [];
  while (registry.hasCapacity(left)) {
    let end = () => {};
    const runner = unwrap(
      registry.start(crypto.randomUUID(), () => {
        return new ReadableStream({
          start: (controller) => {
            end = () => controller.close();
          },
        });
      }),
    );
    ends.push(async () => {
      end();
      await runner.done;
    });
  }
  return async () => ends.pop()?.();
}

test("全体の同時生成の上限に達している間は、失敗にせず待ち、空いたら一度だけ始める（worktree あり・なし）", async () => {
  for (const worktree of [false, true])
    await inRepository(
      async ({ auto, restart, propose, add, row, db, id, ...ctx }) => {
        const free = occupy(ctx.registry);
        const requestId = await propose("A");
        add(requestId, worktree);
        await auto.poll();
        await restart().poll();
        expect(row("A")).toMatchObject({ chatId: null, error: null });
        expect(ctx.waiting(requestId)?.reason).toBe(
          "monet 全体の同時生成の上限に達しています",
        );
        expect(entriesOf(db, id)).toEqual([]);
        expect(ctx.worktrees()).toEqual([]);

        await free();
        await auto.poll();
        const { chatId } = row("A");
        expect(chatId).not.toBeNull();
        await auto.poll();
        expect(row("A")).toMatchObject({ chatId, error: null });
        expect(entriesOf(db, id)).toHaveLength(1);
      },
    );
});

test("worktree の作成中に全体の上限に達しても失敗にせず、空いたら同じ worktree で始める", async () => {
  await inRepository(
    async ({ auto, propose, add, row, registry, worktrees }) => {
      add(await propose("A"), true);
      const running = auto.poll();
      const free = occupy(registry);
      await running;
      expect(row("A")).toMatchObject({ chatId: null, error: null });
      await free();
      await auto.poll();
      expect(row("A").chatId).not.toBeNull();
      expect(worktrees()).toHaveLength(1);
    },
  );
});

test("全体の空きが 1 件なら、並行できる提案も 1 件だけ worktree を作って始める", async () => {
  await inRepository(
    async ({ auto, propose, add, row, env, registry, ...ctx }) => {
      auto.saveSettings(env, { limit: 8, worktree: true, events: true });
      occupy(registry, 1);
      for (const title of ["A", "B"]) add(await propose(title), true);
      await auto.poll();
      const rows = [row("A"), row("B")];
      expect(rows.filter((r) => r.chatId)).toHaveLength(1);
      expect(rows.map((r) => r.error)).toEqual([null, null]);
      expect(ctx.worktrees()).toHaveLength(1);
    },
  );
});

test("全体の上限で待っている間に取り消すと空いても始めず、登録したままなら空いたときに条件を確かめ直す", async () => {
  await inRepository(async ({ auto, propose, add, row, db, id, ...ctx }) => {
    const free = occupy(ctx.registry);
    const requestId = await propose("A");
    add(requestId, true);
    await auto.poll();
    auto.configure(id, { kind: "remove", requestId });
    await free();
    await auto.poll();
    expect(row("A")).toMatchObject({ chatId: null, error: null });
    expect(ctx.waiting(requestId)).toBeUndefined();

    occupy(ctx.registry);
    add(requestId, true);
    await auto.poll();
    // 待っている間に、委任先のタスクが保留になった
    const setTask = (status: "on_hold" | "not_started") =>
      db
        .update(taskTable)
        .set({ status })
        .where(eq(taskTable.id, ctx.task.id))
        .run();
    setTask("on_hold");
    await free();
    await auto.poll();
    expect(row("A")).toMatchObject({ chatId: null, error: null });
    expect(ctx.waiting(requestId)?.reason).toContain("保留中");
    expect(ctx.worktrees()).toEqual([]);
    setTask("not_started");
    await auto.poll();
    expect(row("A").chatId).not.toBeNull();
  });
});

test("空いた枠を同時に取り合っても、枠の数だけ一度ずつ始め、worktree を重複して作らない", async () => {
  await inRepository(
    async ({ auto, propose, add, row, db, id, env, registry, ...ctx }) => {
      auto.saveSettings(env, { limit: 8, worktree: true, events: true });
      const free = occupy(registry, 2);
      const titles = ["A", "B"];
      for (const title of titles) add(await propose(title), true);
      // 2 件とも作成を始めたあとで枠が 1 件減り、確認も重なって走る
      const running = [auto.poll(), auto.poll()];
      occupy(registry, 1);
      running.push(auto.poll());
      await Promise.all(running);
      const started = () => titles.filter((title) => row(title).chatId);
      expect(started()).toHaveLength(1);
      expect(titles.map((title) => row(title).error)).toEqual([null, null]);

      await free();
      await Promise.all([auto.poll(), auto.poll()]);
      await auto.poll();
      expect(started()).toHaveLength(2);
      expect(new Set(titles.map((title) => row(title).chatId)).size).toBe(2);
      expect(ctx.worktrees()).toHaveLength(2);
      // 開始の記録も、担当の会話も 1 件ずつ
      expect(entriesOf(db, id)).toHaveLength(2);
      const workers = db
        .select()
        .from(chats)
        .where(eq(chats.taskId, ctx.task.id))
        .all()
        .filter((chat) => chat.id !== ctx.target.id);
      expect(workers).toHaveLength(2);
    },
  );
});

test("全体の上限に達していても、既存の担当への依頼は予約し、手動の開始は理由を返す", async () => {
  await inRepository(
    async ({ auto, propose, add, row, id, queue, registry, ...ctx }) => {
      occupy(registry);
      add(await propose("追加", ctx.target.id), false);
      await auto.poll();
      expect(row("追加")).toMatchObject({ chatId: ctx.target.id, error: null });
      expect(unwrap(queue.list(ctx.target.id))).toHaveLength(1);
      const manual = await propose("手動");
      expect(ctx.service.act(id, manual, false).error).toBeTruthy();
      expect(row("手動").chatId).toBeNull();
    },
  );
});

test("止まった予約だけの会話は枠を使わず、空いた数だけ worktree で始めて、上限で待つ", async () => {
  await inRepository(
    async ({ auto, propose, add, row, env, queue, waiting, ...ctx }) => {
      auto.saveSettings(env, { limit: 4, worktree: true, events: true });
      const chat = (name: string) =>
        unwrap(
          ctx.context.chats.createChat({
            taskId: ctx.task.id,
            cwd: join(ctx.tmp, name),
          }),
        ).id;
      for (const name of ["a", "b"]) ctx.setStatus(chat(name), "running");
      for (const name of ["c", "d"]) {
        const chatId = chat(name);
        unwrap(queue.add({ id: name, chatId, parts: [] }));
        unwrap(queue.setPaused(chatId, true));
      }
      const titles = ["A", "B", "C"];
      for (const title of titles) add(await propose(title), true);
      await auto.poll();
      const started = titles.filter((title) => row(title).chatId);
      expect(started).toHaveLength(2);
      await finished(ctx.registry);
      for (const title of started)
        ctx.setStatus(row(title).chatId ?? "", "running");
      await auto.poll();
      const [rest = ""] = titles.filter((title) => !row(title).chatId);
      expect(waiting(row(rest).id)?.reason).toBe(
        "同時実行の上限に達しています",
      );
      expect(ctx.worktrees()).toHaveLength(2);
    },
  );
});

test("以前から選べた 1〜4 件の保存値は、待機中の登録と一緒にそのまま使う", async () => {
  await inRepository(async ({ db, auto, env, propose, waiting }) => {
    const id = await propose("A");
    for (const limit of [1, 2, 3, 4]) {
      const value = { limit, entries: [{ id, after: null }] };
      const record = { key: `cos-auto:${env}`, value, updatedAt: new Date() };
      db.insert(appState)
        .values(record)
        .onConflictDoUpdate({ target: appState.key, set: record })
        .run();
      expect(auto.settings(env).limit).toBe(limit);
      expect(waiting(id)).toBeDefined();
    }
  });
});

test("worktree を作れなければ理由を残し、元のディレクトリで始めず、自動で再試行しない（#1228）", async () => {
  await inRepository(
    async ({ auto, propose, add, row, git, root, db, id, service, cwdOf }) => {
      const requestId = await propose("A");
      add(requestId, true);
      await auto.poll();
      expect(row("A").error).toContain("Git のリポジトリ");
      expect(entriesOf(db, id)[0]?.text).toContain("開始失敗（自動委任）: A");
      git(root, "init", "-b", "main");
      git(root, "commit", "--allow-empty", "-m", "init");
      await auto.poll();
      expect(row("A").chatId).toBeNull();
      // この依頼だけ worktree を使わずに、手動で始められる
      expect(service.act(id, requestId, false).error).toBeNull();
      expect(cwdOf("A")).toBe(root);
    },
    false,
  );
});

test("作成中に停止・選び直し・上限の変更があれば送らず、残った worktree を今の基点に進めて使う（#1228）", async () => {
  await inRepository(
    async ({
      auto,
      propose,
      add,
      row,
      id,
      commit,
      worktrees,
      cwdOf,
      ...ctx
    }) => {
      const requestId = await propose("A");
      add(requestId, true);
      let running = auto.poll();
      auto.configure(id, { kind: "stop" });
      await running;
      expect(row("A")).toMatchObject({ chatId: null, error: null });
      expect(row("A").proposal.workspace).toBeUndefined();

      add(requestId, true);
      running = auto.poll();
      ctx.setStatus(ctx.target.id, "running");
      await running;
      expect(row("A").chatId).toBeNull();
      ctx.setStatus(ctx.target.id, "idle");

      const latest = commit();
      await auto.poll();
      expect(row("A").proposal.workspace?.commit).toBe(latest);
      expect(ctx.git(cwdOf("A") ?? "", "rev-parse", "HEAD")).toBe(latest);
      expect(worktrees()).toHaveLength(1);

      auto.saveSettings(ctx.env, { limit: 2, worktree: false, events: true });
      const second = await propose("B");
      add(second, true);
      running = auto.poll();
      add(second, false);
      await running;
      expect(row("B").chatId).toBeNull();
      await auto.poll();
      expect(cwdOf("B")).toBe(ctx.root);
    },
  );
});

test("使われずに残った worktree に作業の跡があれば、上書きせずに失敗を示す（#1228）", async () => {
  await inRepository(async ({ auto, propose, add, row, id, tmp }) => {
    const requestId = await propose("A");
    add(requestId, true);
    const running = auto.poll();
    auto.configure(id, { kind: "stop" });
    await running;
    const file = join(tmp, `.monet-worktree-${requestId}`, "memo");
    writeFileSync(file, "memo");
    add(requestId, true);
    await auto.poll();
    expect(row("A").error).toContain("既存の作業場所");
    expect(row("A").chatId).toBeNull();
    expect(existsSync(file)).toBe(true);
  });
});

test("既存の担当への依頼は、worktree を指定しても今の作業場所で続ける（#1228）", async () => {
  await inRepository(
    async ({ auto, propose, add, env, target, queue, waiting, worktrees }) => {
      auto.saveSettings(env, { limit: 1, worktree: true, events: true });
      const id = await propose("追加", target.id);
      add(id, true);
      expect(waiting(id)).toMatchObject({ worktree: false });
      await auto.poll();
      expect(unwrap(queue.list(target.id))).toHaveLength(1);
      expect(worktrees()).toHaveLength(0);
    },
  );
});

test("手動の開始は、画面を開いたあとに基点が進んでも、始まる時点の基点から作る（#1270）", async () => {
  await inRepository(async ({ service, propose, id, commit, row }) => {
    const requestId = await propose("A");
    const shown = await service.preview(id, requestId);
    if (!("base" in shown) || !shown.base) throw Error();
    commit();
    const latest = await service.preview(id, requestId);
    if (!("base" in latest) || !latest.base) throw Error();
    expect(latest.base.commit).not.toBe(shown.base.commit);
    expect(await service.prepare(id, requestId)).toBeNull();
    expect(row("A").proposal.workspace?.commit).toBe(latest.base.commit);
  });
});

test("開始の API は、worktree の指定でも、更新前の画面が送る基点でも worktree を使う（#1270）", async () => {
  await inRepository(
    async ({ context, service, propose, id, commit, row, cwdOf }) => {
      const client = createRouterClient(router, {
        context: { ...context, cosDelegations: service },
      });
      const requests = {
        A: { worktree: true },
        B: { base: { root: "/old", ref: "refs/heads/main", commit: "old" } },
        C: {},
      };
      for (const [title, input] of Object.entries(requests)) {
        const requestId = await propose(title);
        const head = commit();
        expect(await client.cos.act({ id, requestId, ...input })).toMatchObject(
          { error: null },
        );
        const { workspace } = row(title).proposal;
        expect(workspace?.commit).toBe(title === "C" ? undefined : head);
        if (workspace) expect(cwdOf(title)).toBe(workspace.path);
      }
    },
  );
});

test("前提付きの提案は自動委任で待ち、前提が完了したら一度だけ始めて自動委任として記録する（#1214・#1216）", async () => {
  const { auto, quota, restart, db, tools, service, id, task, target, queue } =
    await automatic();
  quota();
  db.insert(taskTable)
    .values({ ...task, id: "before", name: "前提", status: "in_progress" })
    .run();
  await tools.propose({
    ...proposal,
    title: "前提付き",
    task_id: task.id,
    chat_id: target.id,
    after_task_id: "before",
  });
  const row = service.list(id).find((r) => r.proposal.title === "前提付き");
  if (!row) throw Error();
  auto.configure(id, {
    kind: "add",
    requestId: row.id,
    after: row.after,
  });
  auto.poll();
  expect(auto.status(id)?.waiting[0]?.reason).toBe("前提 の完了待ち");
  expect(entriesOf(db, id)).toEqual([]);
  db.update(taskTable)
    .set({ status: "done" })
    .where(eq(taskTable.id, "before"))
    .run();
  auto.poll();
  restart().poll();
  service.act(id, row.id, false);
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
  expect(entriesOf(db, id).map((e) => e.text)).toEqual([
    "開始（自動委任・予約）: 前提付き / タスク「認証」",
  ]);
  expect(cosRow(db, id)?.unreadToken).toBeTruthy();
});

test("前提付きの提案でも worktree を使え、前提の完了後に始まる時点の基点から一度だけ始めて記録する（#1216・#1228）", async () => {
  await inRepository(
    async ({ db, auto, tools, task, id, row, commit, waiting, ...ctx }) => {
      db.insert(taskTable)
        .values({ ...task, id: "before", name: "前提", status: "in_progress" })
        .run();
      await tools.propose({
        ...proposal,
        title: "A",
        task_id: task.id,
        after_task_id: "before",
      });
      const requestId = row("A").id;
      auto.configure(id, {
        kind: "add",
        requestId,
        after: row("A").proposal.after_task_ids ?? null,
        worktree: true,
      });
      await auto.poll();
      expect(waiting(requestId)).toMatchObject({
        after: ["before"],
        worktree: true,
        reason: "前提 の完了待ち",
      });
      expect(ctx.worktrees()).toHaveLength(0);
      const latest = commit();
      db.update(taskTable)
        .set({ status: "done" })
        .where(eq(taskTable.id, "before"))
        .run();
      await Promise.all([auto.poll(), auto.poll()]);
      await ctx.restart().poll();
      expect(row("A").proposal.workspace?.commit).toBe(latest);
      expect(ctx.cwdOf("A")).toBe(row("A").proposal.workspace?.path);
      expect(entriesOf(db, id).map((e) => e.text)).toEqual([
        "開始（自動委任）: A / タスク「認証」",
      ]);
    },
  );
});

test("自動委任で worktree を作っている間に書き換え・取り下げがあれば送らず、選択を残して登録し直せる（#1228・#1230）", async () => {
  await inRepository(
    async ({ db, auto, tools, id, row, propose, add, service, ...ctx }) => {
      const requestId = await propose("A");
      add(requestId, true);
      let running = auto.poll();
      await tools.propose({ proposal_id: requestId, prompt: "別の内容" });
      await running;
      await auto.poll();
      expect(row("A")).toMatchObject({ chatId: null, error: null });
      expect(row("A").proposal).toMatchObject({
        selectedWorktree: true,
        selectedAfter: [],
        revision: { number: 1, autoReleased: true },
      });
      // 書き換え前の画面からは登録できない
      expect(add(requestId, true)).toContain("書き換えた");

      const register = (revision: number) =>
        auto.configure(id, {
          kind: "add",
          requestId,
          after: null,
          worktree: true,
          revision,
        });
      expect(register(1)).toBe(true);
      expect(row("A").proposal.selectedWorktree).toBeUndefined();
      running = auto.poll();
      await tools.propose({ proposal_id: requestId, withdraw_reason: "不要" });
      await running;
      await auto.poll();
      expect(entriesOf(db, id)).toEqual([]);
      expect(service.withdrawn(id)).toHaveLength(1);

      expect(service.restore(id, requestId)).toBe(true);
      await auto.poll();
      expect(row("A").chatId).toBeNull();
      expect(row("A").proposal.selectedWorktree).toBe(true);
      expect(register(1)).toBe(true);
      await auto.poll();
      expect(ctx.cwdOf("A")).toBe(row("A").proposal.workspace?.path);
      expect(ctx.worktrees()).toHaveLength(1);
      expect(entriesOf(db, id).map((e) => e.text)).toEqual([
        expect.stringContaining("取り下げを元に戻した"),
        "開始（自動委任）: A / タスク「認証」",
      ]);
    },
  );
});

test("書き換えで既存の担当への依頼に変わったら、worktree の選択は残さない（#1228・#1230）", async () => {
  await inRepository(async ({ auto, tools, row, propose, add, target }) => {
    const requestId = await propose("A");
    add(requestId, true);
    await tools.propose({ proposal_id: requestId, chat_id: target.id });
    expect(row("A").proposal.selectedWorktree).toBeUndefined();
    await tools.propose({ proposal_id: requestId, chat_id: null });
    expect(row("A").proposal.selectedWorktree).toBeUndefined();
    await auto.poll();
    expect(row("A").chatId).toBeNull();
  });
});

test("worktree 付きの手動の開始は、見ていない内容では worktree も作らず、開始と失敗を一度ずつ記録する（#1214・#1228・#1230）", async () => {
  await inRepository(
    async ({ db, tools, id, row, propose, service, git, root, ...ctx }) => {
      const requestId = await propose("A");
      await tools.propose({ proposal_id: requestId, prompt: "別の内容" });
      expect(await service.prepare(id, requestId, 0)).toContain("書き換えた");
      expect(ctx.worktrees()).toHaveLength(0);
      expect(entriesOf(db, id)).toEqual([]);

      git(root, "checkout", "-q", "--detach");
      expect(await service.prepare(id, requestId, 1)).toContain(
        "基点のブランチを確認できません",
      );
      expect(ctx.worktrees()).toHaveLength(0);
      git(root, "checkout", "-q", "main");
      expect(await service.prepare(id, requestId, 1)).toBeNull();
      for (let i = 0; i < 2; i++)
        expect(service.act(id, requestId, false, 1).error).toBeNull();
      expect(ctx.cwdOf("A")).toBe(row("A").proposal.workspace?.path);
      expect(entriesOf(db, id).map((e) => e.text)).toEqual([
        expect.stringContaining("開始失敗（手動）: A"),
        "開始（手動）: A / タスク「認証」",
      ]);
    },
  );
});

test("残った worktree を進めるとき、無視対象のファイルがあれば上書きしない（#1228）", async () => {
  await inRepository(
    async ({ auto, propose, add, row, id, tmp, root, git }) => {
      writeFileSync(join(root, ".gitignore"), ".env\n");
      git(root, "add", ".");
      git(root, "commit", "-m", "ignore");
      const requestId = await propose("A");
      add(requestId, true);
      const running = auto.poll();
      auto.configure(id, { kind: "stop" });
      await running;
      const file = join(tmp, `.monet-worktree-${requestId}`, ".env");
      writeFileSync(file, "利用者の値");
      writeFileSync(join(root, ".env"), "追跡する値");
      git(root, "add", "-f", ".env");
      git(root, "commit", "-m", "track");
      add(requestId, true);
      await auto.poll();
      expect(row("A").error).toContain("既存の作業場所");
      expect(readFileSync(file, "utf8")).toBe("利用者の値");
    },
  );
});

test("環境のディレクトリを別の clone に変えたら、元の clone の worktree を使わない（#1228）", async () => {
  await inRepository(async ({ propose, id, service, root, tmp, git }) => {
    const requestId = await propose("A");
    const other = join(tmp, "other");
    git(root, "clone", "-q", root, other);
    unwrap(await prepareWorktree(other, requestId));
    expect(await service.prepare(id, requestId)).toContain("既存の作業場所");
  });
});

test("自動委任と worktree 付きの手動の開始が重なっても、一度だけ送り、失敗とは示さない（#1228）", async () => {
  await inRepository(
    async ({ db, auto, propose, add, row, id, service, worktrees }) => {
      const requestId = await propose("A");
      add(requestId, true);
      const running = auto.poll();
      const error = await service.prepare(id, requestId);
      await running;
      expect(error).toBeNull();
      expect(service.act(id, requestId, false).error).toBeNull();
      expect(row("A")).toMatchObject({ error: null });
      expect(row("A").chatId).toBeTruthy();
      expect(worktrees()).toHaveLength(1);
      expect(entriesOf(db, id)).toHaveLength(1);
    },
  );
});

const statusOf = (db: ReturnType<typeof setup>["db"], id: string) =>
  db.select().from(taskTable).where(eq(taskTable.id, id)).get()?.status;

test.each([
  ["not_started", "in_progress"],
  ["needs_review", "in_progress"],
  ["done", "in_progress"],
  ["in_progress", "in_progress"],
  ["on_hold", "on_hold"],
] as const)(
  "開始すると、手動でも自動でも「%s」のタスクは「%s」になる（#1256）",
  async (before, after) => {
    for (const canStart of [undefined, () => true]) {
      const { db, tools, service, id, task, target } = setup();
      // 元の状態を、開始の処理とは別の出どころで残しておく
      const edit = {
        source: "kanban",
        edited_by: null,
        edited_at: "x",
      } as const;
      db.update(taskTable)
        .set({ status: before, fieldEdits: { status: edit } })
        .where(eq(taskTable.id, task.id))
        .run();
      await tools.propose({
        ...proposal,
        task_id: task.id,
        chat_id: target.id,
      });
      const row = service.list(id)[0];
      if (!row) throw Error();
      expect(service.act(id, row.id, false, 0, canStart).error).toBeNull();
      // 担当が生成中で予約になったときも、開始として扱う
      expect(service.list(id)[0]).toMatchObject({
        queued: true,
        taskStatus: after,
      });
      const saved = db
        .select()
        .from(taskTable)
        .where(eq(taskTable.id, task.id))
        .get();
      expect(saved?.fieldEdits?.status?.source).toBe(
        before === after ? "kanban" : "auto",
      );
      // CoS の会話には「開始」だけを残し、状態の変更を重ねて記録しない
      expect(entriesOf(db, id).map((e) => e.key)).toEqual([
        `${row.id}:started`,
      ]);
      // 送信済みの依頼をもう一度開始しても、あとから変えた状態を戻さない
      db.update(taskTable)
        .set({ status: "done" })
        .where(eq(taskTable.id, task.id))
        .run();
      service.act(id, row.id, false, 0, canStart);
      expect(statusOf(db, task.id)).toBe("done");
    }
  },
);

test("新しいスレッドと新規タスクでの開始も「進行中」にし、スヌーズ中は予約ごと残す（#1256）", async () => {
  const { tools, service, id, task, tasks } = setup();
  await tools.propose({ ...proposal, title: "新規", new_task: "新しい作業" });
  await tools.propose({ ...proposal, title: "既存", task_id: task.id });
  const until = new Date(Date.now() + 3_600_000);
  unwrap(tasks.setSnooze(task.id, { until, target: "not_started" }));
  for (const row of service.list(id))
    expect(service.act(id, row.id, false).error).toBeNull();
  const created = unwrap(tasks.listTasks()).find(
    (t) => t.name === "新しい作業",
  );
  expect(created?.status).toBe("in_progress");
  expect(unwrap(tasks.getTask(task.id))).toMatchObject({
    status: "on_hold",
    snoozeTarget: "not_started",
  });
  expect(unwrap(tasks.getTask(task.id)).snoozedUntil).not.toBeNull();
});

test("自動委任で始まったタスクも「進行中」になり、完了するまで次の作業の前提を満たさない（#1256）", async () => {
  const { auto, add, quota, db, tools, tasks, service, id, task } =
    await automatic();
  quota();
  const next = unwrap(
    tasks.createTask({ name: "次", environmentId: task.environmentId ?? "" }),
  );
  await tools.propose({ ...proposal, title: "次の作業", task_id: next.id });
  const row = service.list(id).find((r) => r.taskId === next.id);
  if (!row) throw Error();
  add();
  auto.configure(id, {
    kind: "add",
    requestId: row.id,
    after: task.id,
    worktree: false,
  });
  auto.poll();
  expect(statusOf(db, task.id)).toBe("in_progress");
  // 担当の回答が終わっただけでは、次の作業は始まらない
  db.delete(queuedMessages).run();
  auto.poll();
  expect(auto.status(id)?.waiting[0]?.reason).toBe("認証 の完了待ち");
  expect(statusOf(db, next.id)).toBe("not_started");
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  auto.poll();
  expect(statusOf(db, next.id)).toBe("in_progress");
  expect(statusOf(db, task.id)).toBe("done");
});

test("送信の失敗・見送り・取り下げでは状態を変えず、変更に失敗しても送信は成功のままにする（#1256）", async () => {
  const { db, tools, service, tasks, id, task, target, queue } = setup();
  const failing = createCosDelegations(db, tasks, () => ({ error: "busy" }));
  for (const title of ["失敗", "見送り", "取り下げ"])
    await tools.propose({
      ...proposal,
      title,
      task_id: task.id,
      chat_id: target.id,
    });
  const find = (title: string) => {
    const row = service.list(id).find((r) => r.proposal.title === title);
    if (!row) throw Error(title);
    return row;
  };
  expect(failing.act(id, find("失敗").id, false).error).toBe("busy");
  expect(service.act(id, find("見送り").id, true).error).toBeNull();
  await tools.propose({
    proposal_id: find("取り下げ").id,
    withdraw_reason: "不要",
  });
  expect(statusOf(db, task.id)).toBe("not_started");
  db.run(
    "CREATE TRIGGER reject_status BEFORE UPDATE OF status ON tasks BEGIN SELECT RAISE(ABORT, 'rejected'); END",
  );
  expect(service.act(id, find("失敗").id, false).error).toBeNull();
  expect(statusOf(db, task.id)).toBe("not_started");
  expect(service.list(id)[0]?.chatId).toBe(target.id);
  expect(unwrap(queue.list(target.id))).toHaveLength(1);
  expect(entriesOf(db, id).map((e) => e.key)).toContain(
    `${find("失敗").id}:started`,
  );
});

test("依頼文に状態の扱いを添え、提案の内容は変えない（#1256）", async () => {
  const { tools, service, id, task, target, queue } = setup();
  await tools.propose({ ...proposal, task_id: task.id, chat_id: target.id });
  const row = service.list(id)[0];
  if (!row) throw Error();
  service.act(id, row.id, false);
  const sent = JSON.stringify(unwrap(queue.list(target.id))[0]?.parts);
  for (const text of [
    "update_task",
    "（done）",
    "（needs_review）",
    "「保留」のとき",
  ])
    expect(sent).toContain(text);
  expect(service.list(id)[0]?.proposal).toMatchObject({
    ...proposal,
    task_id: task.id,
    chat_id: target.id,
  });
});

test("自動委任で待機中の依頼が同じタスクに残っている間は、担当に「完了」にさせない（#1256）", async () => {
  const { auto, add, quota, tools, service, id, task, target, queue, db } =
    await automatic();
  quota();
  const prompts = () =>
    unwrap(queue.list(target.id)).map((m) => JSON.stringify(m.parts));
  const second = { ...proposal, title: "続き", task_id: task.id };
  await tools.propose({ ...second, chat_id: target.id });
  // 確認待ちなだけの提案は、始まるとは限らないので数えない
  await tools.propose({ ...second, title: "未確認", chat_id: target.id });
  const row = service.list(id).find((r) => r.proposal.title === "続き");
  if (!row) throw Error();
  add();
  auto.configure(id, {
    kind: "add",
    requestId: row.id,
    after: null,
    worktree: false,
  });
  auto.poll();
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).toContain("「完了」にはしない");
  expect(prompts()[0]).not.toContain("（done）");
  // 先の担当の作業が終わると、状態を「進行中」にしたまま次が始まる
  db.delete(queuedMessages).run();
  auto.poll();
  expect(prompts()).toHaveLength(1);
  expect(prompts()[0]).toContain("（done）");
  expect(statusOf(db, task.id)).toBe("in_progress");
});

test("完了した委任先への追加の依頼は、受け付けたときだけ「進行中」に戻し、提案・登録・待機・取り消しでは戻さない（#1290）", async () => {
  const { auto, restart, add, quota, reason, tasks, task, queue, target, id } =
    await automatic();
  const status = () => unwrap(tasks.getTask(task.id)).status;
  const count = () => unwrap(queue.list(target.id)).length;
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  const dep = unwrap(
    tasks.createTask({ name: "前提", environmentId: task.environmentId ?? "" }),
  );
  // 前提待ち・利用枠不足でも「完了」のまま待つ
  expect(add(dep.id)).toBe(true);
  quota("rejected");
  await auto.poll();
  expect(reason()).toBe("前提 の完了待ち");
  add();
  await auto.poll();
  expect(reason()).toContain("不足");
  expect([status(), count()]).toEqual(["done", 0]);
  auto.configure(id, { kind: "stop" });
  quota();
  await auto.poll();
  expect([status(), count()]).toEqual(["done", 0]);

  add();
  expect(status()).toBe("done");
  await auto.poll();
  expect([status(), count()]).toEqual(["in_progress", 1]);
  // 受け付けたあとに利用者が変えた状態は戻さず、重ねて送らない
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  await auto.poll();
  await restart().poll();
  expect([status(), count()]).toEqual(["done", 1]);
});

test("完了した委任先への自動の開始に失敗したら「完了」のまま理由を残し、自動では再試行しない（#1290）", async () => {
  const { db, id, task, tasks, preferences, add, quota, service } =
    await automatic();
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  quota();
  add();
  let attempts = 0;
  const failing = createCosDelegations(db, tasks, () => {
    attempts++;
    return { error: "busy" };
  });
  const auto = createCosAuto(
    db,
    failing,
    preferences,
    createRateLimitRepository(db),
    "/tmp",
    () => true,
  );
  await auto.poll();
  await auto.poll();
  expect(attempts).toBe(1);
  expect(service.list(id)[0]).toMatchObject({
    chatId: null,
    error: "busy",
    taskStatus: "done",
  });
});

test.each([
  ["on_hold", "保留中"],
  ["needs_review", "確認待ち"],
] as const)(
  "自動委任は、登録のあとで「%s」に変わった委任先を始めず、状態も変えない（#1290）",
  async (status, text) => {
    const { auto, add, quota, reason, tasks, task, queue, target } =
      await automatic();
    unwrap(tasks.updateProgress(task.id, { status: "done" }));
    quota();
    add();
    unwrap(tasks.updateProgress(task.id, { status }));
    await auto.poll();
    expect(reason()).toContain(text);
    expect(unwrap(tasks.getTask(task.id)).status).toBe(status);
    expect(unwrap(queue.list(target.id))).toEqual([]);
  },
);

test("worktree の作成中に利用者が保留にしたら送らず保留のまま残し、「完了」に戻すと一度だけ始める（#1290）", async () => {
  await inRepository(async ({ auto, propose, add, row, tasks, ...ctx }) => {
    const requestId = await propose("追加");
    const taskId = row("追加").taskId ?? ctx.task.id;
    const set = (status: "done" | "on_hold") =>
      unwrap(tasks.updateProgress(taskId, { status }));
    const status = () => unwrap(tasks.getTask(taskId)).status;
    set("done");
    add(requestId, true);
    const running = auto.poll();
    set("on_hold");
    await running;
    expect(row("追加")).toMatchObject({ chatId: null, error: null });
    expect(status()).toBe("on_hold");
    set("done");
    await auto.poll();
    const { chatId } = row("追加");
    expect(chatId).not.toBeNull();
    expect(status()).toBe("in_progress");
    await auto.poll();
    expect(row("追加").chatId).toBe(chatId);
    expect(ctx.worktrees()).toHaveLength(1);
  });
});

test("完了したタスクが追加の依頼で再開したら、それを前提にする作業は次の完了まで待つ（#1290）", async () => {
  const { auto, add, quota, db, tools, tasks, service, id, task } =
    await automatic();
  quota();
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  const next = unwrap(
    tasks.createTask({ name: "次", environmentId: task.environmentId ?? "" }),
  );
  await tools.propose({ ...proposal, title: "次の作業", task_id: next.id });
  const row = service.list(id).find((r) => r.taskId === next.id);
  if (!row) throw Error();
  add();
  auto.configure(id, {
    kind: "add",
    requestId: row.id,
    after: task.id,
    worktree: true,
  });
  await auto.poll();
  expect(statusOf(db, task.id)).toBe("in_progress");
  expect(auto.status(id)?.waiting).toMatchObject([
    { id: row.id, reason: "認証 の完了待ち" },
  ]);
  expect(statusOf(db, next.id)).toBe("not_started");
});
