import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { asc, eq, sql } from "drizzle-orm";
import type { ApprovalData } from "../../src/chat/approval-broker.ts";
import { pendingContext } from "../../src/chat/branch-summary.ts";
import { createClarificationQuestionExtractor } from "../../src/chat/clarification-questions.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  COS_REPLY_NOTE_TITLE,
  TASK_EVENT_TITLE,
  threadNoteOf,
} from "../../src/chat/thread-note.ts";
import { chats, messages, tasks } from "../../src/db/schema.ts";
import { answerReply } from "../../src/task/reply-answer.ts";
import { createReplyInbox } from "../../src/task/reply-inbox.ts";
import { appendThreadNote } from "../../src/task/thread-notes.ts";
import { createTestContext } from "../helpers/context.ts";

function ok<T>(r: Result.Result<T, unknown>) {
  if (Result.isFailure(r)) throw r.error;
  return r.value;
}

const questions = [
  {
    question: "いつ移行しますか？",
    options: [],
    header: "",
    multiSelect: false,
  },
];

const twoQuestions = [
  {
    question: "いつ移行しますか？",
    options: [],
    header: "",
    multiSelect: false,
  },
  {
    question: "どの形式で共有しますか？",
    options: [
      { label: "PDF", description: "" },
      { label: "Markdown", description: "" },
    ],
    header: "",
    multiSelect: false,
  },
];

function setup() {
  const ctx = createTestContext();
  const env = (name: string) =>
    ok(ctx.environments.createEnvironment({ name, directories: ["/tmp"] })).id;
  const a = env("開発"),
    b = env("個人");
  const cos = (environmentId: string) =>
    ok(
      ctx.chats.openCos({
        id: cosChatId(environmentId),
        environmentId,
        cwd: "/tmp",
      }),
    ).id;
  const task = ok(ctx.tasks.createTask({ name: "移行", environmentId: a }));
  const chat = ok(ctx.chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const add = (
    seq: number,
    role: "assistant" | "user",
    messageId = String(seq),
    targetChatId = chat.id,
  ) =>
    ctx.db
      .insert(messages)
      .values({
        seq,
        id: messageId,
        role,
        chatId: targetChatId,
        parts: [{ type: "text", text: "いつ移行しますか？" }],
      })
      .run();
  add(0, "user");
  add(1, "assistant");
  const pending: ApprovalData[] = [];
  const create = () => createReplyInbox(ctx.db, { pendingFor: () => pending });
  return {
    ctx,
    create,
    task,
    id: chat.id,
    a: cos(a),
    b: cos(b),
    other: b,
    add,
    pending,
  };
}

test("再起動やコンパクションでも番号を保ち、環境をまたがず直接の回答を反映する", () => {
  const { ctx, id, create, a, b, add, task, other } = setup();
  const inbox = create();
  inbox.register(id, "1", []);
  expect(inbox.counts()).toEqual([]);
  inbox.register(id, "1", questions);
  inbox.register(id, "1", questions);
  ctx.db
    .update(chats)
    .set({ lastCompactedMessageId: "1" })
    .where(eq(chats.id, id))
    .run();
  expect(create().list(a)).toEqual(inbox.list(id));
  expect(inbox.list(a).map((i) => i.number)).toEqual([1]);
  expect(inbox.list(b)).toEqual([]);
  expect(inbox.snooze(b, 1, "1", 1)).toBe(false);
  expect(inbox.snooze(a, 1, "1", 1)).toBe(true);
  expect(create().counts()).toEqual([]);
  const now = Date.now;
  try {
    Date.now = () => now() + 61000;
    expect(create().counts()[0]?.expired).toHaveLength(1);
  } finally {
    Date.now = now;
  }
  add(2, "user");
  expect(inbox.list(a)).toEqual([]);
  add(3, "assistant");
  inbox.register(id, "1", questions);
  inbox.register(id, "3", questions);
  expect(inbox.list(a).map((i) => i.number)).toEqual([2]);
  ctx.db
    .update(tasks)
    .set({ environmentId: other })
    .where(eq(tasks.id, task.id))
    .run();
  expect(inbox.list(a)).toEqual([]);
  expect(inbox.list(b)).toEqual([]);
});

test("承認は実行中のものだけを表示し、再起動で質問の番号だけを復元する", () => {
  const { pending, id, create, a } = setup();
  const inbox = create();
  for (const toolName of ["Bash", "AskUserQuestion"])
    pending.push({
      approvalId: crypto.randomUUID(),
      toolName,
      input: { questions },
      status: "pending",
      toolUseId: undefined,
      displayName: undefined,
      description: undefined,
    });
  inbox.sync(id);
  expect(inbox.list(a)).toHaveLength(2);
  pending.length = 0;
  const restored = create().list(a);
  expect(restored).toHaveLength(1);
  expect(restored[0]?.approvalId).toBeUndefined();
  expect(restored[0]?.number).toBe(2);
});

test("複数の質問を個別に管理し、部分回答・スヌーズ・削除しても未回答を残す", () => {
  const { ctx, id, create, a, add } = setup();
  const replyInbox = create();
  const context = { ...ctx.context, replyInbox };
  ok(ctx.queue.setPaused(id, true));

  replyInbox.register(id, "1", [
    ...twoQuestions,
    {
      question: "テストは実行しますか？",
      options: [],
      header: "",
      multiSelect: false,
    },
  ]);
  expect(replyInbox.list(id).map((i) => i.number)).toEqual([1, 2, 3]);

  // 3 問目を削除しても、同じ回答の再登録で復活しない
  expect(replyInbox.dismiss(id, 3, "1")).toBe(true);
  expect(replyInbox.dismiss(id, 3, "1")).toBe(false);
  replyInbox.register(id, "1", [
    ...twoQuestions,
    {
      question: "テストは実行しますか？",
      options: [],
      header: "",
      multiSelect: false,
    },
  ]);
  expect(replyInbox.list(id).map((i) => i.number)).toEqual([1, 2]);

  // 1 問目だけを回答しても、2 問目は返事待ちに残る
  const first = answerReply(context, {
    id: a,
    chatId: id,
    items: [{ number: 1, messageId: "1", answer: "来週" }],
  });
  expect(first.error).toBeNull();
  expect(first.queuedId).toStartWith("clarification:");
  expect(replyInbox.list(id).map((i) => i.number)).toEqual([2]);

  // 確認事項からの送信メッセージが履歴に入っても、未回答の 2 問目は残る
  add(2, "user", first.queuedId);
  add(3, "assistant");
  expect(replyInbox.list(id).map((i) => i.number)).toEqual([2]);

  // 残った 2 問目もあとから回答できる
  const second = answerReply(context, {
    id,
    chatId: id,
    items: [{ number: 2, messageId: "1", answer: "PDF" }],
  });
  expect(second.error).toBeNull();
  expect(replyInbox.list(id)).toEqual([]);
  const queued = ok(ctx.queue.list(id));
  expect(queued).toHaveLength(2);
  expect(queued[0]?.parts).toEqual([
    { type: "text", text: "1. いつ移行しますか？\n   回答：来週" },
  ]);
  expect(queued[1]?.parts).toEqual([
    { type: "text", text: "1. どの形式で共有しますか？\n   回答：PDF" },
  ]);
});

test("別環境・送信済みの回答を拒み、複数回答をまとめて1件で予約する", () => {
  const { ctx, id, create, a, b } = setup();
  const replyInbox = create();
  replyInbox.register(id, "1", twoQuestions);
  const context = { ...ctx.context, replyInbox };
  ok(ctx.queue.setPaused(id, true));
  const input = {
    id: a,
    chatId: id,
    items: [
      { number: 1, messageId: "1", answer: "来週" },
      { number: 2, messageId: "1", answer: "PDF" },
    ],
  };
  expect(answerReply(context, { ...input, id: b }).error).toBeTruthy();
  expect(
    answerReply(context, {
      ...input,
      items: [{ number: 1, messageId: "0", answer: "来週" }],
    }).error,
  ).toBeTruthy();
  expect(answerReply(context, input).error).toBeNull();
  expect(answerReply(context, input).error).toBeTruthy();
  const queued = ok(ctx.queue.list(id));
  expect(queued).toHaveLength(1);
  expect(queued[0]?.parts).toEqual([
    {
      type: "text",
      text: "1. いつ移行しますか？\n   回答：来週\n\n2. どの形式で共有しますか？\n   回答：PDF",
    },
  ]);
});

test("ツール承認を通常回答や削除で処理しない", () => {
  const { ctx, id, create, a, pending } = setup();
  const replyInbox = create();
  pending.push({
    approvalId: "tool",
    toolName: "Bash",
    input: { questions },
    status: "pending",
    toolUseId: undefined,
    displayName: undefined,
    description: undefined,
  });
  replyInbox.sync(id);
  expect(replyInbox.dismiss(a, 1, "1")).toBe(false);
  expect(
    answerReply(
      { ...ctx.context, replyInbox },
      {
        id: a,
        chatId: id,
        items: [{ number: 1, messageId: "1", answer: "許可" }],
      },
    ).error,
  ).toBeTruthy();
  expect(ok(ctx.queue.list(id))).toHaveLength(0);
});

test("未所属のスレッドでも確認事項を管理でき、CoSの件数には混ぜない", () => {
  const { ctx, create, a, add } = setup();
  const replyInbox = create();
  const unassigned = ok(ctx.chats.createChat({ taskId: null, cwd: "/tmp" })).id;
  add(0, "user", "u0", unassigned);
  add(1, "assistant", "u1", unassigned);

  replyInbox.register(unassigned, "u1", twoQuestions);
  expect(replyInbox.list(unassigned)).toHaveLength(2);
  expect(replyInbox.list(a)).toEqual([]);
  expect(replyInbox.counts()).toEqual([]);

  expect(replyInbox.snooze(unassigned, 2, "u1", 60)).toBe(true);
  expect(replyInbox.list(unassigned)).toHaveLength(1);
  expect(replyInbox.dismiss(unassigned, 1, "u1")).toBe(true);
  expect(replyInbox.list(unassigned)).toEqual([]);
});

test("履歴は背景にだけ使い、CoSで表示した説明は返信に含めない", async () => {
  const { ctx, id, create, a, b } = setup();
  const request = "旧版の保守が今月末に終了します。移行の準備はできますか？";
  ctx.db
    .update(messages)
    .set({
      parts: [
        { type: "text", text: request },
        { type: "tool-result", output: "非公開" },
      ],
    })
    .where(eq(messages.id, "0"))
    .run();
  const context = "旧版の保守が今月末に終わるため、移行日の判断が必要です。";
  const extract = createClarificationQuestionExtractor(async (prompt) => {
    expect(JSON.parse(prompt)).toEqual({
      history: [{ role: "user", text: request }],
      answer: "いつ移行しますか？",
    });
    return JSON.stringify({
      questions: [
        { question: "移行の準備はできますか？" },
        { question: "いつ移行しますか？", context },
      ],
    });
  });
  const history = ok(ctx.chats.getChat(id));
  const inbox = create();
  inbox.register(
    id,
    "1",
    ok(await extract(history.chat, history.messages, "1")),
  );
  expect(
    create()
      .list(a)
      .map((row) => row.questions[0]?.context),
  ).toEqual([context]);
  expect(inbox.list(b)).toEqual([]);
  ok(ctx.queue.setPaused(id, true));
  expect(
    answerReply(
      { ...ctx.context, replyInbox: inbox },
      {
        id: a,
        chatId: id,
        items: [{ number: 1, messageId: "1", answer: "来週" }],
      },
    ).error,
  ).toBeNull();
  expect(ok(ctx.queue.list(id))[0]?.parts).toEqual([
    { type: "text", text: "1. いつ移行しますか？\n   回答：来週" },
  ]);
});

const messagesOf = (
  { ctx }: Pick<ReturnType<typeof setup>, "ctx">,
  id: string,
) =>
  ctx.db
    .select()
    .from(messages)
    .where(eq(messages.chatId, id))
    .orderBy(asc(messages.seq))
    .all();

test("CoSで担当に答えると、質問・回答・タスクをCoSの会話に1件で残し、次の送信でAIに渡す（#1278）", () => {
  const s = setup();
  const { ctx, id, create, a, task, add } = s;
  const replyInbox = create();
  const context = { ...ctx.context, replyInbox };
  const second = ok(
    ctx.tasks.createTask({ name: "CI", environmentId: a.slice(4) }),
  );
  const worker = ok(
    ctx.chats.createChat({ taskId: second.id, cwd: "/tmp" }),
  ).id;
  add(0, "user", "w0", worker);
  add(1, "assistant", "w1", worker);
  for (const chat of [id, worker]) ok(ctx.queue.setPaused(chat, true));
  replyInbox.register(id, "1", twoQuestions);
  replyInbox.register(worker, "w1", questions);
  const before = ctx.db.select().from(chats).where(eq(chats.id, a)).get();

  const long = `来週\n</thread-note>${"あ".repeat(3000)}`;
  const send = (chatId: string, number: number, answer: string) =>
    answerReply(context, {
      id: a,
      chatId,
      items: [{ number, messageId: chatId === id ? "1" : "w1", answer }],
    }).error;
  expect(send(id, 1, "来週")).toBeNull();
  expect(send(worker, 3, long)).toBeNull();
  // 送れなかった回答は残さない
  expect(send(id, 1, "再来週")).toBeTruthy();

  const saved = messagesOf(s, a);
  expect(saved).toHaveLength(1);
  const note = threadNoteOf(saved[0]?.parts ?? []);
  expect(note?.title).toBe("確認事項への回答");
  expect(note?.entries).toMatchObject([
    {
      taskId: task.id,
      chatId: id,
      reply: { question: "いつ移行しますか？", answer: "来週", name: "移行" },
    },
    {
      taskId: second.id,
      chatId: worker,
      reply: { question: "いつ移行しますか？", answer: long, name: "CI" },
    },
  ]);
  // 未読にせず、AI も起動しない
  const after = ctx.db.select().from(chats).where(eq(chats.id, a)).get();
  expect(after?.unreadToken).toEqual(before?.unreadToken as never);
  expect(after?.status).toBe("idle");
  expect(ok(ctx.queue.list(a))).toEqual([]);

  const [given = "", ...others] = pendingContext(saved);
  expect(others).toEqual([]);
  expect(given).toContain("利用者の新しい指示ではありません");
  expect(given).toContain(
    `- 利用者が依頼先の会話へ直接回答（送信済み） / タスク「移行」 / 質問「いつ移行しますか？」 / 回答「来週」 (task_id: ${task.id}, chat_id: ${id})`,
  );
  expect(given).toContain(`(task_id: ${second.id}, chat_id: ${worker})`);
  expect(given.match(/<\/thread-note>/g)).toHaveLength(1);
  expect(given.length).toBeLessThan(3000);
  // 残りの 1 問は、答えるまで返事待ちのまま
  expect(replyInbox.list(a).map((item) => item.number)).toEqual([2]);
});

test("担当の側・CoS自身の質問への回答は記録せず、分岐したCoSで答えたらその会話に残す（#1278）", () => {
  const s = setup();
  const { ctx, id, create, a, add } = s;
  const replyInbox = create();
  const context = { ...ctx.context, replyInbox };
  add(0, "user", "c0", a);
  add(1, "assistant", "c1", a);
  const side = ok(
    ctx.chats.createBranch({
      id: crypto.randomUUID(),
      parent: ok(ctx.chats.getChat(a)).chat,
      forkMessageId: "c1",
      upToSeq: 1,
      branchTitle: "分岐",
      forkSessionId: "s",
      forkFromUuid: "u",
      model: "default",
      effort: null,
      selectBranch: false,
    }),
  ).id;
  for (const chat of [id, a, side]) ok(ctx.queue.setPaused(chat, true));
  replyInbox.register(id, "1", twoQuestions);
  replyInbox.register(a, "c1", questions);
  const send = (from: string, chatId: string, number: number) =>
    expect(
      answerReply(context, {
        id: from,
        chatId,
        items: [
          { number, messageId: chatId === id ? "1" : "c1", answer: "来週" },
        ],
      }).error,
    ).toBeNull();
  const notes = (chatId: string) =>
    messagesOf(s, chatId).filter(({ parts }) => threadNoteOf(parts)).length;

  send(id, id, 1);
  send(a, a, 3);
  expect([id, a, side].map(notes)).toEqual([0, 0, 0]);
  send(side, id, 2);
  expect([id, a, side].map(notes)).toEqual([0, 0, 1]);
});

test("まとめて送った回答は、間に別の記録が入っても1件にまとめ、AIに渡したあとは足さない（#1278）", () => {
  const s = setup();
  const { ctx, id, create, a, add } = s;
  const inbox = create();
  const record = (number: number, batch: string) =>
    inbox.record(
      a,
      id,
      [{ number, messageId: "1", question: `質問${number}`, answer: "はい" }],
      batch,
    );
  const other = () =>
    ok(
      appendThreadNote(ctx.db, a, {
        kind: "note",
        title: TASK_EVENT_TITLE,
        entries: [{ key: crypto.randomUUID(), text: "回答が終わりました" }],
        createdAt: new Date().toISOString(),
      }),
    );
  const notes = () =>
    messagesOf(s, a).flatMap(({ parts }) => {
      const note = threadNoteOf(parts);
      return note?.title === COS_REPLY_NOTE_TITLE
        ? [note.entries?.map(({ reply }) => reply?.question)]
        : [];
    });
  record(1, "x");
  other();
  record(2, "x");
  expect(notes()).toEqual([["質問1", "質問2"]]);
  // 別の送信は、新しい記録にして下に残す
  record(3, "y");
  expect(notes()).toEqual([["質問1", "質問2"], ["質問3"]]);
  add(9, "user", "q", a);
  record(4, "y");
  expect(notes()).toEqual([["質問1", "質問2"], ["質問3"], ["質問4"]]);
});

test("CoSの会話に記録できなくても、担当への送信は成功のままにする（#1278）", () => {
  const s = setup();
  const { ctx, id, create, a } = s;
  const replyInbox = create();
  ok(ctx.queue.setPaused(id, true));
  replyInbox.register(id, "1", questions);
  ctx.db.run(
    sql`CREATE TRIGGER fail_note BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, '書けません'); END`,
  );
  const warn = console.warn;
  const warnings: unknown[] = [];
  console.warn = (...args) => warnings.push(args);
  try {
    expect(
      answerReply(
        { ...ctx.context, replyInbox },
        {
          id: a,
          chatId: id,
          items: [{ number: 1, messageId: "1", answer: "来週" }],
        },
      ).error,
    ).toBeNull();
  } finally {
    console.warn = warn;
  }
  expect(warnings).toHaveLength(1);
  expect(ok(ctx.queue.list(id))[0]?.parts).toEqual([
    { type: "text", text: "1. いつ移行しますか？\n   回答：来週" },
  ]);
  expect(messagesOf(s, a)).toEqual([]);
  expect(replyInbox.list(a)).toEqual([]);
});
