import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { asc, eq } from "drizzle-orm";
import type { TurnOrigin } from "../../src/chat/chat-service.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import { isSentByUser, senderOf } from "../../src/chat/message-sender.ts";
import { mergeQueuedParts } from "../../src/chat/queue-merge.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createPreferencesRepository } from "../../src/db/preferences-repository.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import {
  chats as chatTable,
  messages,
  queuedMessages,
} from "../../src/db/schema.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { monetMcpServer } from "../../src/mcp/command.ts";
import { router } from "../../src/router.ts";
import { createRoutineScheduler } from "../../src/routine/scheduler.ts";
import { describeTaskToolApproval } from "../../src/task/chat-tools.ts";
import { createCosToolGate, createCosTools } from "../../src/task/cos-tools.ts";
import {
  createThreadSubmit,
  pollThreadRequests,
} from "../../src/task/thread-requests.ts";
import { TASK_TOOL_NAMES } from "../../src/task/tool-names.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

const setup = () => {
  const ctx = createTestContext({
    query: createScriptedQuery(),
    steering: true,
    cosSend: true,
  });
  const { db, chats, tasks, environments, queue, chatService, context, wiki } =
    ctx;
  const environment = (name: string) =>
    unwrap(environments.createEnvironment({ name, directories: ["/tmp"] }));
  const [a, b] = [environment("仕事"), environment("個人")];
  const { id } = unwrap(
    chats.openCos({ id: cosChatId(a.id), environmentId: a.id, cwd: "/tmp" }),
  );
  const task = unwrap(tasks.createTask({ name: "認証", environmentId: a.id }));
  const other = unwrap(
    tasks.createTask({ name: "非公開", environmentId: b.id }),
  );
  const worker = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const hidden = unwrap(chats.createChat({ taskId: other.id, cwd: "/tmp" }));
  /** CoS の会話に質問を足す（回答は始めない）。user なら画面から送ったもの。 */
  const ask = (user: boolean): TurnOrigin => {
    const questionId = crypto.randomUUID();
    unwrap(
      chats.saveMessage(id, {
        id: questionId,
        role: "user",
        parts: [
          ...(user ? [{ type: "data-sender", data: { by: "user" } }] : []),
          { type: "text", text: "お願い" },
        ],
      }),
    );
    return { questionId, mixed: () => false };
  };
  const autoStarted: (boolean | undefined)[] = [];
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
  const deps = {
    tasks,
    environments,
    wiki,
    tags: createTagRepository(db),
    submit,
    resumeQueues: () => [],
    requestAutoStart: (
      _task: unknown,
      options?: { startWork?: boolean | undefined },
    ) => {
      autoStarted.push(options?.startWork);
      return undefined;
    },
  };
  const using = (turn: TurnOrigin | undefined) => {
    const tools = createCosTools(db, id, deps, turn);
    return async (name: string, args: Record<string, unknown>) => {
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw Error(name);
      const { content, isError } = await tool.run(args);
      return { text: content[0]?.text ?? "", isError: isError === true };
    };
  };
  return {
    ...ctx,
    client: createRouterClient(router, { context }),
    env: a,
    otherEnv: b,
    id,
    task,
    other,
    worker,
    hidden,
    ask,
    using,
    submit,
    autoStarted,
    deps,
    call: using(ask(true)),
    current: () => unwrap(tasks.getTask(task.id)),
  };
};
const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};
const writes = (task_id: string, chat_id: string) =>
  [
    ["update_task", { task_id, status: "done" }],
    ["update_tasks", { tasks: [{ task_id, status: "done" }] }],
    ["snooze_task", { task_id, until: "2099-01-01T00:00:00+09:00" }],
    ["archive_task", { task_id }],
    ["delete_task", { task_id }],
    ["add_link", { task_id, url: "https://example.com" }],
    ["update_link", { task_id, id: "x", label: "x" }],
    ["remove_link", { task_id, id: "x" }],
    ["add_checklist_items", { task_id, items: ["x"] }],
    ["update_checklist_item", { task_id, id: "x", done: true }],
    ["remove_checklist_item", { task_id, id: "x" }],
    ["send_to_thread", { chat_id, prompt: "マージする" }],
  ] as [string, Record<string, unknown>][];

test("同じ環境のタスクを作成・変更・スヌーズ・アーカイブ・削除し、リンクとチェック項目を操作できる", async () => {
  const { call, tasks, task, env, current, autoStarted } = setup();
  const ok = async (name: string, args: Record<string, unknown>) => {
    const result = await call(name, args);
    expect(result, `${name}: ${result.text}`).toMatchObject({ isError: false });
    return result.text;
  };
  const task_id = task.id;
  await ok("update_task", {
    task_id,
    name: "認証の移行",
    status: "in_progress",
    description: "説明",
    progress_note: "メモ",
    due_date: "2027-01-31",
  });
  expect(current()).toMatchObject({
    name: "認証の移行",
    status: "in_progress",
    description: "説明",
    progressNote: "メモ",
    dueDate: "2027-01-31",
  });
  await ok("add_link", { task_id, url: "https://example.com/a", label: "A" });
  await ok("add_checklist_items", { task_id, items: ["確認", "不要"] });
  // 変更・削除に使う id は cos_tasks で分かる
  const detail = JSON.parse(await ok("cos_tasks", { task_id }));
  expect(detail).toMatchObject({ due: "2027-01-31", snoozed_until: null });
  await ok("update_link", { task_id, id: detail.links[0].id, label: "B" });
  expect(unwrap(tasks.listLinks(task_id))[0]?.label).toBe("B");
  await ok("remove_link", { task_id, id: detail.links[0].id });
  expect(unwrap(tasks.listLinks(task_id))).toEqual([]);
  await ok("update_checklist_item", {
    task_id,
    id: detail.checklist[0].id,
    done: true,
  });
  await ok("remove_checklist_item", { task_id, id: detail.checklist[1].id });
  expect(unwrap(tasks.listChecklistItems(task_id))).toMatchObject([
    { body: "確認", done: true },
  ]);
  await ok("snooze_task", { task_id, until: "2099-01-01T00:00:00+09:00" });
  expect(current().status).toBe("on_hold");
  await ok("snooze_task", { task_id, cancel: true });
  await ok("archive_task", { task_id });
  expect(current().archivedAt).not.toBeNull();
  await ok("archive_task", { task_id, archived: false });
  expect(current().archivedAt).toBeNull();

  // 作成先は CoS の環境に固定し、作業は始めない
  await ok("create_task", { name: "新規" });
  await ok("create_tasks", { tasks: [{ name: "一括1" }, { name: "一括2" }] });
  const made = unwrap(tasks.listTasks()).filter((t) =>
    ["新規", "一括1", "一括2"].includes(t.name),
  );
  expect(made.map((t) => t.environmentId)).toEqual([env.id, env.id, env.id]);
  expect(autoStarted).toEqual([false, false, false]);
  await ok("update_tasks", {
    tasks: made.map((t) => ({ task_id: t.id, status: "done" })),
  });
  await ok("delete_task", { task_id: made[0]?.id });
  expect(unwrap(tasks.listTasks())).toHaveLength(4);
});

test("別の環境のタスクと会話は、存在しないものと同じ返事で断り、何も変えない", async () => {
  const { call, tasks, task, other, hidden, env, otherEnv, db, current } =
    setup();
  const before = unwrap(tasks.getTask(other.id));
  const foreign = writes(other.id, hidden.id);
  const absent = writes("no-such-task", "no-such-chat");
  for (const [i, [name, args]] of foreign.entries()) {
    const refused = await call(name, args);
    const [, missing] = absent[i] ?? [];
    expect(refused.isError, name).toBe(true);
    expect(refused).toEqual(await call(name, missing ?? {}));
    expect(refused.text).not.toContain("非公開");
  }
  // 1 件でも別の環境が混ざれば、一括の変更は全体を断る
  const mixed = await call("update_tasks", {
    tasks: [
      { task_id: task.id, status: "done" },
      { task_id: other.id, status: "done" },
    ],
  });
  expect(mixed.isError).toBe(true);
  expect(current().status).toBe("not_started");
  // 環境を移す・別の環境に作る指定は受け付けない
  for (const [name, args] of [
    ["update_task", { task_id: task.id, environment_id: otherEnv.id }],
    ["create_task", { name: "越境", environment_id: otherEnv.id }],
    ["create_task", { name: "越境", directory: "/tmp" }],
  ] as const)
    expect((await call(name, args)).isError).toBe(true);
  expect(current().environmentId).toBe(env.id);
  expect(unwrap(tasks.listTasks())).toHaveLength(2);
  // 読み取りも同じ
  const read = await call("cos_tasks", { chat_id: hidden.id });
  expect(read).toEqual(await call("cos_tasks", { chat_id: "no-such-chat" }));
  expect(
    (await call("cos_tasks", { task_id: task.id, chat_id: hidden.id })).isError,
  ).toBe(true);
  expect(unwrap(tasks.getTask(other.id))).toEqual(before);
  expect(db.select().from(queuedMessages).all()).toEqual([]);
});

test("利用者以外が始めた回答では、読み取りと提案だけができる", async () => {
  const { using, ask, id, db, task, worker, current, tasks } = setup();
  const gate = createCosToolGate(db);
  const user = ask(true);
  const steered = { ...user, mixed: () => true };
  for (const turn of [ask(false), undefined, steered]) {
    const call = using(turn);
    for (const [name, args] of [
      ...writes(task.id, worker.id),
      ["create_task", { name: "勝手な起票" }],
      ["create_tasks", { tasks: [{ name: "勝手な起票" }] }],
    ] as [string, Record<string, unknown>][]) {
      const refused = await call(name, args);
      expect(refused.isError, name).toBe(true);
      expect(refused.text).toContain("利用者が画面から送ったメッセージ");
      // 実行できないものの承認は求めない
      expect(gate({ chatId: id, turn }, `mcp__task__${name}`, args)).toBe(
        refused.text,
      );
    }
    expect((await call("cos_tasks", {})).isError).toBe(false);
    expect(
      (
        await call("propose_work", {
          title: "提案",
          prompt: "調査",
          background: "背景",
          sources: "出典",
          completion: "完了",
          exclusions: "対象外",
          task_id: task.id,
        })
      ).isError,
    ).toBe(false);
  }
  expect(current().status).toBe("not_started");
  expect(unwrap(tasks.listTasks())).toHaveLength(2);
  // 別の会話の質問の id を使っても通らない
  expect(
    gate({ chatId: worker.id, turn: user }, "mcp__task__update_task", {}),
  ).toBeUndefined();
  const foreign = using({ questionId: "他の質問", mixed: () => false });
  expect(
    (await foreign("update_task", { task_id: task.id, status: "done" }))
      .isError,
  ).toBe(true);
});

test("担当に送ると CoS からの印が付き、生成中は予約になり、cos_tasks から追える", async () => {
  const { call, chats, db, id, worker, task } = setup();
  const self = await call("send_to_thread", { chat_id: id, prompt: "自分" });
  expect(self).toEqual({ text: "自分の会話には送れません。", isError: true });
  db.update(chatTable)
    .set({ status: "awaiting_approval" })
    .where(eq(chatTable.id, worker.id))
    .run();
  const sent = await call("send_to_thread", {
    chat_id: worker.id,
    prompt: "マージしてください",
  });
  expect(JSON.parse(sent.text)).toMatchObject({
    chat_id: worker.id,
    queued: true,
    message: expect.stringContaining("承認・回答の代わりにはなりません"),
  });
  const row = db.select().from(queuedMessages).get();
  expect(senderOf(row?.parts ?? [])).toEqual({ by: "cos", chatId: id });
  const detail = JSON.parse(
    (await call("cos_tasks", { task_id: task.id })).text,
  );
  expect(detail.threads[0].sent_by_cos).toMatchObject([
    { state: "予約中", text: "マージしてください" },
  ]);
  // 送られたあとも、差し込まれたあとも追える
  db.delete(queuedMessages).run();
  unwrap(
    chats.saveMessage(worker.id, {
      id: "sent",
      role: "user",
      parts: row?.parts ?? [],
    }),
  );
  unwrap(
    chats.saveMessage(worker.id, {
      id: "steered",
      role: "assistant",
      parts: [
        {
          type: "data-steer",
          data: { id: "s", text: "追加", sender: { by: "cos", chatId: id } },
        },
        { type: "text", text: "了解" },
      ],
    }),
  );
  const read = JSON.parse(
    (await call("cos_tasks", { chat_id: worker.id })).text,
  );
  expect(read.sent_by_cos).toMatchObject([
    { state: "送信済み", text: "追加" },
    { state: "送信済み", text: "マージしてください" },
  ]);
});

test("受け付けたあとで担当の環境が変わったら送らない", () => {
  const { submit, tasks, task, worker, otherEnv, id } = setup();
  const request = {
    thread_id: worker.groupId,
    chat_id: worker.id,
    prompt: "連絡",
    cos_chat_id: id,
  };
  expect(submit(request)).toMatchObject({ queued: true });
  unwrap(tasks.setEnvironment(task.id, otherEnv.id));
  expect(submit(request)).toHaveProperty("error");
  expect(submit({ ...request, cos_chat_id: worker.id })).toHaveProperty(
    "error",
  );
});

test("担当の回答は、切れていると分かり、全文を続けて読める", async () => {
  const { call, chats, worker, task } = setup();
  const answer = `${"あ".repeat(12_500)}マージしてよいですか？`;
  for (const [role, text] of [
    ["user", "進めて"],
    ["assistant", "途中経過"],
    ["assistant", answer],
  ] as const)
    unwrap(
      chats.saveMessage(worker.id, {
        id: crypto.randomUUID(),
        role,
        parts: [{ type: "text", text }],
      }),
    );
  const detail = JSON.parse(
    (await call("cos_tasks", { task_id: task.id })).text,
  );
  expect(detail.threads[0]).toMatchObject({ answer_truncated: true });
  let text = "";
  let offset: number | undefined = 0;
  while (offset !== undefined) {
    const page = JSON.parse(
      (await call("cos_tasks", { chat_id: worker.id, offset })).text,
    );
    expect(page.question).toBe("進めて");
    text += page.answer;
    offset = page.next_offset;
  }
  expect(text).toBe(`途中経過\n\n${answer}`);
});

test("画面から送った質問だけに印を付け、ルーティンと別の会話の AI からの質問には付けない", async () => {
  const s = setup();
  const { db, id, client, submit, registry, tasks, task } = s;
  const questions = () =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, id))
      .orderBy(asc(messages.seq))
      .all()
      .filter((m) => m.role === "user")
      // setup で足した質問を除く
      .slice(1);
  const text = (value: string) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text: value }],
  });
  const operate = `CoSの操作テスト ${JSON.stringify([["update_task", { task_id: task.id, status: "done" }]])}`;
  const idle = () => until(() => registry.get(id) === undefined);

  // 別の会話の AI からの send_to_thread。承認を求めずに断る
  submit({ thread_id: id, chat_id: id, prompt: operate });
  s.context.queueDispatcher.dispatch(id);
  await until(() => questions().length === 1);
  await idle();
  expect(isSentByUser(questions().at(-1)?.parts ?? [])).toBe(false);

  // CoS に直接届くルーティン
  const routines = createRoutineRepository(db);
  const at = Date.now();
  const routine = unwrap(
    routines.create(
      {
        name: "朝の報告",
        prompt: operate,
        frequency: "daily",
        localStart: "2026-01-01T09:00",
        timeZone: "Asia/Tokyo",
        environmentId: s.env.id,
        model: "default",
        targetChatId: id,
      },
      at,
    ),
  );
  const scheduler = createRoutineScheduler({
    repository: routines,
    chats: s.chats,
    chatService: s.chatService,
    environments: s.environments,
    cwd: "/tmp",
    queue: s.queue,
    dispatch: (chatId) => s.context.queueDispatcher.dispatch(chatId),
  });
  unwrap(scheduler.runNow(routine.id));
  await until(() => questions().length === 2);
  await idle();
  expect(isSentByUser(questions().at(-1)?.parts ?? [])).toBe(false);
  expect(unwrap(tasks.getTask(task.id)).status).toBe("not_started");
  const denied = db
    .select()
    .from(messages)
    .where(eq(messages.chatId, id))
    .all()
    .filter((m) => m.role === "assistant");
  expect(JSON.stringify(denied)).toContain("利用者が画面から送ったメッセージ");
  expect(JSON.stringify(denied)).not.toContain("data-approval");

  // 画面からの送信。普通のスレッドと同じく、承認を待ってから変える
  await client.queue.add({ chatId: id, message: text(operate) });
  await until(() => s.approvals.pendingFor(id).length === 1);
  expect(isSentByUser(questions().at(-1)?.parts ?? [])).toBe(true);
  expect(unwrap(tasks.getTask(task.id)).status).toBe("not_started");
  const approvalId = s.approvals.pendingFor(id)[0]?.approvalId ?? "";
  unwrap(s.approvals.respond({ chatId: id, approvalId, behavior: "allow" }));
  await until(() => unwrap(tasks.getTask(task.id)).status === "done");
  await idle();

  // chat.send・sendNow・編集も画面からの送信
  for await (const _ of await client.chat.send({
    chatId: id,
    message: text("CoSの操作テスト []"),
  })) {
  }
  await idle();
  expect(isSentByUser(questions().at(-1)?.parts ?? [])).toBe(true);
  await client.queue.sendNow({
    chatId: id,
    message: text("CoSの操作テスト []"),
  });
  await until(() => questions().length === 5);
  await idle();
  expect(isSentByUser(questions().at(-1)?.parts ?? [])).toBe(true);
  // 普通のスレッドの質問には、何も足さない
  await client.queue.add({ chatId: s.worker.id, message: text("質問") });
  await until(() =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, s.worker.id))
      .all()
      .some((m) => m.role === "user" && m.parts.length === 1),
  );
});

test("予約のマージは、利用者以外が送ったものが混ざれば利用者の質問とみなさない", () => {
  const text = (value: string) => ({ type: "text", text: value });
  const user = [{ type: "data-sender", data: { by: "user" } }, text("A")];
  const cos = [
    { type: "data-sender", data: { by: "cos", chatId: "cos-1" } },
    text("B"),
  ];
  expect(isSentByUser(unwrap(mergeQueuedParts([user, user])))).toBe(true);
  expect(isSentByUser(unwrap(mergeQueuedParts([user, [text("C")]])))).toBe(
    false,
  );
  expect(senderOf(unwrap(mergeQueuedParts([user, cos])))).toEqual({
    by: "cos",
    chatId: "cos-1",
  });
  expect(isSentByUser([...user, ...cos])).toBe(false);
});

test("承認のカードに、送信先と対象のタスク名を出す", () => {
  const { chats, tasks, environments, db, id, worker, task } = setup();
  const detailOf = describeTaskToolApproval({
    chats,
    tasks,
    environments,
    cosDb: db,
  });
  expect(
    detailOf(
      TASK_TOOL_NAMES.sendToThread,
      { chat_id: worker.id, prompt: "マージする" },
      id,
    ),
  ).toBe("送信先: タスク「認証」の会話「新しいスレッド」\n本文: マージする");
  expect(
    detailOf(TASK_TOOL_NAMES.deleteTask, { task_id: task.id }, id),
  ).toContain("タスク「認証」");
  // 所属タスクを対象にする普通のスレッドの表示は変わらない
  expect(detailOf(TASK_TOOL_NAMES.deleteTask, {}, worker.id)).toBeUndefined();
});

test("常に読み込むのは、よく使う 4 つだけ", () => {
  const { db, id, deps } = setup();
  const tools = createCosTools(db, id, deps, undefined);
  expect(tools.filter((t) => t.alwaysLoad).map((t) => t.name)).toEqual([
    "cos_tasks",
    "propose_work",
    "update_task",
    "send_to_thread",
  ]);
  expect(tools.map((t) => t.name)).not.toContain("list_environments");
});

test("Codex などに渡す monet mcp でも、同じツールと同じ制限を使う", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "monet-cos-"));
  const dbPath = path.join(dir, "monet.sqlite");
  const { db, sqlite } = unwrap(openDatabase(dbPath));
  const environments = createEnvironmentRepository(db);
  const tasks = createTaskRepository(db);
  const chats = createChatRepository(db);
  createPreferencesRepository(db);
  const [a, b] = ["仕事", "個人"].map((name) =>
    unwrap(environments.createEnvironment({ name, directories: ["/tmp"] })),
  );
  if (!a || !b) throw Error();
  const { id } = unwrap(
    chats.openCos({ id: cosChatId(a.id), environmentId: a.id, cwd: "/tmp" }),
  );
  const task = unwrap(tasks.createTask({ name: "認証", environmentId: a.id }));
  const other = unwrap(
    tasks.createTask({ name: "非公開", environmentId: b.id }),
  );
  for (const [questionId, parts] of [
    [
      "from-user",
      [
        { type: "data-sender", data: { by: "user" } },
        { type: "text", text: "予約を再開して" },
      ],
    ],
    ["from-routine", [{ type: "text", text: "報告" }]],
  ] as const)
    unwrap(
      chats.saveMessage(id, {
        id: questionId,
        role: "user",
        parts: [...parts],
      }),
    );
  const connect = async (questionId?: string) => {
    const client = new Client({ name: "test", version: "1.0.0" });
    await client.connect(
      new StdioClientTransport(
        monetMcpServer(dbPath, {
          argv: [
            process.execPath,
            path.resolve(import.meta.dir, "../../src/binary.ts"),
          ],
          taskThreads: { chatId: id, origin: "", questionId },
        }),
      ),
    );
    return client;
  };
  const clients = await Promise.all([
    connect("from-user"),
    connect("from-routine"),
    connect(),
  ]);
  const [user, routine, unknown] = clients;
  try {
    const { tools } = await user.listTools();
    expect(tools.map((t) => t.name)).toEqual(
      createCosTools(db, id, setup().deps, undefined).map((t) => t.name),
    );
    const update = (client: Client, task_id: string) =>
      client.callTool({
        name: "update_task",
        arguments: { task_id, status: "done" },
      });
    expect((await update(routine, task.id)).isError).toBe(true);
    expect((await update(unknown, task.id)).isError).toBe(true);
    expect((await update(user, other.id)).isError).toBe(true);
    expect(unwrap(tasks.getTask(task.id)).status).toBe("not_started");
    expect((await update(user, task.id)).isError).not.toBe(true);
    expect(unwrap(tasks.getTask(task.id)).status).toBe("done");

    // 読み取りは、どの質問からの回答でも使え、絞り込みとまとめた取得も同じ環境に限る
    const read = async (args: Record<string, unknown>) => {
      const { content } = await routine.callTool({
        name: "cos_tasks",
        arguments: args,
      });
      return JSON.parse((content as { text: string }[])[0]?.text ?? "");
    };
    expect((await read({ status: ["done"] })).tasks).toMatchObject([
      { task_id: task.id, status: "done" },
    ]);
    expect((await read({ status: ["unfinished"] })).tasks).toEqual([]);
    expect(await read({ task_ids: [task.id, other.id] })).toMatchObject({
      tasks: [{ task_id: task.id, name: "認証" }],
      not_found: [other.id],
    });

    // 予約の再開は、質問の id を付けて本体に頼む。利用者の質問でなければ頼まない
    const worker = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
    const requests: unknown[] = [];
    const timer = setInterval(
      () =>
        pollThreadRequests(
          db,
          () => ({ error: "送信ではない" }),
          (request) => {
            requests.push(request);
            return [{ chat_id: worker.id, result: "resumed", message: "" }];
          },
        ),
      50,
    );
    try {
      const queues = [{ chat_id: worker.id, revision: "r" }];
      const resume = (client: Client) =>
        client.callTool({
          name: "resume_queues",
          arguments: { queues, quote: "再開して" },
        });
      expect((await resume(routine)).isError).toBe(true);
      expect((await resume(unknown)).isError).toBe(true);
      expect((await resume(user)).isError).not.toBe(true);
      expect(requests).toEqual([
        { cos_chat_id: id, question_id: "from-user", resume_queues: queues },
      ]);
    } finally {
      clearInterval(timer);
    }
  } finally {
    await Promise.all(clients.map((client) => client.close()));
    sqlite.close();
    rmSync(dir, { recursive: true });
  }
});

test("cos_tasks は、今のタグ・画面と同じ順のチェック項目・アーカイブ済みのタスクを返す", async () => {
  const { call, db, tasks, task, other } = setup();
  const tags = createTagRepository(db);
  const tag = unwrap(tags.createTag({ title: "採用", description: "" }));
  unwrap(tags.setTaskTags(task.id, [tag.id]));
  await call("add_checklist_items", {
    task_id: task.id,
    items: ["一", "二", "三"],
  });
  const [a, b, c] = unwrap(tasks.listChecklistItems(task.id)).map(
    (item) => item.id,
  );
  unwrap(tasks.reorderChecklistItems(task.id, [c ?? "", a ?? "", b ?? ""]));
  const read = async (args: Record<string, unknown>) =>
    JSON.parse((await call("cos_tasks", args)).text);
  const detail = await read({ task_id: task.id });
  expect(detail.tags).toEqual(["採用"]);
  expect(detail.checklist.map((item: { body: string }) => item.body)).toEqual([
    "三",
    "一",
    "二",
  ]);
  for (const { id } of [task, other]) unwrap(tasks.setArchived(id, true));
  expect((await read({ archived: true })).archived_tasks).toMatchObject([
    { task_id: task.id },
  ]);
  await call("archive_task", { task_id: task.id, archived: false });
  expect((await read({ archived: true })).archived_tasks).toEqual([]);
});

test("担当が次の回答を生成している間も、前の回答の全文を読める", async () => {
  const { call, chats, worker } = setup();
  for (const [role, text] of [
    ["user", "進めて"],
    ["assistant", "マージしてよいですか？"],
    // 本文の無いまま終わった質問があっても、その前まで遡る
    ["user", "失敗した質問"],
    ["user", "お願いします"],
  ] as const)
    unwrap(
      chats.saveMessage(worker.id, {
        id: crypto.randomUUID(),
        role,
        parts: [{ type: "text", text }],
      }),
    );
  expect(
    JSON.parse((await call("cos_tasks", { chat_id: worker.id })).text),
  ).toMatchObject({
    question: "進めて",
    answer: "マージしてよいですか？",
    unanswered_question: "お願いします",
  });
});

test("予約したあとでタスクが別の環境へ移ったら、利用者が選ぶまで送らない", async () => {
  const s = setup();
  const { submit, db, worker, client, queue } = s;
  submit({
    thread_id: worker.groupId,
    chat_id: worker.id,
    prompt: "CoSの操作テスト []",
    cos_chat_id: s.id,
  });
  unwrap(s.tasks.setEnvironment(s.task.id, s.otherEnv.id));
  const sent = () =>
    db.select().from(messages).where(eq(messages.chatId, worker.id)).all();
  expect(s.context.queueDispatcher.dispatch(worker.id)).toBe(false);
  expect(unwrap(queue.isPaused(worker.id))).toBe(true);
  expect(sent()).toEqual([]);
  // 「再開」を押したときに生成中でも、選んだことを覚えておき、あとで送る
  const { registry } = s;
  const get = registry.get.bind(registry);
  registry.get = () => ({}) as ReturnType<typeof get>;
  await client.queue.resume({ chatId: worker.id });
  expect(sent()).toEqual([]);
  registry.get = get;
  s.context.queueDispatcher.dispatchAll();
  await until(() => sent().length === 2);
});

test("利用者が予約の本文を書き換えたら、CoS からの印を外す", async () => {
  const { submit, worker, client, queue, id } = setup();
  submit({
    thread_id: worker.groupId,
    chat_id: worker.id,
    prompt: "連絡",
    cos_chat_id: id,
  });
  const item = unwrap(queue.list(worker.id))[0];
  await client.queue.update({ id: item?.id ?? "", text: "書き換え" });
  expect(unwrap(queue.list(worker.id))[0]?.parts).toEqual([
    { type: "text", text: "書き換え" },
  ]);
});
