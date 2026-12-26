import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { ApprovalData } from "../../src/chat/approval-broker.ts";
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
  const add = (seq: number, role: "assistant" | "user") =>
    ctx.db
      .insert(messages)
      .values({
        seq,
        id: String(seq),
        role,
        chatId: chat.id,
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

test("別環境・送信待ちの回答を拒み、元の質問を付けて1回だけ予約する", () => {
  const { ctx, id, create, a, b } = setup();
  const replyInbox = create();
  replyInbox.register(id, "1", questions);
  const context = { ...ctx.context, replyInbox };
  ok(ctx.queue.setPaused(id, true));
  const input = {
    id: a,
    chatId: id,
    number: 1,
    messageId: "1",
    answers: ["来週"],
  };
  expect(answerReply(context, { ...input, id: b })).toBeTruthy();
  expect(answerReply(context, { ...input, messageId: "0" })).toBeTruthy();
  expect(answerReply(context, input)).toBeNull();
  expect(answerReply(context, input)).toBeTruthy();
  const queued = ok(ctx.queue.list(id));
  expect(queued).toHaveLength(1);
  expect(queued[0]?.parts).toEqual([
    { type: "text", text: "1. いつ移行しますか？\n   回答：来週" },
  ]);
});
test("ツール承認を通常回答で処理しない", () => {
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
  expect(
    answerReply(
      { ...ctx.context, replyInbox },
      {
        id: a,
        chatId: id,
        number: 1,
        messageId: "1",
        approvalId: "tool",
        answers: ["許可"],
      },
    ),
  ).toBeTruthy();
  expect(ok(ctx.queue.list(id))).toHaveLength(0);
});
