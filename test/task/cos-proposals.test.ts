import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  appState,
  chats,
  cosDelegations,
  messages,
  tasks as taskTable,
} from "../../src/db/schema.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  cosTools,
  createCosDelegations,
  type Proposal,
} from "../../src/task/cos-delegations.ts";
import { createTestContext } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
const content = {
  title: "認証調査",
  prompt: "移行案を比較",
  background: "移行予定",
  sources: "議事録",
  completion: "比較表",
  exclusions: "実装",
};

function setup(directory = "/tmp") {
  const {
    db,
    context,
    chats: chatRepo,
    tasks,
    environments,
  } = createTestContext();
  const environment = (name: string) =>
    unwrap(environments.createEnvironment({ name, directories: [directory] }));
  const [a, b] = [environment("仕事"), environment("個人")];
  const cos = (env: string) => {
    const { id } = unwrap(
      chatRepo.openCos({ id: cosChatId(env), environmentId: env, cwd: "/tmp" }),
    );
    db.insert(messages)
      .values({
        id: crypto.randomUUID(),
        chatId: id,
        seq: 0,
        role: "user",
        parts: [],
      })
      .run();
    return id;
  };
  const id = cos(a.id);
  const otherId = cos(b.id);
  const create = (name: string, environmentId = a.id) =>
    unwrap(tasks.createTask({ name, environmentId }));
  const task = create("認証");
  const target = unwrap(chatRepo.createChat({ taskId: task.id, cwd: "/tmp" }));
  // 送信した内容と、次の送信を失敗させる理由
  const sent: { prompt: string; title?: string | undefined }[] = [];
  const next = { error: "", hook: () => {} };
  const service = createCosDelegations(db, tasks, ((input: {
    prompt: string;
    title?: string;
  }) => {
    next.hook();
    if (next.error) return { error: next.error };
    sent.push({ prompt: input.prompt, title: input.title });
    return { thread_id: target.groupId, chat_id: target.id, queued: false };
  }) as Parameters<typeof createCosDelegations>[2]);
  const limits = createRateLimitRepository(db);
  unwrap(
    limits.save({
      status: "allowed",
      observedAt: Date.now(),
      resetsAt: null,
      windows: [],
      rateLimitType: null,
    }),
  );
  const auto = createCosAuto(
    db,
    service,
    context.preferences,
    limits,
    "/tmp",
    () => true,
  );
  const tools = cosTools(db, id);
  type Input = Parameters<typeof tools.propose>[0];
  const call = async (input: Input, from = tools) => {
    const { content: out, isError } = await from.propose(input);
    const text = out[0]?.text ?? "";
    return { text, isError, value: isError ? null : JSON.parse(text) };
  };
  const inspect = async (input: Parameters<typeof tools.inspect>[0]) => {
    const { content: out, isError } = await tools.inspect(input);
    const text = out[0]?.text ?? "";
    return isError ? text : JSON.parse(text);
  };
  const propose = async (extra: Input = { task_id: task.id }) =>
    (await call({ ...content, ...extra })).value.proposal_id as string;
  const row = (jobId: string) => {
    const found = db
      .select()
      .from(cosDelegations)
      .where(eq(cosDelegations.id, jobId))
      .get();
    if (!found) throw Error(jobId);
    return found;
  };
  const notes = () =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, id))
      .all()
      .flatMap((m) => threadNoteOf(m.parts)?.entries ?? [])
      .map((e) => e.text);
  return {
    db,
    id,
    otherId,
    env: a.id,
    otherEnv: b.id,
    task,
    target,
    tasks,
    create,
    sent,
    next,
    service,
    auto,
    tools,
    call,
    inspect,
    propose,
    row,
    notes,
  };
}

test("未開始の提案をIDで見つけ、一覧では全文を返さず、1件ずつ全文を読める（#1230）", async () => {
  const { inspect, propose, service, id, task, auto, next } = setup();
  const a = await propose();
  const b = await propose({ new_task: "新しい調査", title: "B" });
  const c = await propose({ task_id: task.id, title: "C" });
  auto.configure(id, { kind: "add", requestId: a, after: null });
  next.error = "busy";
  service.act(id, c, false);
  const listed = await inspect({});
  expect(listed.tasks.map((t: { name: string }) => t.name)).toEqual(["認証"]);
  const byId = Object.fromEntries(
    listed.proposals.map((p: { proposal_id: string }) => [p.proposal_id, p]),
  );
  expect(byId).toEqual({
    [a]: {
      proposal_id: a,
      title: "認証調査",
      destination: "認証",
      state: "自動委任で待機中",
    },
    [b]: {
      proposal_id: b,
      title: "B",
      destination: "新規タスク「新しい調査」",
      state: "確認待ち",
    },
    [c]: {
      proposal_id: c,
      title: "C",
      destination: "認証",
      state: "開始失敗",
    },
  });
  expect(await inspect({ proposal_id: b })).toEqual({
    ...content,
    title: "B",
    new_task: "新しい調査",
    proposal_id: b,
    state: "確認待ち",
    destination: "新規タスク「新しい調査」",
  });
});

test("指定した項目だけを書き換え、前提は外せ、カードを増やさず直前の版と比べられる（#1230）", async () => {
  const { call, propose, service, id, task, create, target } = setup();
  const [dep, dep2] = [create("設計"), create("設計2")];
  const jobId = await propose({
    task_id: task.id,
    chat_id: target.id,
    after_task_id: dep.id,
    after_reason: "範囲が決まる",
  });
  const rewrite = (patch: object) => call({ proposal_id: jobId, ...patch });
  for (const [key, value] of Object.entries({
    title: "新しい題",
    prompt: "条件を追加",
    background: "新しい背景",
    sources: "新しい出典",
    completion: "新しい条件",
    exclusions: "新しい対象外",
  })) {
    const before = service.list(id)[0];
    const result = await rewrite({ [key]: value });
    expect(result.value).toMatchObject({ proposal_id: jobId });
    const rows = service.list(id);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.changes).toEqual([
      expect.objectContaining({
        before: content[key as keyof typeof content],
        after: value,
      }),
    ]);
    const { revision: _, ...now } = (rows[0]?.proposal ?? {}) as Proposal;
    const { revision: __, ...old } = (before?.proposal ?? {}) as Proposal;
    expect(now).toEqual({ ...old, [key]: value });
  }
  expect(service.list(id)[0]?.revision).toBe(6);
  // 同じ内容なら版を進めない
  expect((await rewrite({ title: "新しい題" })).text).toContain("同じ");
  expect(service.list(id)[0]?.revision).toBe(6);
  // 前の前提の理由を、別の前提に付けたままにしない
  expect((await rewrite({ after_task_id: dep2.id })).text).toContain(
    "after_reason",
  );
  await rewrite({ after_task_id: dep2.id, after_reason: "別の理由" });
  expect(service.list(id)[0]?.changes).toEqual([
    { label: "前提タスク", before: "設計", after: "設計2" },
    { label: "前提の理由", before: "範囲が決まる", after: "別の理由" },
  ]);
  await rewrite({ after_task_id: null });
  const cleared = service.list(id)[0]?.proposal;
  expect(cleared).not.toHaveProperty("after_task_ids");
  expect(cleared).not.toHaveProperty("after_reason");
  await rewrite({ chat_id: null });
  expect(service.list(id)[0]?.changes).toEqual([
    expect.objectContaining({ label: "スレッド", after: "新規スレッド" }),
  ]);
  // 依頼先は、既存タスクと新規タスクのどちらか一方に置き換わる
  await rewrite({ new_task: "別件" });
  expect(service.list(id)[0]).toMatchObject({ taskId: null, taskName: "別件" });
  await rewrite({ task_id: dep.id });
  expect(service.list(id)[0]).toMatchObject({
    taskId: dep.id,
    taskName: "設計",
  });
});

test("書き換えも新規と同じ検証を通し、断ったら内容を変えない（#1230）", async () => {
  const { call, propose, row, task, otherEnv, create, target, db } = setup();
  const jobId = await propose({ task_id: task.id, chat_id: target.id });
  const other = create("非公開", otherEnv);
  const saved = row(jobId);
  for (const [patch, message] of [
    [{}, "変える項目"],
    [{ title: "" }, "title"],
    [{ task_id: other.id, chat_id: null }, "見つかりません"],
    [{ task_id: task.id, new_task: "両方" }, "どちらか一方"],
    [{ new_task: "新規" }, "chat_id"],
    [{ after_task_id: other.id }, "この環境に見つかりません"],
    [{ after_task_id: task.id }, "提案先と同じ"],
    [{ after_reason: "理由だけ" }, "after_task_ids と一緒に"],
    [{ title: "X", withdraw_reason: "不要" }, "だけを指定"],
  ] as const) {
    const result = await call({ proposal_id: jobId, ...patch });
    expect(result).toMatchObject({ isError: true });
    expect(result.text).toContain(message);
    expect(result.text).not.toContain(other.name);
    expect(row(jobId)).toEqual(saved);
  }
  // 登録では、足りない項目を伝える
  expect((await call({ title: "題だけ", task_id: task.id })).text).toContain(
    "prompt",
  );
  expect((await call({ withdraw_reason: "不要" })).text).toContain(
    "proposal_id",
  );
  // 別の提案と同じ内容にはしない
  const twin = await propose({
    task_id: task.id,
    chat_id: target.id,
    title: "B",
  });
  expect(
    (await call({ proposal_id: twin, title: content.title })).text,
  ).toContain(jobId);
  // ほかの行を壊さない
  expect(db.select().from(cosDelegations).all()).toHaveLength(2);
});

test("送信済み・見送り済み・別の会話・別の環境の提案は断り、別の環境のものは存在を伝えない（#1230）", async () => {
  const { db, call, inspect, propose, service, id, otherId, env, row } =
    setup();
  const sent = await propose();
  service.act(id, sent, false);
  const dismissed = await propose({ new_task: "見送り", title: "見送り" });
  service.act(id, dismissed, true);
  const open = await propose({ new_task: "新規", title: "未開始" });
  // 同じ環境の CoS の、分岐した会話
  const branch = db.select().from(chats).where(eq(chats.id, id)).get();
  if (!branch) throw Error();
  db.insert(chats)
    .values({ ...branch, id: "branch", parentId: id })
    .run();
  const fromBranch = cosTools(db, "branch");
  const fromOther = cosTools(db, otherId);
  const saved = [sent, dismissed, open].map(row);
  for (const [jobId, from, message] of [
    [sent, undefined, "送信済み"],
    [dismissed, undefined, "利用者が見送った"],
    [open, fromBranch, "別の会話"],
  ] as const)
    for (const patch of [{ title: "変更" }, { withdraw_reason: "不要" }]) {
      const result = await call({ proposal_id: jobId, ...patch }, from);
      expect(result.isError).toBe(true);
      expect(result.text).toContain(message);
    }
  const unknown = await call(
    { proposal_id: crypto.randomUUID(), title: "変更" },
    fromOther,
  );
  expect(await call({ proposal_id: open, title: "変更" }, fromOther)).toEqual(
    unknown,
  );
  expect(await inspect({ proposal_id: sent })).toContain("送信済み");
  expect([sent, dismissed, open].map(row)).toEqual(saved);
  expect(service.restore(id, dismissed)).toBe(false);
  expect(service.restore(otherId, open)).toBe(false);
  expect(env).toBeTruthy();
});

test("見ていた内容と違うと、手動でも自動委任でも始めず、最新の版なら始められる（#1230）", async () => {
  const { call, propose, service, auto, id, sent, notes } = setup();
  const jobId = await propose();
  const seen = service.list(id)[0]?.revision ?? -1;
  await call({ proposal_id: jobId, prompt: "条件を追加" });
  for (let i = 0; i < 2; i++)
    expect(service.act(id, jobId, false, seen).error).toContain("書き換えた");
  // 版を送らない古い画面も、書き換え前を見ているものとして断る
  expect(service.act(id, jobId, false).error).toContain("書き換えた");
  expect(
    auto.configure(id, {
      kind: "add",
      requestId: jobId,
      after: null,
      revision: seen,
    }),
  ).toContain("書き換えた");
  expect(await service.prepare(id, jobId, seen)).toContain("書き換えた");
  auto.poll();
  expect(sent).toEqual([]);
  expect(notes()).toEqual([]);
  expect(service.list(id)[0]?.error).toBeNull();
  const latest = service.list(id)[0]?.revision;
  for (let i = 0; i < 2; i++)
    expect(service.act(id, jobId, false, latest).error).toBeNull();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.prompt).toStartWith("条件を追加\n");
  expect(notes()).toHaveLength(1);
});

test("待機中の提案を書き換えると自動委任を解除し、登録し直すまで始めない（#1230）", async () => {
  const { db, call, propose, service, auto, id, env, sent, create } = setup();
  const dep = create("設計");
  const jobId = await propose();
  const add = (revision: number) =>
    auto.configure(id, {
      kind: "add",
      requestId: jobId,
      after: dep.id,
      revision,
    });
  expect(add(0)).toBe(true);
  const registered = db.select().from(appState).all();
  const result = await call({ proposal_id: jobId, prompt: "条件を追加" });
  expect(result.value.auto_released).toBe(true);
  expect(result.text).toContain("自動委任は解除しました");
  const released = () => service.list(id)[0]?.proposal.revision?.autoReleased;
  expect(released()).toBe(true);
  // 続けて書き換えても、解除したことの案内は残す
  await call({ proposal_id: jobId, prompt: "条件をさらに追加" });
  expect(released()).toBe(true);
  db.update(taskTable)
    .set({ status: "done" })
    .where(eq(taskTable.id, dep.id))
    .run();
  auto.poll();
  // 登録だけが残っていても、確認した版と違えば始めない
  for (const { key, value } of registered)
    db.update(appState).set({ value }).where(eq(appState.key, key)).run();
  expect(auto.status(id)?.waiting).toEqual([]);
  auto.poll();
  expect(sent).toEqual([]);
  expect(env).toBeTruthy();
  expect(add(2)).toBe(true);
  expect(released()).toBe(false);
  auto.poll();
  auto.poll();
  expect(sent).toHaveLength(1);
  expect(sent[0]?.prompt).toStartWith("条件をさらに追加");
});

test("版を持たない以前の提案と自動委任の登録も、これまでどおり扱える（#1230）", async () => {
  const { db, id, env, task, auto, sent, service } = setup();
  const legacy = crypto.randomUUID();
  db.insert(cosDelegations)
    .values({
      id: legacy,
      sourceId: id,
      questionId: "q",
      environmentId: env,
      proposal: { ...content, task_id: task.id },
      taskId: task.id,
      createdAt: 1,
    })
    .run();
  db.insert(appState)
    .values({
      key: `cos-auto:${env}`,
      value: { limit: 1, entries: [{ id: legacy, after: null }] },
      updatedAt: new Date(),
    })
    .run();
  expect(service.list(id)[0]).toMatchObject({ revision: 0, changes: [] });
  expect(auto.status(id)?.waiting).toEqual([
    {
      id: legacy,
      after: [],
      worktree: false,
      creating: false,
      reason: null,
      prerequisites: [],
      pausedChatId: null,
    },
  ]);
  auto.poll();
  expect(sent).toHaveLength(1);
});

test("開始に失敗した提案は確認待ちに戻し、作成済みのタスクを使い続ける（#1230）", async () => {
  const { call, propose, service, id, next, tasks, sent, row } = setup();
  const jobId = await propose({ new_task: "新規" });
  next.error = "busy";
  expect(service.act(id, jobId, false).error).toBe("busy");
  const created = row(jobId).taskId;
  const count = unwrap(tasks.listTasks()).length;
  expect((await call({ proposal_id: jobId, new_task: "別名" })).text).toContain(
    "作成済み",
  );
  expect(
    (await call({ proposal_id: jobId, after_task_id: created ?? "" })).text,
  ).toContain("提案先と同じ");
  await call({ proposal_id: jobId, prompt: "条件を追加" });
  expect(row(jobId)).toMatchObject({ error: null, taskId: created });
  next.error = "";
  expect(service.act(id, jobId, false, 1).error).toBeNull();
  expect(sent).toHaveLength(1);
  expect(unwrap(tasks.listTasks())).toHaveLength(count);
});

test("worktree を作成済みなら依頼先だけを変えられず、worktree は残る（#1230）", async () => {
  const { db, call, propose, row } = setup();
  const jobId = await propose();
  const workspace = {
    path: "/tmp/w",
    branch: "monet/w",
    root: "/tmp",
    ref: "refs/heads/main",
    commit: "0".repeat(40),
  } as NonNullable<Proposal["workspace"]>;
  db.update(cosDelegations)
    .set({ proposal: { ...row(jobId).proposal, workspace } })
    .where(eq(cosDelegations.id, jobId))
    .run();
  expect((await call({ proposal_id: jobId, new_task: "別件" })).text).toContain(
    "worktree",
  );
  expect((await call({ proposal_id: jobId, title: "変更" })).isError).toBe(
    false,
  );
  expect(row(jobId).proposal).toMatchObject({ title: "変更", workspace });
});

test("取り下げは理由を残して一覧から外し、自動委任も外し、利用者だけが確認待ちに戻せる（#1230）", async () => {
  const { call, inspect, propose, service, auto, id, sent, notes, tasks } =
    setup();
  const jobId = await propose();
  auto.configure(id, { kind: "add", requestId: jobId, after: null });
  const count = unwrap(tasks.listTasks()).length;
  const result = await call({ proposal_id: jobId, withdraw_reason: "統合" });
  expect(result.value).toMatchObject({
    proposal_id: jobId,
    auto_released: true,
  });
  expect(service.list(id)).toEqual([]);
  expect((await inspect({})).proposals).toEqual([]);
  expect(service.withdrawn(id)).toMatchObject([
    { id: jobId, title: "認証調査", reason: "統合", autoReleased: true },
  ]);
  auto.poll();
  // 古い画面からの操作では送らず、利用者の見送りにも変えない
  expect(service.act(id, jobId, false).error).toContain("取り下げた");
  expect(service.act(id, jobId, true).error).toContain("取り下げた");
  expect(
    auto.configure(id, { kind: "add", requestId: jobId, after: null }),
  ).toContain("取り下げた");
  expect(sent).toEqual([]);
  // CoS は知っているので記録せず、自分では戻せない
  expect(notes()).toEqual([]);
  for (const patch of [{ title: "変更" }, { withdraw_reason: "再度" }])
    expect((await call({ proposal_id: jobId, ...patch })).text).toContain(
      "利用者だけ",
    );
  expect((await call({ ...content, task_id: "" })).isError).toBe(true);
  expect(service.restore(id, jobId)).toBe(true);
  expect(service.restore(id, jobId)).toBe(false);
  expect(service.withdrawn(id)).toEqual([]);
  expect(service.list(id)[0]).toMatchObject({ id: jobId, error: null });
  expect(auto.status(id)?.waiting).toEqual([]);
  auto.poll();
  expect(sent).toEqual([]);
  expect(notes()).toEqual(["取り下げを元に戻した: 認証調査 / タスク「認証」"]);
  expect(service.act(id, jobId, false).error).toBeNull();
  expect(sent).toHaveLength(1);
  expect(unwrap(tasks.listTasks())).toHaveLength(count);
});

test("取り下げ・見送りした提案と同じ内容を同じ回答で登録しても、登録したとは伝えない（#1230）", async () => {
  const { call, propose, service, id, task } = setup();
  const input = { ...content, task_id: task.id };
  const jobId = await propose();
  expect((await call(input)).value.proposal_id).toBe(jobId);
  await call({ proposal_id: jobId, withdraw_reason: "不要" });
  expect((await call(input)).text).toContain("取り下げ済み");
  service.restore(id, jobId);
  service.act(id, jobId, true);
  expect((await call(input)).text).toContain("利用者が見送った");
  expect(service.withdrawn(id)).toEqual([]);
});

test("開始に失敗した提案を取り下げても、作成済みのタスクは残す（#1230）", async () => {
  const { call, propose, service, id, next, tasks } = setup();
  const jobId = await propose({ new_task: "新規" });
  next.error = "busy";
  service.act(id, jobId, false);
  const count = unwrap(tasks.listTasks()).length;
  const result = await call({ proposal_id: jobId, withdraw_reason: "不要" });
  expect(result.text).toContain("タスクは残っています");
  expect(unwrap(tasks.listTasks())).toHaveLength(count);
});

test("別のプロセスからの書き換え・取り下げと開始が重なっても、内容は混ざらず一度だけ送る（#1230）", async () => {
  // MCP サーバは別のプロセスで動くので、同じファイルを 2 つの接続で開いて確かめる
  const dir = mkdtempSync(join(tmpdir(), "monet-cos-race-"));
  try {
    const { db: source, id, propose, tasks } = setup();
    const jobId = await propose();
    const file = join(dir, "db.sqlite");
    source.run(`VACUUM INTO '${file}'`);
    const main = unwrap(openDatabase(file)).db;
    const other = unwrap(openDatabase(file)).db;
    other.run("PRAGMA busy_timeout = 0");
    const tools = cosTools(other, id);
    const sent: string[] = [];
    let during: ReturnType<typeof tools.propose>[] = [];
    const service = createCosDelegations(main, tasks, ((input: {
      prompt: string;
    }) => {
      // 送信している最中に、別の接続から変えようとする
      during = [
        tools.propose({ proposal_id: jobId, prompt: "割り込み" }),
        tools.propose({ proposal_id: jobId, withdraw_reason: "割り込み" }),
      ];
      sent.push(input.prompt);
      return { thread_id: "t", chat_id: "c", queued: false };
    }) as Parameters<typeof createCosDelegations>[2]);
    expect(service.act(id, jobId, false).error).toBeNull();
    for (const result of await Promise.all(during)) {
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain("もう一度試して");
    }
    const saved = main.select().from(cosDelegations).get();
    expect(saved).toMatchObject({ chatId: "c", dismissed: false });
    expect(saved?.proposal).toMatchObject({ prompt: content.prompt });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toStartWith(content.prompt);
    // 開始が確定したあとは、送信済みとして断る
    expect(
      (await tools.propose({ proposal_id: jobId, prompt: "あとから" }))
        .content[0]?.text,
    ).toContain("送信済み");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("worktree の作成中に書き換え・取り下げが起きたら送らず、作った worktree は次の開始で使う（#1230）", async () => {
  const dir = mkdtempSync(join(tmpdir(), "monet-cos-worktree-"));
  try {
    const root = join(dir, "project");
    mkdirSync(root);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, stdio: "pipe" });
    git("init", "-b", "main");
    git(
      ...["-c", "user.name=T", "-c", "user.email=t@example.com"],
      ...["commit", "--allow-empty", "-m", "init"],
    );
    const { call, propose, service, id, row, sent } = setup(root);
    for (const patch of [{ prompt: "変更" }, { withdraw_reason: "不要" }]) {
      const jobId = await propose({
        new_task: "新規",
        title: Object.keys(patch).join(),
      });
      const preparing = service.prepare(id, jobId, 0);
      expect((await call({ proposal_id: jobId, ...patch })).isError).toBe(
        false,
      );
      expect(await preparing).toContain("CoS が");
      expect(row(jobId).proposal.workspace?.branch).toBe(`monet/${jobId}`);
      expect(service.act(id, jobId, false, 0).error).toBeTruthy();
      expect(sent).toEqual([]);
      service.restore(id, jobId);
      const revision = service.list(id).find((r) => r.id === jobId)?.revision;
      expect(service.act(id, jobId, false, revision).error).toBeNull();
      expect(sent.splice(0)).toHaveLength(1);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("同じ書き換えをした提案が並んでも、復元・書き換え・自動委任の登録ができる（#1230）", async () => {
  const { call, propose, service, auto, id, sent } = setup();
  const rewritten = async () => {
    const jobId = await propose();
    expect((await call({ proposal_id: jobId, title: "Y" })).isError).toBe(
      false,
    );
    return jobId;
  };
  const withdrawn = await rewritten();
  await call({ proposal_id: withdrawn, withdraw_reason: "不要" });
  const started = await rewritten();
  expect(service.restore(id, withdrawn)).toBe(true);
  expect(service.act(id, withdrawn, true, 1).error).toBeNull();
  expect(service.act(id, started, false, 1).error).toBeNull();
  const last = await propose();
  auto.configure(id, { kind: "add", requestId: last, after: null });
  expect((await call({ proposal_id: last, title: "Y" })).isError).toBe(false);
  expect(
    auto.configure(id, {
      kind: "add",
      requestId: last,
      after: null,
      revision: 1,
    }),
  ).toBe(true);
  expect(sent).toHaveLength(1);
});

test("自動委任の解除で、利用者が選んだ前提タスクを失わない（#1230）", async () => {
  const { call, propose, service, auto, id, create, row } = setup();
  const [chosen, proposed] = [create("利用者の前提"), create("CoSの前提")];
  const jobId = await propose();
  const add = (after: string | null, revision: number) =>
    auto.configure(id, { kind: "add", requestId: jobId, after, revision });
  const selected = () => service.list(id)[0]?.proposal.selectedAfter;
  add(chosen.id, 0);
  await call({ proposal_id: jobId, title: "変更" });
  await call({ proposal_id: jobId, title: "変更2" });
  expect(selected()).toEqual([chosen.id]);
  expect(add(chosen.id, 2)).toBe(true);
  expect(row(jobId).proposal).not.toHaveProperty("selectedAfter");
  await call({ proposal_id: jobId, withdraw_reason: "不要" });
  service.restore(id, jobId);
  expect(selected()).toEqual([chosen.id]);
  // 前提そのものを書き換えたら、新しい前提を見せる
  await call({ proposal_id: jobId, after_task_id: proposed.id });
  expect(selected()).toBeUndefined();
  // 依頼先と同じタスクは前提として登録できない
  await call({ proposal_id: jobId, after_task_id: null });
  await call({ proposal_id: jobId, task_id: chosen.id });
  expect(add(chosen.id, 5)).toBe(false);
});

test("作成済みのタスクは、依頼先を変えて戻しても重複して作らない（#1230）", async () => {
  const { call, propose, service, id, next, tasks, task, row } = setup();
  const jobId = await propose({ new_task: "新規" });
  next.error = "busy";
  service.act(id, jobId, false);
  const created = row(jobId).taskId;
  const count = unwrap(tasks.listTasks()).length;
  await call({ proposal_id: jobId, task_id: task.id });
  await call({ proposal_id: jobId, new_task: "新規" });
  expect(row(jobId).taskId).toBe(created);
  next.error = "";
  expect(service.act(id, jobId, false, 2).error).toBeNull();
  expect(unwrap(tasks.listTasks())).toHaveLength(count);
});

test("見ていない内容は見送りにせず、画面に出ない提案はそのことを CoS に伝える（#1230）", async () => {
  const { db, call, inspect, propose, service, id, task, target, row } =
    setup();
  const jobId = await propose({ task_id: task.id, chat_id: target.id });
  await call({ proposal_id: jobId, title: "変更" });
  expect(service.act(id, jobId, true, 0).error).toContain("見送りにしません");
  expect(row(jobId).dismissed).toBe(false);
  db.update(chats)
    .set({ archivedAt: new Date() })
    .where(eq(chats.id, target.id))
    .run();
  expect((await inspect({})).proposals[0].state).toContain("画面に出ていない");
  expect(
    (await call({ proposal_id: jobId, withdraw_reason: "不要" })).text,
  ).not.toContain("元に戻せます");
});

test("作成済みのタスクとは別の新規タスクに変えたあと、ほかの項目の書き換えで依頼先を変えない（#1230）", async () => {
  const { db, call, propose, service, id, next, task, row, sent } = setup();
  const jobId = await propose({ new_task: "N" });
  next.error = "busy";
  service.act(id, jobId, false);
  next.error = "";
  const created = row(jobId).taskId ?? "";
  await call({ proposal_id: jobId, task_id: task.id });
  await call({ proposal_id: jobId, new_task: "M" });
  await call({ proposal_id: jobId, title: "題だけ" });
  expect(row(jobId).taskId).toBeNull();
  expect(service.list(id)[0]).toMatchObject({
    taskName: "M",
    changes: [{ label: "タイトル" }],
  });
  // まだ作っていない新規タスクの名前は変えられ、作成済みのタスクが使えなくても書き換えられる
  expect((await call({ proposal_id: jobId, new_task: "K" })).isError).toBe(
    false,
  );
  db.update(taskTable)
    .set({ archivedAt: new Date() })
    .where(eq(taskTable.id, created))
    .run();
  expect((await call({ proposal_id: jobId, title: "題" })).isError).toBe(false);
  service.act(id, jobId, false, service.list(id)[0]?.revision);
  expect(sent).toHaveLength(1);
  expect(row(jobId).taskId).not.toBe(created);
});

test("完了の履歴は、送信済みでタスクが完了した依頼だけを、アーカイブ後も同じ CoS の分に限って返す", async () => {
  const { propose, service, id, task, tasks, db } = setup();
  const jobId = await propose();
  const status = (value: "done" | "in_progress" | "needs_review") =>
    unwrap(tasks.updateProgress(task.id, { status: value }));
  // 始める前の提案は、タスクが完了していても履歴に入れない
  status("done");
  expect(service.finished(id)).toEqual([]);
  status("in_progress");
  expect(service.act(id, jobId, false).error).toBeNull();
  const chatId = service.list(id)[0]?.chatId ?? null;
  // 完了かどうかは、担当の回答ではなくタスクの状態だけで決める
  for (const value of ["in_progress", "needs_review"] as const) {
    status(value);
    expect(service.finished(id)).toEqual([]);
  }
  status("done");
  expect(service.finished(id)).toMatchObject([
    { id: jobId, title: "認証調査", taskName: "認証", archived: false },
  ]);
  expect(service.finished("cos-other")).toEqual([]);
  // アーカイブすると一覧からは無くなるが、履歴には残る
  db.update(taskTable)
    .set({ archivedAt: new Date() })
    .where(eq(taskTable.id, task.id))
    .run();
  expect(service.list(id)).toEqual([]);
  expect(service.finished(id)).toMatchObject([{ id: jobId, archived: true }]);
  // 開けない会話へのリンクは返さない
  if (chatId)
    db.update(chats)
      .set({ archivedAt: new Date() })
      .where(eq(chats.id, chatId))
      .run();
  expect(service.finished(id)).toMatchObject([{ id: jobId, chatId: null }]);
  status("in_progress");
  expect(service.finished(id)).toEqual([]);
});
