import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { and, asc, eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { withSender } from "../../src/chat/message-sender.ts";
import {
  ANSWER_UNSAVED_MESSAGE,
  type AnswerSaveFailure,
  saveAnswer,
} from "../../src/chat/save-answer.ts";
import { TASK_EVENT_TITLE, threadNoteOf } from "../../src/chat/thread-note.ts";
import { DatabaseError } from "../../src/db/chat-repository.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  cosDelegations,
  messages,
  queuedMessages,
} from "../../src/db/schema.ts";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import { createCosDelegations } from "../../src/task/cos-delegations.ts";
import { createCosTools } from "../../src/task/cos-tools.ts";
import { appendThreadNote } from "../../src/task/thread-notes.ts";
import { createTestContext } from "../helpers/context.ts";
import { loadFixture } from "../provider/fake-query.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
const ASK = "認証の調査を始めてほしいです";
const lines = await loadFixture("text-partial");
const cleanups: (() => void)[] = [];
const warn = spyOn(console, "warn").mockImplementation(() => {});
beforeEach(() => warn.mockClear());
afterAll(() => warn.mockRestore());
afterEach(async () => {
  // 終わった直後の後始末（予約の送信など）が、閉じた DB に触らないようにする
  await Bun.sleep(20);
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const deferred = () => {
  let open = () => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { open, wait };
};

/** 一時ファイルの DB に CoS の会話を作り、回答の終わりを gate で止められるようにする。 */
const setup = (
  delays: { answer: number[]; mark: number[] } = {
    answer: [20, 20],
    mark: [20, 20, 20, 20, 20],
  },
  /** 差し込みを使うか。accepted なら、AI が差し込みを読んだところまで進める。 */
  steering: false | "pending" | "accepted" = false,
) => {
  const dir = mkdtempSync(path.join(tmpdir(), "monet-unsaved-"));
  const databasePath = path.join(dir, "db.sqlite");
  const gate = { ...deferred(), fail: false, at: 2 };
  const inserted = deferred();
  const query = ((params: Parameters<QueryFunction>[0]) =>
    (async function* () {
      if (steering !== false && typeof params.prompt !== "string") {
        const prompt = params.prompt[Symbol.asyncIterator]();
        const initial = await prompt.next();
        // 最初の質問を読み始めた知らせのあとから、差し込めるようになる
        yield {
          type: "command_lifecycle",
          state: "started",
          command_uuid: initial.value?.uuid,
        };
        const message = await prompt.next();
        if (steering === "accepted")
          yield {
            type: "command_lifecycle",
            state: "started",
            command_uuid: message.value?.uuid,
          };
        inserted.open();
      }
      for (const [index, line] of lines.entries()) {
        if (index === gate.at) {
          await gate.wait;
          if (gate.fail) throw new Error("模擬の失敗");
        }
        await Promise.resolve();
        yield line;
      }
    })()) as unknown as QueryFunction;
  const finished: string[] = [];
  const ctx = createTestContext({
    query,
    databasePath,
    saveRetryDelays: delays,
    steering: steering !== false,
    onStreamError: () => {},
    onAnswerSaved: ({ messageId }) => finished.push(messageId),
  });
  const { db, chats, tasks, environments, context } = ctx;
  const sqlite = (db as unknown as { $client: Database }).$client;
  // ロック中の待ちで、テストが長くならないようにする
  sqlite.exec("PRAGMA busy_timeout = 10;");
  const env = unwrap(
    environments.createEnvironment({ name: "仕事", directories: ["/tmp"] }),
  );
  const { id } = unwrap(
    chats.openCos({
      id: cosChatId(env.id),
      environmentId: env.id,
      cwd: "/tmp",
    }),
  );
  const task = unwrap(
    tasks.createTask({ name: "認証", environmentId: env.id }),
  );
  const target = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const started: string[] = [];
  const service = createCosDelegations(db, tasks, ((input: {
    title?: string;
  }) => {
    started.push(input.title ?? "");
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
  auto.saveSettings(env.id, {
    limit: 4,
    worktree: false,
    start: "requested",
    events: false,
  });
  const other = new Database(databasePath);
  other.exec("PRAGMA busy_timeout = 1000;");
  const lock = () => other.exec("BEGIN IMMEDIATE");
  const unlock = () => {
    if (other.inTransaction) other.exec("ROLLBACK");
  };
  cleanups.push(() => {
    unlock();
    other.close();
    sqlite.close();
    rmSync(dir, { recursive: true, force: true });
  });
  /** 質問を送り、その回答の途中で開始を登録する。 */
  const ask = async (questionId: string = crypto.randomUUID()) => {
    const runner = unwrap(
      ctx.chatService.send({
        chatId: id,
        message: {
          id: questionId,
          role: "user",
          parts: withSender([{ type: "text", text: ASK }], { by: "user" }),
        },
      }),
    );
    const tool = createCosTools(db, id, undefined, {
      questionId,
      mixed: () => false,
    }).find(({ name }) => name === "propose_work");
    const result = await tool?.run({
      title: "認証調査",
      prompt: "移行案を比較",
      background: "移行予定",
      sources: "議事録",
      completion: "比較表",
      exclusions: "マージ",
      task_id: task.id,
      start_quote: "調査を始めてほしい",
    });
    expect(result?.isError).not.toBe(true);
    return { runner, questionId };
  };
  const reserve = (text: string) =>
    unwrap(
      ctx.queue.add({
        id: crypto.randomUUID(),
        chatId: id,
        parts: withSender([{ type: "text", text }], { by: "user" }),
      }),
    );
  return {
    ...ctx,
    id,
    gate,
    inserted: inserted.wait,
    auto,
    started,
    finished,
    lock,
    unlock,
    ask,
    reserve,
    databasePath,
    sqlite,
    note: () =>
      unwrap(
        appendThreadNote(db, id, {
          kind: "note",
          title: TASK_EVENT_TITLE,
          entries: [{ key: "k", text: "別の担当の状態の変更" }],
          createdAt: new Date().toISOString(),
        }),
      ),
    status: () => unwrap(chats.getChatRow(id)).status,
    held: () => db.select().from(cosDelegations).get()?.proposal.startHeld,
    questions: () =>
      db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, id), eq(messages.role, "user")))
        .orderBy(asc(messages.seq))
        .all(),
    answers: () =>
      db
        .select()
        .from(messages)
        .where(and(eq(messages.chatId, id), eq(messages.role, "assistant")))
        .all()
        .filter(({ parts }) => threadNoteOf(parts) === undefined),
    reserved: () => db.select().from(queuedMessages).all().length,
    paused: () => unwrap(ctx.queue.isPaused(id)),
  };
};
const failureOf = (question: { metadata: unknown } | undefined) =>
  (question?.metadata as { answerSaveFailure?: AnswerSaveFailure } | null)
    ?.answerSaveFailure;
const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

test("別のプロセスが短くロックしている間は、空くのを待って保存する", async () => {
  const s = setup();
  s.sqlite.exec("PRAGMA busy_timeout = 5000;");
  const child = Bun.spawn(
    [
      process.execPath,
      path.join(import.meta.dir, "../helpers/lock-db.ts"),
      s.databasePath,
      "300",
    ],
    { stdout: "pipe" },
  );
  await child.stdout.getReader().read();
  const saved = s.chats.saveMessage(s.id, {
    id: "a1",
    role: "assistant",
    parts: [{ type: "text", text: "回答" }],
  });
  expect(Result.isSuccess(saved)).toBe(true);
  expect(await child.exited).toBe(0);
  expect(s.answers()).toHaveLength(1);
});

for (const events of ["なし", "回答の途中", "回答のあと"] as const)
  test(`短い競合はやり直して 1 件だけ保存し、開始も 1 回だけ（イベント: ${events}）`, async () => {
    const s = setup({ answer: [20, 200, 200], mark: [] });
    const { runner } = await s.ask();
    if (events === "回答の途中") s.note();
    s.reserve("次の質問");
    s.lock();
    s.gate.open();
    // やり直している間は生成中のままで、開始も予約も進めない
    await Bun.sleep(100);
    s.unlock();
    expect(s.status()).toBe("running");
    await s.auto.poll();
    expect(s.started).toEqual([]);
    expect(s.reserved()).toBe(1);
    await runner.done;
    expect(s.answers()).toHaveLength(1);
    if (events === "回答のあと") s.note();
    await until(() => s.reserved() === 0);
    await until(() => s.answers().length === 2);
    await s.auto.poll();
    await s.auto.poll();
    expect(s.started).toEqual(["認証調査"]);
    expect(s.held()).toBeUndefined();
    expect(s.questions().map(failureOf)).toEqual([undefined, undefined]);
  });

test("競合が続いたら、本文を含めずに記録し、開始も予約の送信も進めない", async () => {
  const s = setup();
  const { runner, questionId } = await s.ask();
  s.reserve("次の質問");
  s.lock();
  s.gate.open();
  await runner.done;
  // 記録もできない間は生成中のまま
  expect(s.status()).toBe("running");
  await Bun.sleep(5);
  s.unlock();
  await until(() => s.status() === "error");
  const [question] = s.questions();
  expect(failureOf(question)).toMatchObject({
    code: "SQLITE_BUSY",
    attempts: 3,
    durationMs: expect.any(Number),
    answerId: expect.any(String),
  });
  const logged = warn.mock.calls.find(([text]) =>
    String(text).includes("回答を保存できませんでした"),
  );
  expect(logged?.[1]).toMatchObject({
    chatId: s.id,
    code: "SQLITE_BUSY",
    answerId: failureOf(question)?.answerId,
  });
  const answer = runner
    .snapshot()
    .flatMap((chunk) => (chunk.type === "text-delta" ? [chunk.delta] : []))
    .join("");
  expect(answer.length).toBeGreaterThan(0);
  expect(JSON.stringify([warn.mock.calls, failureOf(question)])).not.toContain(
    answer,
  );
  expect(runner.snapshot().at(-1)).toEqual({
    type: "error",
    errorText: ANSWER_UNSAVED_MESSAGE,
  });
  s.context.queueDispatcher.dispatchAll();
  await s.auto.poll();
  await s.auto.poll();
  expect(s.started).toEqual([]);
  expect(s.finished).toEqual([]);
  expect(s.held()).toBe("登録した回答を保存できなかったため");
  expect(s.reserved()).toBe(1);
  expect(s.paused()).toBe(true);
  expect(s.answers()).toHaveLength(0);

  // 再起動しても、理由は変わらない
  s.auto.recover();
  expect(s.held()).toBe("登録した回答を保存できなかったため");

  // やり直したら記録は消え、予約は利用者が再開すると進む
  const again = unwrap(s.chatService.regenerate(s.id));
  await again.done;
  expect(s.questions()[0]?.id).toBe(questionId);
  expect(failureOf(s.questions()[0])).toBeUndefined();
  expect(s.answers()).toHaveLength(1);
  expect(s.reserved()).toBe(1);
  s.context.queueDispatcher.resume(s.id);
  await until(() => s.reserved() === 0);
});

test("「すぐに送る」で止めた回答を保存できなければ、予約を送らずに止める", async () => {
  const s = setup();
  // 本文が流れ始めてから止める
  s.gate.at = lines.length - 2;
  const { runner } = await s.ask();
  await until(() =>
    runner.snapshot().some(({ type }) => type === "text-delta"),
  );
  const item = s.reserve("すぐに送る質問");
  s.lock();
  s.context.queueDispatcher.sendNow(s.id, item.id);
  s.gate.open();
  await runner.done;
  s.unlock();
  await until(() => s.status() === "error");
  s.context.queueDispatcher.dispatchAll();
  expect(s.reserved()).toBe(1);
  expect(s.paused()).toBe(true);
});

for (const end of ["停止", "生成エラー", "再起動"] as const)
  test(`${end}では、これまでどおり「最後まで終わらなかった」として確認待ちに戻す`, async () => {
    const s = setup();
    s.gate.fail = end === "生成エラー";
    const { runner } = await s.ask();
    if (end === "再起動") s.auto.recover();
    if (end === "停止") runner.stop();
    s.gate.open();
    await runner.done;
    await s.auto.poll();
    expect(s.started).toEqual([]);
    expect(s.held()).toBe("登録した回答が最後まで終わらなかったため");
  });

test("競合のほかのエラーはやり直さず、コードだけを返す", async () => {
  let calls = 0;
  const failure = await saveAnswer("a1", () => {
    calls++;
    return Result.fail(
      new DatabaseError({
        cause: Object.assign(new Error("秘密の本文 constraint failed"), {
          code: "SQLITE_CONSTRAINT_FOREIGNKEY",
        }),
      }),
    );
  }, [1, 1]);
  expect(calls).toBe(1);
  expect(failure).toMatchObject({
    answerId: "a1",
    code: "SQLITE_CONSTRAINT_FOREIGNKEY",
    attempts: 1,
  });
  expect(JSON.stringify(failure)).not.toContain("秘密");
});

test("保存をやり直している間に止めたら、止めた回答として保存し、開始も予約も進めない", async () => {
  const s = setup({ answer: [20, 200, 200], mark: [] });
  const { runner } = await s.ask();
  s.reserve("次の質問");
  s.lock();
  s.gate.open();
  await Bun.sleep(100);
  expect(s.chatService.stop(s.id)).toBe(true);
  s.unlock();
  await runner.done;
  await until(() => s.paused());
  await s.auto.poll();
  expect(s.answers()).toHaveLength(1);
  expect(s.answers()[0]?.metadata).toMatchObject({ aborted: true });
  expect(s.finished).toEqual([]);
  expect(s.started).toEqual([]);
  expect(s.held()).toBe("登録した回答が最後まで終わらなかったため");
  expect(s.reserved()).toBe(1);
});

test("ほかの会話の終わりをきっかけに、保存できなかった会話の予約を送らない", async () => {
  const s = setup();
  const { runner } = await s.ask();
  s.reserve("次の質問");
  s.lock();
  s.gate.open();
  // 生成の終わりと同時に、ほかの会話が終わって全体の予約を送ろうとする
  runner.onFinish(() => {
    s.unlock();
    s.context.queueDispatcher.dispatchAll();
  });
  await runner.done;
  expect(s.reserved()).toBe(1);
  await until(() => s.paused());
  await until(() => s.status() === "error");
  s.context.queueDispatcher.dispatchAll();
  expect(s.reserved()).toBe(1);
});

test("予約が無いまま保存に失敗した会話でも、次に送った質問のあとの予約は進む", async () => {
  const s = setup();
  const { runner } = await s.ask();
  s.lock();
  s.gate.open();
  await runner.done;
  s.unlock();
  await until(() => s.status() === "error");
  const next = unwrap(
    s.chatService.send({
      chatId: s.id,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: withSender([{ type: "text", text: "次" }], { by: "user" }),
      },
    }),
  );
  s.reserve("予約");
  await next.done;
  await until(() => s.reserved() === 0);
  expect(s.questions()).toHaveLength(3);
});

test("記録のやり直しは、間隔が尽きても記録できるまで続ける", async () => {
  const s = setup({ answer: [], mark: [5] });
  const client = createRouterClient(router, { context: s.context });
  const active = async () => (await client.queue.list({ chatId: s.id })).active;
  const { runner } = await s.ask();
  expect(await active()).toBe(true);
  s.lock();
  s.gate.open();
  await runner.done;
  await Bun.sleep(100);
  expect(s.status()).toBe("running");
  // 画面には、次の生成が始まったと伝えない（画面にだけ残る回答を、読み直して消させない。#1339）
  expect(await active()).toBe(false);
  s.unlock();
  await until(() => s.status() === "error");
  expect(failureOf(s.questions()[0])?.code).toBe("SQLITE_BUSY");
});

test.each([
  ["pending", "pending"],
  ["accepted", "held"],
] as const)(
  "差し込んだ予約（%s）は、状態も保存できなければ、ロックが空いてから %s に戻す",
  async (steering, expected) => {
    const s = setup({ answer: [], mark: [5] }, steering);
    const { runner } = await s.ask();
    const item = s.reserve("差し込み");
    const statusOf = () => s.db.select().from(queuedMessages).get()?.status;
    await until(() => s.chatService.canSteer(s.id));
    expect(unwrap(s.chatService.steer(item.id))).toBe(true);
    await s.inserted;
    s.lock();
    s.gate.open();
    await runner.done;
    // ロックが空くまでは、戻せていない
    expect(statusOf()).toBe("sending");
    s.unlock();
    await until(() => s.status() === "error");
    expect(statusOf()).toBe(expected);
    await until(() => s.paused());
    s.context.queueDispatcher.dispatchAll();
    expect(s.reserved()).toBe(1);
  },
);
