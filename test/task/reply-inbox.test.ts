import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { ApprovalData } from "../../src/chat/approval-broker.ts";
import { createClarificationQuestionExtractor } from "../../src/chat/clarification-questions.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import { chats, messages, tasks } from "../../src/db/schema.ts";
import { answerReply } from "../../src/task/reply-answer.ts";
import { createReplyInbox } from "../../src/task/reply-inbox.ts";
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
  inbox.register(id, "1", await extract(history.chat, history.messages, "1"));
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
