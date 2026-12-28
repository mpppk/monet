import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { asc, eq } from "drizzle-orm";
import { pendingContext } from "../../src/chat/branch-summary.ts";
import { cosChatId } from "../../src/chat/cos.ts";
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
function setup(dir = "/tmp") {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, context, chats, tasks, queue, chatService, environments } = ctx;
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
  expect(reason()).toContain("失敗");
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
  auto.saveSettings(task.environmentId, { limit: 2, worktree: false });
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
      taskId: task.id,
      chatId: target.id,
    },
  ]);
  expect(cosRow(db, id)).toMatchObject({ status: "idle", unreadToken: null });
  const context = pendingContext(history(db, id));
  expect(context).toHaveLength(1);
  expect(context[0]).toContain(`task_id: ${task.id}, chat_id: ${target.id}`);
  expect(context[0]).toContain("利用者の画面操作");
  addMessage(db, id, "user", "次は？");
  expect(pendingContext(history(db, id))).toEqual([]);
  // 開始済みの依頼を一覧から隠しても、見送りとは記録しない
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
  const error = await service.prepare(id, row.id, {
    root: "/tmp",
    ref: "refs/heads/main",
    commit: "0".repeat(40),
  });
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
  const restart = () => createCosAuto(db, service, preferences, limits, root);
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
    expect(auto.settings(env)).toEqual({ limit: 1, worktree: false });
    const id = await propose("A");
    db.insert(appState)
      .values({
        key: `cos-auto:${env}`,
        value: { limit: 3, entries: [{ id, after: null }] },
        updatedAt: new Date(),
      })
      .run();
    expect(auto.settings(env)).toEqual({ limit: 3, worktree: false });
    auto.saveSettings(env, { limit: 2, worktree: true });
    expect(restart().settings(env)).toEqual({ limit: 2, worktree: true });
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
      auto.saveSettings(env, { limit: 1, worktree: false });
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
      auto.saveSettings(env, { limit: 3, worktree: true });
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

      auto.saveSettings(ctx.env, { limit: 2, worktree: false });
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
      auto.saveSettings(env, { limit: 1, worktree: true });
      const id = await propose("追加", target.id);
      add(id, true);
      expect(waiting(id)).toMatchObject({ worktree: false });
      await auto.poll();
      expect(unwrap(queue.list(target.id))).toHaveLength(1);
      expect(worktrees()).toHaveLength(0);
    },
  );
});

test("手動の開始は、表示した基点から進んでいたら止める（#1228）", async () => {
  await inRepository(async ({ service, propose, id, commit, row }) => {
    const requestId = await propose("A");
    const shown = await service.preview(id, requestId);
    if (!("base" in shown) || !shown.base) throw Error();
    commit();
    expect(await service.prepare(id, requestId, shown.base)).toContain(
      "基点が変わりました",
    );
    const latest = await service.preview(id, requestId);
    if (!("base" in latest) || !latest.base) throw Error();
    expect(await service.prepare(id, requestId, latest.base)).toBeNull();
    expect(row("A").proposal.workspace?.commit).toBe(latest.base.commit);
  });
});
