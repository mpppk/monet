import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  appState,
  type ChatStatus,
  chats as chatTable,
  type TaskStatus,
} from "../../src/db/schema.ts";
import { cosTools, scopeSchema } from "../../src/task/cos-delegations.ts";
import { createReplyInbox } from "../../src/task/reply-inbox.ts";
import { createTestContext } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>): T {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

const question = (text: string) => ({
  question: text,
  options: [],
  header: "",
  multiSelect: false,
});

function setup() {
  const ctx = createTestContext();
  const { db, chats, tasks, queue, environments } = ctx;
  const environment = (name: string) =>
    unwrap(environments.createEnvironment({ name, directories: ["/tmp"] })).id;
  const env = environment("仕事");
  const otherEnv = environment("個人");
  const { id } = unwrap(
    chats.openCos({ id: cosChatId(env), environmentId: env, cwd: "/tmp" }),
  );
  const tools = cosTools(db, id);
  type Input = Parameters<typeof tools.inspect>[0];
  const raw = (input: Input) => tools.inspect(scopeSchema.parse(input));
  const read = async (input: Input = {}) => {
    const { content, isError } = await raw(input);
    if (isError) throw Error(content[0]?.text);
    return JSON.parse(content[0]?.text ?? "");
  };
  const refuse = async (input: Input) => {
    const { content, isError } = await raw(input);
    expect(isError).toBe(true);
    return content[0]?.text ?? "";
  };
  const task = (
    name: string,
    status: TaskStatus = "in_progress",
    environmentId = env,
  ) => {
    const created = unwrap(tasks.createTask({ name, environmentId }));
    unwrap(tasks.updateProgress(created.id, { status }));
    return created.id;
  };
  const say = (
    chatId: string,
    role: "user" | "assistant",
    text: string,
    metadata?: object,
    messageId: string = crypto.randomUUID(),
  ) => {
    unwrap(
      chats.saveMessage(chatId, {
        id: messageId,
        role,
        parts: [{ type: "text", text }],
        ...(metadata ? { metadata } : {}),
      }),
    );
    return messageId;
  };
  const worker = (taskId: string, status: ChatStatus = "idle") => {
    const chat = unwrap(chats.createChat({ taskId, cwd: "/tmp" }));
    if (status !== "idle") unwrap(chats.setStatus(chat.id, status));
    return chat.id;
  };
  const enqueue = (chatId: string, text: string) =>
    unwrap(
      queue.add({
        id: crypto.randomUUID(),
        chatId,
        parts: [{ type: "text", text }],
      }),
    );
  const approvals = new Map<string, { approvalId: string; tool: string }>();
  const inbox = createReplyInbox(db, {
    pendingFor: (chatId) => {
      const found = approvals.get(chatId);
      return found
        ? [
            {
              approvalId: found.approvalId,
              chatId,
              toolName: found.tool,
              input: { questions: [question("どちらにしますか？")] },
            } as never,
          ]
        : [];
    },
  });
  return {
    ...ctx,
    env,
    otherEnv,
    id,
    read,
    refuse,
    task,
    say,
    worker,
    enqueue,
    approvals,
    inbox,
  };
}

test("一覧で、担当の稼働状態・承認待ち・回答待ち・予約・最後の回答を、タスクの状態と分けて返す", async () => {
  const s = setup();
  const make = (name: string, chat?: ChatStatus, status?: TaskStatus) => {
    const taskId = s.task(name, status);
    return { taskId, chatId: s.worker(taskId, chat) };
  };
  const finished = make("回答終了");
  s.say(finished.chatId, "user", "調べて");
  s.say(finished.chatId, "assistant", "長い本文。".repeat(500), {
    summary: "調査を終えた",
  });
  const running = make("稼働中", "running");
  s.say(running.chatId, "assistant", `前の回答\n\n${"あ".repeat(500)}`);
  s.say(running.chatId, "user", "続けて");
  const approval = make("承認", "awaiting_approval");
  s.approvals.set(approval.chatId, { approvalId: "a1", tool: "Bash" });
  s.inbox.sync(approval.chatId);
  const asking = make("質問ツール", "awaiting_approval");
  s.approvals.set(asking.chatId, { approvalId: "a2", tool: "AskUserQuestion" });
  s.inbox.sync(asking.chatId);
  const asked = make("本文で質問");
  const message = s.say(asked.chatId, "assistant", "いつにしますか？");
  s.inbox.register(asked.chatId, message, [
    question("いつにしますか？"),
    question("だれに送りますか？"),
  ]);
  const queued = make("予約");
  s.say(queued.chatId, "assistant", "済み");
  s.enqueue(queued.chatId, "次");
  s.enqueue(queued.chatId, "その次");
  unwrap(s.queue.setPaused(queued.chatId, true));
  const failed = make("失敗", "error");
  const stopped = make("未回答");
  s.say(stopped.chatId, "user", "お願い");
  const aborted = make("中断");
  s.say(aborted.chatId, "assistant", "途中", { aborted: true });
  const fresh = make("未開始");
  const none = s.task("担当なし", "not_started");

  const listed = await s.read();
  const of = (taskId: string) =>
    listed.tasks.find((t: { task_id: string }) => t.task_id === taskId);
  const state = (x: { taskId: string }) => of(x.taskId).workers[0].state;
  expect(of(finished.taskId)).toEqual({
    task_id: finished.taskId,
    name: "回答終了",
    status: "in_progress",
    workers: [
      {
        chat_id: finished.chatId,
        state: "回答終了",
        last_answer: "調査を終えた",
      },
    ],
  });
  expect(state(running)).toBe("稼働中");
  expect(of(running.taskId).workers[0].last_answer).toHaveLength(100);
  expect(of(running.taskId).workers[0].last_answer).toStartWith("前の回答 あ");
  expect(state(approval)).toBe("承認待ち");
  expect(of(asking.taskId).workers[0]).toMatchObject({
    state: "利用者の回答待ち",
    open_questions: 1,
  });
  expect(of(asked.taskId).workers[0]).toMatchObject({
    state: "利用者の回答待ち",
    open_questions: 2,
  });
  expect(of(queued.taskId).workers[0]).toMatchObject({
    state: "回答終了",
    queued: 2,
    queue_paused: true,
  });
  expect(state(failed)).toBe("エラーで停止");
  expect(state(stopped)).toBe("未回答で停止");
  expect(state(aborted)).toBe("回答を中断");
  expect(state(fresh)).toBe("未開始");
  expect(of(none)).toEqual({
    task_id: none,
    name: "担当なし",
    status: "not_started",
  });
  // 再開に使う版は、これまでどおり queues で返す
  expect(listed.queues).toMatchObject([
    { chat_id: queued.chatId, paused: true, pending: 2 },
  ]);
  expect(listed.queues[0].revision).toBeString();
});

test("答え終えた質問は回答待ちにせず、一覧を読んでも確認事項の記録を書き換えない", async () => {
  const s = setup();
  const taskId = s.task("質問");
  const chatId = s.worker(taskId);
  const message = s.say(chatId, "assistant", "いつ？");
  s.inbox.register(chatId, message, [question("いつ？")]);
  const stored = () => JSON.stringify(s.db.select().from(appState).all());
  const worker = async () => (await s.read()).tasks[0].workers[0];
  const before = stored();
  expect((await worker()).state).toBe("利用者の回答待ち");
  // ダイアログからの部分回答では、残りの質問を消さない
  s.say(chatId, "user", "一部", undefined, "clarification:1");
  expect((await worker()).open_questions).toBe(1);
  // 返信が予約で待っている間は、利用者の番ではない
  s.enqueue(chatId, "明日");
  expect(await worker()).not.toHaveProperty("open_questions");
  for (const row of unwrap(s.queue.list(chatId)))
    unwrap(s.queue.remove(row.id));
  s.say(chatId, "user", "明日");
  s.say(chatId, "assistant", "了解");
  expect(await worker()).toEqual({
    chat_id: chatId,
    state: "回答終了",
    last_answer: "了解",
  });
  expect(stored()).toBe(before);
});

test("monet の記録が会話の末尾に付いても、最後の発言と回答で状態を判定する", async () => {
  const s = setup();
  const answered = s.worker(s.task("中断"));
  s.say(answered, "assistant", "途中まで", { aborted: true });
  const unanswered = s.worker(s.task("未回答"));
  s.say(unanswered, "user", "お願い");
  for (const chatId of [answered, unanswered])
    for (const type of [
      "data-thread-note",
      "data-branch-summary",
      "data-merge-receipt",
    ])
      unwrap(
        s.chats.saveMessage(chatId, {
          id: crypto.randomUUID(),
          role: "assistant",
          parts: [{ type, data: {} }],
        }),
      );
  const { tasks } = await s.read();
  const of = (chatId: string) =>
    tasks
      .flatMap((t: { workers: { chat_id: string }[] }) => t.workers)
      .find((w: { chat_id: string }) => w.chat_id === chatId);
  expect(of(answered)).toMatchObject({
    state: "回答を中断",
    last_answer: "途中まで",
  });
  expect(of(unanswered)).toEqual({
    chat_id: unanswered,
    state: "未回答で停止",
  });
});

test("未回答の質問が残っていても、エラーで止まったことを示す", async () => {
  const s = setup();
  const chatId = s.worker(s.task("失敗"));
  const message = s.say(chatId, "assistant", "いつ？");
  s.inbox.register(chatId, message, [question("いつ？")]);
  unwrap(s.chats.setStatus(chatId, "error"));
  expect((await s.read()).tasks[0].workers[0]).toMatchObject({
    state: "エラーで停止",
    open_questions: 1,
  });
});

test("担当が多いタスクは、対応が要る会話を先に上限まで返し、残りを件数で示す", async () => {
  const s = setup();
  const taskId = s.task("多い");
  const waiting = s.worker(taskId, "awaiting_approval");
  s.db
    .update(chatTable)
    .set({ updatedAt: new Date(0) })
    .where(eq(chatTable.id, waiting))
    .run();
  for (let i = 0; i < 5; i++) s.worker(taskId, "running");
  s.worker(taskId);
  const [row] = (await s.read()).tasks;
  expect(row.workers).toHaveLength(3);
  expect(row.workers[0].chat_id).toBe(waiting);
  expect(row.omitted_workers).toBe(4);
});

test("状態で絞り込み、全体の件数も返す。アーカイブ済みの一覧にも使える", async () => {
  const s = setup();
  const statuses = [
    "not_started",
    "in_progress",
    "needs_review",
    "on_hold",
    "done",
  ] as const;
  for (const status of statuses) s.task(status, status);
  s.task("非公開", "in_progress", s.otherEnv);
  const names = async (input: Parameters<typeof s.read>[0]) =>
    (await s.read(input)).tasks.map((t: { name: string }) => t.name).sort();
  expect(await names({})).toEqual([...statuses].sort());
  expect(await names({ status: ["in_progress"] })).toEqual(["in_progress"]);
  expect(await names({ status: ["in_progress", "needs_review"] })).toEqual([
    "in_progress",
    "needs_review",
  ]);
  expect(await names({ status: ["unfinished"] })).toEqual(
    statuses.filter((x) => x !== "done").sort(),
  );
  expect((await s.read({ status: ["done"] })).status_counts).toEqual(
    Object.fromEntries(statuses.map((x) => [x, 1])),
  );
  for (const status of ["done", "on_hold"] as const)
    unwrap(s.tasks.setArchived(s.task(`旧${status}`, status), true));
  expect(
    (await s.read({ archived: true, status: ["done"] })).archived_tasks,
  ).toMatchObject([{ name: "旧done" }]);
  expect(scopeSchema.safeParse({ status: ["完了"] }).success).toBe(false);
});

test("件数が多くても名前と状態はすべて返し、担当の状況は対応が要るものを優先する", async () => {
  const s = setup();
  const old = s.task("古い完了だが承認待ち", "done");
  s.worker(old, "awaiting_approval");
  for (let i = 0; i < 60; i++) s.worker(s.task(`完了${i}`, "done"));
  const { tasks } = await s.read();
  expect(tasks).toHaveLength(61);
  expect(
    tasks.filter((t: { details_omitted?: true }) => t.details_omitted),
  ).toHaveLength(11);
  expect(tasks.filter((t: { workers?: unknown }) => t.workers)).toHaveLength(
    50,
  );
  expect(
    tasks.find((t: { task_id: string }) => t.task_id === old).workers[0].state,
  ).toBe("承認待ち");
});

test("task_ids で詳細をまとめて返し、別環境・存在しない・アーカイブ済みの ID を区別しない", async () => {
  const s = setup();
  const a = s.task("A");
  const b = s.task("B", "done");
  const hidden = s.task("非公開", "in_progress", s.otherEnv);
  const archived = s.task("旧");
  unwrap(s.tasks.setArchived(archived, true));
  const chatId = s.worker(a);
  s.say(chatId, "assistant", "回".repeat(5000));
  s.enqueue(chatId, "次");
  unwrap(
    s.tasks.createLink({
      taskId: a,
      url: "https://example.com/a",
      label: null,
    }),
  );
  const result = await s.read({
    task_ids: [a, hidden, b, "none", a, archived],
  });
  expect(result.tasks.map((t: { task_id: string }) => t.task_id)).toEqual([
    a,
    b,
  ]);
  expect(result.not_found).toEqual([hidden, "none", archived]);
  expect(JSON.stringify(result)).not.toContain("非公開");
  expect(result.tasks[0]).toMatchObject({
    name: "A",
    status: "in_progress",
    links: [{ url: "https://example.com/a" }],
    threads: [
      { chat_id: chatId, answer_truncated: true, queue: { pending: 1 } },
    ],
  });
  expect(result.tasks[0].threads[0].answer).toHaveLength(300);
  // 見つからないものだけなら、単件と同じ断り方にする
  const refusal = await s.refuse({ task_id: hidden });
  for (const id of [hidden, "none", archived])
    expect(await s.refuse({ task_ids: [id] })).toBe(refusal);
  // 単件は、空の項目も含めた従来の形のまま
  const single = await s.read({ task_id: a });
  expect(Object.keys(single)).toEqual([
    "name",
    "status",
    "description",
    "progress",
    "due",
    "snoozed_until",
    "now",
    "tags",
    "links",
    "checklist",
    "delegations",
    "threads",
  ]);
  expect(single.threads[0].answer).toHaveLength(800);
  expect(single.threads[0].queue.items).toEqual([{ text: "次" }]);
  expect((await s.read({ chat_id: chatId })).answer).toHaveLength(5000);
});

test("まとめた詳細が長いときは残りの ID を返し、続けて指定するとすべて読める", async () => {
  const s = setup();
  const ids = Array.from({ length: 20 }, (_, i) => {
    const taskId = s.task(`長い${i}`);
    unwrap(s.tasks.updateDescription(taskId, "説".repeat(3000)));
    for (let n = 0; n < 5; n++)
      s.say(s.worker(taskId), "assistant", "答".repeat(900));
    return taskId;
  });
  const seen: string[] = [];
  let rest: string[] | undefined = ids;
  let calls = 0;
  while (rest) {
    const result: {
      tasks: { task_id: string; description: string }[];
      remaining_task_ids?: string[];
    } = await s.read({ task_ids: rest });
    expect(JSON.stringify(result).length).toBeLessThan(22_000);
    expect(result.tasks[0]).toMatchObject({ description_truncated: true });
    seen.push(...result.tasks.map((t) => t.task_id));
    rest = result.remaining_task_ids;
    expect(++calls).toBeLessThan(20);
  }
  expect(seen).toEqual(ids);
  expect(scopeSchema.safeParse({ task_ids: [...ids, "x"] }).success).toBe(
    false,
  );
});

test("絞り込み・一括取得を、ほかの読み方と一緒に指定したら断る", async () => {
  const s = setup();
  const id = s.task("A");
  const chatId = s.worker(id);
  for (const input of [
    { task_ids: [id], task_id: id },
    { task_ids: [id], chat_id: chatId },
    { task_ids: [id], proposal_id: "p" },
    { task_ids: [id], status: ["done"] },
    { status: ["done"], task_id: id },
  ] as Parameters<typeof s.refuse>[0][])
    expect(await s.refuse(input)).toContain("どちらか一方だけ");
});
