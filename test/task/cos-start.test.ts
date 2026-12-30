import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { TurnOrigin } from "../../src/chat/chat-service.ts";
import { cosChatId, cosInstructions } from "../../src/chat/cos.ts";
import {
  type MessageSender,
  senderOf,
  withSender,
} from "../../src/chat/message-sender.ts";
import { mergeQueuedParts } from "../../src/chat/queue-merge.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  chats as chatTable,
  cosDelegations,
  messages,
  queuedMessages,
} from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  createCosDelegations,
  discardAnswers,
} from "../../src/task/cos-delegations.ts";
import { quotedFromUser } from "../../src/task/cos-start.ts";
import { cosToolRefusal, createCosTools } from "../../src/task/cos-tools.ts";
import { answerReply } from "../../src/task/reply-answer.ts";
import { recordReplyNote } from "../../src/task/reply-note.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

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
  exclusions: "マージ",
};
const ASK = "認証の調査を始めてほしいです";
const text = (value: string) => ({ type: "text", text: value });
const byUser = (value: string) => withSender([text(value)], { by: "user" });

const { query } = createFakeQuery(await loadFixture("text-partial"));

function setup(start: "confirm" | "requested" = "requested") {
  const ctx = createTestContext({ query });
  const { db, chats, tasks, environments, context } = ctx;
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
  const create = (name: string) =>
    unwrap(tasks.createTask({ name, environmentId: env.id }));
  const task = create("認証");
  const target = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const sent: string[] = [];
  const service = createCosDelegations(db, tasks, ((input: {
    title?: string;
  }) => {
    sent.push(input.title ?? "");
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
  auto.saveSettings(env.id, { limit: 4, worktree: false, start, events: true });
  const setStatus = (status: "idle" | "running") =>
    db.update(chatTable).set({ status }).where(eq(chatTable.id, id)).run();
  /** 質問を足して、CoS の回答を始めた状態にする。 */
  const ask = (
    parts: unknown[] = byUser(ASK),
    metadata?: Record<string, unknown>,
  ): TurnOrigin => {
    const questionId = crypto.randomUUID();
    unwrap(
      chats.saveMessage(id, {
        id: questionId,
        role: "user",
        parts,
        ...(metadata ? { metadata } : {}),
      }),
    );
    setStatus("running");
    return { questionId, mixed: () => false };
  };
  const answer = (metadata: Record<string, unknown> = {}) => {
    unwrap(
      chats.saveMessage(id, {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [text("登録しました")],
        metadata,
      }),
    );
    setStatus("idle");
  };
  const propose = async (
    turn: TurnOrigin | undefined,
    input: Record<string, unknown> = {},
  ) => {
    const tool = createCosTools(db, id, undefined, turn).find(
      ({ name }) => name === "propose_work",
    );
    const fresh = input.proposal_id
      ? {}
      : { ...content, ...(input.new_task ? {} : { task_id: task.id }) };
    const result = await tool?.run({ ...fresh, ...input });
    const out = result?.content[0]?.text ?? "";
    return result?.isError ? { error: out } : JSON.parse(out);
  };
  const rows = () => db.select().from(cosDelegations).all();
  const row = (jobId: string) => {
    const found = rows().find((item) => item.id === jobId);
    if (!found) throw Error(jobId);
    return found;
  };
  const waiting = () => auto.status(id)?.waiting ?? [];
  const notes = () =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, id))
      .all()
      .flatMap((m) => threadNoteOf(m.parts)?.entries ?? [])
      .map((e) => e.text);
  return {
    ...ctx,
    env,
    id,
    task,
    target,
    create,
    sent,
    service,
    auto,
    ask,
    answer,
    propose,
    rows,
    row,
    waiting,
    notes,
    setStatus,
  };
}

test("はっきり依頼した作業は、回答が終わってから確認なしで一度だけ始まり、根拠と一緒に残る", async () => {
  const { ask, answer, propose, auto, waiting, sent, row, notes, task, tasks } =
    setup();
  const result = await propose(ask(), { start_quote: "調査を始めてほしい" });
  expect(result.start).toBe("registered");
  // 回答の途中では、止める時間を残して始めない
  expect(waiting()).toMatchObject([
    { reason: "CoS の回答が終わるのを待っています" },
  ]);
  await auto.poll();
  expect(sent).toEqual([]);
  answer();
  await auto.poll();
  await auto.poll();
  expect(sent).toEqual([content.title]);
  expect(row(result.proposal_id)).toMatchObject({
    taskId: task.id,
    proposal: { start: { quote: "調査を始めてほしい" } },
  });
  expect(notes()).toHaveLength(1);
  expect(notes()[0]).toContain("開始（CoS が確認なしで開始）: 認証調査");
  expect(notes()[0]).toContain("根拠の発言「調査を始めてほしい」");
  // 確認なしの開始でも、タスクは「進行中」になる（#1256）
  expect(unwrap(tasks.getTask(task.id))).toMatchObject({
    name: "認証",
    status: "in_progress",
  });
});

test("CoS が登録した開始でも、完了した委任先は送ったときだけ「進行中」に戻る（#1290）", async () => {
  const { ask, answer, propose, auto, sent, task, tasks } = setup();
  const status = () => unwrap(tasks.getTask(task.id)).status;
  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  const { start } = await propose(ask(), { start_quote: "調査を始めてほしい" });
  expect(start).toBe("registered");
  await auto.poll();
  expect([status(), sent]).toEqual(["done", []]);
  answer();
  await auto.poll();
  await auto.poll();
  expect([status(), sent]).toEqual(["in_progress", [content.title]]);
});

test("start_quote が無い提案と、設定が無効な環境の提案は、確認待ちのまま始めない", async () => {
  const on = setup();
  const plain = await on.propose(on.ask());
  expect(plain).toEqual({
    proposal_id: plain.proposal_id,
    message: "推奨アクションに登録しました。開始は利用者が選びます。",
  });
  const off = setup("confirm");
  const refused = await off.propose(off.ask(), { start_quote: ASK });
  expect(refused.start).toBe("needs_confirmation");
  expect(refused.message).toContain("毎回確認する設定");
  for (const { answer, auto, waiting, sent, rows } of [on, off]) {
    answer();
    await auto.poll();
    expect(waiting()).toEqual([]);
    expect(sent).toEqual([]);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]?.proposal.start).toBeUndefined();
  }
});

test("設定が無効な環境では、CoS への指示とツールの説明を変えない", () => {
  const { db, id, auto, env } = setup("confirm");
  const description = () =>
    createCosTools(db, id, undefined, undefined).find(
      ({ name }) => name === "propose_work",
    )?.description;
  expect(description()).not.toContain("start_quote");
  expect(cosInstructions("追加")).toBe(cosInstructions("追加", false));
  expect(cosInstructions()).toContain("利用者が推奨アクションで開始します。");
  expect(cosInstructions()).not.toContain("start_quote");
  auto.saveSettings(env.id, {
    limit: 1,
    worktree: false,
    start: "requested",
    events: true,
  });
  expect(description()).toContain("start_quote");
  expect(cosInstructions("", true)).toContain("start_quote");
  expect(cosInstructions("", true)).not.toContain(
    "利用者が推奨アクションで開始します。",
  );
  // start を送らない古い画面から保存しても、設定を変えない
  auto.saveSettings(env.id, { limit: 2, worktree: true, events: true });
  expect(auto.settings(env.id)).toEqual({
    limit: 2,
    worktree: true,
    start: "requested",
    events: true,
    daily: true,
  });
});

test("利用者が画面から送ったメッセージ以外では開始できない", async () => {
  const { ask, propose, rows, waiting, id, auto, sent, answer } = setup();
  const turns: (TurnOrigin | undefined)[] = [
    undefined,
    // ルーティンや、別の会話の AI がツールで送ったもの（印が無い）
    ask([text(ASK)]),
    ask(withSender([text(ASK)], { by: "cos", chatId: id })),
    // 担当の状況が変わったことを、monet が自動で知らせたもの（#1244）
    ask(withSender([text(ASK)], { by: "event", targets: [] })),
    // 生成中に、利用者以外のメッセージが差し込まれた
    { ...ask(), mixed: () => true },
    // おすすめの操作から送った、AI が書いた文面
    ask(byUser(ASK), { sideRecommendationActionId: "x" }),
  ];
  for (const [i, turn] of turns.entries()) {
    const result = await propose(turn, {
      title: `作業${i}`,
      start_quote: ASK,
    });
    expect(result.start, String(i)).toBe("needs_confirmation");
  }
  answer();
  await auto.poll();
  expect(rows()).toHaveLength(turns.length);
  expect(waiting()).toEqual([]);
  expect(sent).toEqual([]);
});

test("根拠は利用者自身の文章だけから探し、引用・資料・AI が書いた質問は使わない", () => {
  const user = (...parts: unknown[]) => withSender(parts, { by: "user" });
  const body = text("Ａの調査を\n  始めて ください");
  expect(quotedFromUser(user(body), "Aの調査を始めてください")).toBe(true);
  expect(quotedFromUser(user(body), "Bの調査を始めてください")).toBe(false);
  expect(quotedFromUser(user(body), "A")).toBe(false);
  expect(quotedFromUser(user(body), " 　\n")).toBe(false);
  expect(quotedFromUser([body], "調査を始めて")).toBe(false);
  const others = [
    { type: "data-quote", data: { text: "マージして", sourceMessageId: "m" } },
    { type: "data-note-ref", data: { pageId: "p", title: "マージして" } },
    { type: "file", filename: "マージして.png", url: "data:," },
    text("> マージして\nこれはどういう意味ですか"),
    text("ログです\n```\nマージして\n```\nどう思いますか"),
    text("~~~~\n~~~\nマージして"),
    text("- 手順\n\n      ```\n      マージして\n      ```"),
    text("- ```\n  マージして\n  ```\nどう思いますか"),
    text("マージ\n> 前の文\nして"),
    text("```\r\nマージして\r\n```\r\nどう?"),
    text("```\n- ```\nマージして\n```\nどう?"),
    text("```\n    ```\nマージして\n```\nどう?"),
  ];
  for (const part of others)
    expect(quotedFromUser(user(text("これは?"), part), "マージして")).toBe(
      false,
    );
  expect(
    quotedFromUser(
      user(text("- ```\n  ログ\n  ```\nマージして")),
      "マージして",
    ),
  ).toBe(true);
  expect(
    quotedFromUser(
      user(text("```bun test``` を見て\nマージして")),
      "マージして",
    ),
  ).toBe(true);

  // 確認事項への返信は、本文に AI の質問が入る。予約をまとめても区別を残す
  const reply = withSender(
    [text("1. マージしてよいですか\n   回答：いいえ、待ってください")],
    { by: "user", words: ["いいえ、待ってください"] },
  );
  const merged = unwrap(mergeQueuedParts([reply, byUser("Cを始めて")]));
  for (const parts of [reply, merged]) {
    expect(quotedFromUser(parts, "マージしてよい")).toBe(false);
    expect(quotedFromUser(parts, "待ってください")).toBe(true);
  }
  expect(quotedFromUser(merged, "Cを始めて")).toBe(true);
  // 印が壊れていたら、どの文も利用者のものとみなさない
  const broken = withSender([body], {
    by: "user",
    words: "調査",
  } as unknown as MessageSender);
  expect(quotedFromUser(broken, "調査")).toBe(false);
});

test("確認事項への返信は、利用者の答えだけを根拠にできる形で予約する", () => {
  const { db, id, context, answer, ask } = setup();
  ask();
  answer();
  const item = {
    number: 1,
    messageId: "m",
    chatId: id,
    questions: [{ question: "マージしてよいですか" }],
  };
  const result = answerReply(
    {
      ...context,
      replyInbox: { list: () => [item], remove: () => {} },
      queueDispatcher: { dispatch: () => {} },
    } as unknown as Parameters<typeof answerReply>[0],
    {
      id,
      chatId: id,
      items: [{ number: 1, messageId: "m", answer: "はい、お願いします" }],
    },
  );
  expect(result.error).toBeNull();
  const parts = db.select().from(queuedMessages).all()[0]?.parts ?? [];
  expect(senderOf(parts)).toEqual({
    by: "user",
    words: ["はい、お願いします"],
  });
  expect(quotedFromUser(parts, "マージしてよい")).toBe(false);
  expect(quotedFromUser(parts, "お願いします")).toBe(true);
});

test("担当の確認事項への回答の記録は、確認なしの開始やタスクの変更の根拠にならない（#1278）", async () => {
  const { db, id, task, target, ask, answer, propose, waiting, notes } =
    setup();
  ask(byUser("状況を教えて"));
  answer();
  recordReplyNote(db, id, target.id, [
    { number: 1, messageId: "m", question: "始めますか", answer: ASK },
  ]);
  expect(notes()[0]).toContain(ASK);

  // 記録のあとで送った質問への回答でも、記録の文は利用者の今回の発言ではない
  const next = await propose(ask(byUser("ほかに何かありますか")), {
    start_quote: ASK,
  });
  expect(next.start).toBe("needs_confirmation");

  // 記録そのものは、利用者が送った質問として扱わない
  const note = db
    .select()
    .from(messages)
    .where(eq(messages.chatId, id))
    .all()
    .find(({ parts }) => threadNoteOf(parts) !== undefined);
  if (!note) throw Error("記録がありません");
  expect(quotedFromUser(note.parts, ASK)).toBe(false);
  const turn = { questionId: note.id, mixed: () => false };
  expect((await propose(turn, { start_quote: ASK })).start).toBe(
    "needs_confirmation",
  );
  for (const [name, input] of [
    ["update_task", { task_id: task.id, status: "done" }],
    ["send_to_thread", { chat_id: target.id, prompt: "進めて" }],
  ] as const)
    expect(cosToolRefusal(db, id, turn, name, input)).toContain(
      "利用者が画面から送ったメッセージで始まっていない",
    );
  expect(waiting()).toEqual([]);
});

test("1 回の回答で確認なしに始める件数を限り、超えた分は確認待ちにする", async () => {
  const { ask, propose, waiting, answer } = setup();
  const turn = ask();
  const results = [];
  for (let i = 0; i < 7; i++)
    results.push(
      await propose(turn, {
        title: `作業${i}`,
        new_task: `作業${i}`,
        start_quote: ASK,
      }),
    );
  expect(results.map((r) => r.start)).toEqual([
    ...Array(5).fill("registered"),
    ...Array(2).fill("needs_confirmation"),
  ]);
  expect(waiting()).toHaveLength(5);
  // 上限は回答ごと。次に頼まれたら始められる
  answer();
  const next = await propose(ask(byUser("残りもお願いします")), {
    proposal_id: results[6].proposal_id,
    start_quote: "残りもお願いします",
  });
  expect(next.start).toBe("registered");
});

test("前提タスクが終わるまで理由を示して待ち、終わったら始める", async () => {
  const { ask, answer, propose, auto, waiting, sent, create, tasks } = setup();
  const before = create("設計");
  await propose(ask(byUser("設計が終わったら認証の調査を始めて")), {
    after_task_id: before.id,
    after_reason: "設計の結果で変わる",
    start_quote: "設計が終わったら認証の調査を始めて",
  });
  answer();
  await auto.poll();
  expect(sent).toEqual([]);
  expect(waiting()).toMatchObject([
    { after: [before.id], reason: "設計 の完了待ち" },
  ]);
  unwrap(tasks.updateProgress(before.id, { status: "done" }));
  await auto.poll();
  expect(sent).toEqual([content.title]);
});

test("回答の停止・失敗・中断と設定の無効化で、始まる前の開始を確認待ちに戻す", async () => {
  type Context = ReturnType<typeof setup>;
  const cases: [string, (c: Context) => void][] = [
    ["停止", (c) => c.answer({ aborted: true })],
    ["失敗", (c) => c.answer({ failed: true })],
    // サーバが止まり、回答が残らなかった
    ["中断", (c) => c.setStatus("idle")],
    [
      "設定",
      (c) => {
        c.answer();
        c.auto.saveSettings(c.env.id, {
          limit: 4,
          events: true,
          worktree: false,
          start: "confirm",
        });
      },
    ],
  ];
  for (const [name, end] of cases) {
    const context = setup();
    const { proposal_id } = await context.propose(context.ask(), {
      start_quote: ASK,
    });
    end(context);
    // 次の確認を待たずに、待機中から外れる
    expect(context.waiting(), name).toEqual([]);
    await context.auto.poll();
    expect(context.sent, name).toEqual([]);
    const { proposal, dismissed } = context.row(proposal_id);
    expect(dismissed).toBe(false);
    expect(proposal.start, name).toBeUndefined();
    expect(proposal.startHeld, name).toBeString();
    expect(context.notes()[0]).toContain("確認待ちに戻した: 認証調査");
    // 設定を戻しても、古い根拠では始めない
    context.auto.saveSettings(context.env.id, {
      events: true,
      limit: 4,
      worktree: false,
      start: "requested",
    });
    await context.auto.poll();
    expect(context.sent, name).toEqual([]);
    // 利用者が自分で始めれば、手動の開始として残る
    expect(context.service.act(context.id, proposal_id, false)).toEqual({
      error: null,
    });
    expect(context.row(proposal_id).proposal.startHeld).toBeUndefined();
    expect(context.notes().at(-1)).toContain("開始（手動）");
  }
});

test("再生成・編集で捨てた回答の開始は戻し、すでに始めた作業は重ねて始めない", async () => {
  const { db, ask, answer, propose, id, row, waiting, auto, sent } = setup();
  const turn = ask();
  const first = await propose(turn, { start_quote: ASK });
  expect(Result.isSuccess(discardAnswers(db, id, [turn.questionId]))).toBe(
    true,
  );
  expect(waiting()).toEqual([]);
  expect(row(first.proposal_id).proposal).toMatchObject({
    startHeld: "登録した回答を再生成・編集でやり直したため",
  });
  // やり直した回答が同じ提案を登録し直せば、その根拠で始める
  const again = await propose(turn, { start_quote: ASK });
  expect(again).toMatchObject({
    proposal_id: first.proposal_id,
    start: "registered",
  });
  answer();
  await auto.poll();
  expect(sent).toHaveLength(1);
  expect(Result.isSuccess(discardAnswers(db, id, [turn.questionId]))).toBe(
    true,
  );
  expect(await propose(turn, { start_quote: ASK })).toMatchObject({
    proposal_id: first.proposal_id,
    start: "already_sent",
  });
  // 文面が変わると同じ作業か分からないので、確認を待つ
  const other = await propose(turn, { title: "認証の調査", start_quote: ASK });
  expect(other.start).toBe("needs_confirmation");
  await auto.poll();
  expect(sent).toHaveLength(1);
});

test("画面からの再生成・編集でも、始まる前の開始を戻す", async () => {
  const { context, propose, id, waiting, row, chats, auto, sent } = setup();
  const client = createRouterClient(router, { context });
  /** 回答を最後まで受け取る。 */
  const finish = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream);
    for (let i = 0; i < 200 && context.chatService.reconnect(id); i++)
      await Bun.sleep(10);
    expect(unwrap(chats.getChatRow(id)).status).toBe("idle");
  };
  const questionId = crypto.randomUUID();
  await finish(
    await client.chat.send({
      chatId: id,
      message: { id: questionId, role: "user", parts: [text(ASK)] },
    } as Parameters<typeof client.chat.send>[0]),
  );
  const turn = { questionId, mixed: () => false };
  const register = () => propose(turn, { start_quote: ASK });
  const { proposal_id } = await register();
  expect(waiting()).toHaveLength(1);
  const again = await client.chat.regenerate({ chatId: id });
  expect(waiting()).toEqual([]);
  await finish(again);
  await register();
  expect(waiting()).toHaveLength(1);
  const edited = await client.chat.edit({
    chatId: id,
    messageId: questionId,
    text: "調査はまだ始めないで",
  });
  expect(waiting()).toEqual([]);
  await finish(edited);
  // 書き換えた質問には、前の根拠が無い
  expect((await register()).start).toBe("needs_confirmation");
  await auto.poll();
  expect(sent).toEqual([]);
  expect(row(proposal_id).proposal.start).toBeUndefined();
});

test("提案を書き換え・取り下げると開始を解除し、新しい根拠があるときだけ登録し直す", async () => {
  const { ask, answer, propose, service, waiting, row, id, auto, sent, notes } =
    setup();
  const { proposal_id } = await propose(ask(), { start_quote: ASK });
  await propose(ask(byUser("範囲を広げると?")), {
    proposal_id,
    prompt: "全体を比較",
  });
  answer();
  expect(row(proposal_id).proposal.start).toBeUndefined();
  await auto.poll();
  expect([waiting(), sent]).toEqual([[], []]);
  // 古い発言は、今回のメッセージに無いので根拠にできない
  const turn = ask(byUser("それでお願いします"));
  expect((await propose(turn, { proposal_id, start_quote: ASK })).start).toBe(
    "needs_confirmation",
  );
  expect(
    await propose(turn, {
      proposal_id,
      prompt: "全体を詳しく比較",
      start_quote: "お願いします",
    }),
  ).toMatchObject({ start: "registered", changed: ["依頼内容"] });
  expect(row(proposal_id).proposal.revision).toMatchObject({
    number: 2,
    autoReleased: false,
  });
  expect(waiting()).toHaveLength(1);
  await propose(turn, { proposal_id, withdraw_reason: "不要になった" });
  answer();
  await auto.poll();
  expect(service.restore(id, proposal_id)).toBe(true);
  await auto.poll();
  expect([waiting(), sent]).toEqual([[], []]);
  expect(row(proposal_id).proposal.start).toBeUndefined();
  expect(
    (
      await propose(turn, {
        proposal_id,
        withdraw_reason: "不要",
        start_quote: "お願いします",
      })
    ).error,
  ).toContain("だけを指定");
  expect(notes()).toHaveLength(1);
});

test("待機中に利用者が取り消すと、同じ回答では登録し直さず、利用者の登録・開始を優先する", async () => {
  const { ask, answer, propose, auto, waiting, id, row, service, notes } =
    setup();
  const turn = ask();
  const { proposal_id } = await propose(turn, { start_quote: ASK });
  expect(auto.configure(id, { kind: "remove", requestId: proposal_id })).toBe(
    true,
  );
  expect(
    (await propose(turn, { proposal_id, start_quote: ASK })).message,
  ).toContain("利用者が取り消しました");
  expect(waiting()).toEqual([]);
  // 利用者が自動委任に登録し直したら、CoS が開始したものとは扱わない
  auto.configure(id, { kind: "add", requestId: proposal_id, after: null });
  expect(row(proposal_id).proposal.start).toBeUndefined();
  expect(await propose(turn, { proposal_id, start_quote: ASK })).toMatchObject({
    message: expect.stringContaining("登録済み"),
  });
  expect(row(proposal_id).proposal.start).toBeUndefined();
  answer();
  await auto.poll();
  expect(notes()).toEqual([expect.stringContaining("開始（自動委任）")]);
  // 送信済みの提案には、二度目の開始をしない
  expect(service.act(id, proposal_id, false)).toEqual({ error: null });
  expect(notes()).toHaveLength(1);
});

test("利用者が取り消したあとは、同じ回答で書き換えても別の提案にしても登録しない", async () => {
  for (const kind of ["remove", "stop", "dismiss"] as const) {
    const { ask, answer, propose, auto, service, waiting, sent, id } = setup();
    const turn = ask();
    const { proposal_id } = await propose(turn, { start_quote: ASK });
    if (kind === "dismiss") service.act(id, proposal_id, true);
    else
      auto.configure(
        id,
        kind === "stop" ? { kind } : { kind, requestId: proposal_id },
      );
    const again = [await propose(turn, { title: "別名", start_quote: ASK })];
    if (kind !== "dismiss")
      again.push(
        await propose(turn, { proposal_id, prompt: "変更", start_quote: ASK }),
        await propose(turn, { proposal_id, start_quote: ASK }),
      );
    for (const { start, message } of again) {
      expect(start, kind).toBe("needs_confirmation");
      expect(message).toContain("利用者が取り消しました");
    }
    answer();
    await auto.poll();
    expect([waiting(), sent]).toEqual([[], []]);
    // 次のメッセージで改めて頼まれたら始める
    const next = await propose(ask(byUser("やはりお願いします")), {
      title: "別名",
      start_quote: "お願いします",
    });
    expect(next.start).toBe("registered");
  }
});

test("次の回答の途中で取り消したら、その回答の別件の発言では登録し直さない", async () => {
  const { ask, answer, propose, auto, waiting, sent, id, setStatus } = setup();
  const { proposal_id } = await propose(ask(), { start_quote: ASK });
  setStatus("idle");
  const next = ask(byUser("進捗は? 別件もお願いします"));
  auto.configure(id, { kind: "remove", requestId: proposal_id });
  const again = { proposal_id, start_quote: "お願いします" };
  expect((await propose(next, again)).message).toContain("取り消しました");
  answer();
  await auto.poll();
  expect([waiting(), sent]).toEqual([[], []]);
  expect((await propose(ask(byUser("やはりお願いします")), again)).start).toBe(
    "registered",
  );
});

test("取り消す前に予約したメッセージは、送ったあとも登録し直す根拠にしない", async () => {
  const { db, chats, ask, answer, propose, auto, id } = setup();
  const { proposal_id } = await propose(ask(), { start_quote: ASK });
  const questionId = crypto.randomUUID();
  const parts = byUser("別件もお願いします");
  db.insert(queuedMessages)
    .values({ id: questionId, chatId: id, parts, position: 0 })
    .run();
  auto.configure(id, { kind: "remove", requestId: proposal_id });
  answer();
  unwrap(chats.saveMessage(id, { id: questionId, role: "user", parts }));
  const again = await propose(
    { questionId, mixed: () => false },
    { proposal_id, start_quote: "お願いします" },
  );
  expect(again.message).toContain("取り消しました");
});

test("待機中に見送った作業も、改めて頼まれたら始める", async () => {
  const { ask, answer, propose, service, id } = setup();
  const { proposal_id } = await propose(ask(), { start_quote: ASK });
  service.act(id, proposal_id, true);
  answer();
  const again = await propose(ask(byUser("やはりお願いします")), {
    start_quote: "お願いします",
  });
  expect(again.start).toBe("registered");
});

test("同じ内容の確認待ちが 2 件あっても、頼まれたら 1 件だけ始める", async () => {
  const { ask, answer, propose, auto, waiting, sent } = setup();
  const first = await propose(ask());
  const second = await propose(ask());
  const turn = ask();
  expect(
    (await propose(turn, { proposal_id: first.proposal_id, start_quote: ASK }))
      .start,
  ).toBe("registered");
  expect(
    await propose(turn, {
      proposal_id: second.proposal_id,
      start_quote: ASK,
    }),
  ).toMatchObject({
    start: "needs_confirmation",
    message: expect.stringContaining("すでに開始を待っています"),
  });
  expect(waiting()).toHaveLength(1);
  answer();
  await auto.poll();
  expect(sent).toHaveLength(1);
});

test("別の質問で同じ作業を頼まれても、待機中・送信済みのものを二重に始めない", async () => {
  const { ask, answer, propose, waiting, rows } = setup();
  const plain = await propose(ask());
  // 確認待ちの提案と同じ内容を頼まれたら、その提案を始める
  const second = byUser("認証の調査はお願いします");
  expect(
    await propose(ask(second), { start_quote: "お願いします" }),
  ).toMatchObject({ proposal_id: plain.proposal_id, start: "registered" });
  answer();
  expect(
    await propose(ask(second), { start_quote: "お願いします" }),
  ).toMatchObject({
    proposal_id: plain.proposal_id,
    message: expect.stringContaining("登録済み"),
  });
  expect(waiting()).toHaveLength(1);
  expect(rows()).toHaveLength(1);
});

test("送信済みの作業と同じ内容は、改めて頼まれても確認を待つ", async () => {
  const { ask, answer, propose, auto, waiting, sent, rows } = setup();
  await propose(ask(), { start_quote: ASK });
  answer();
  await auto.poll();
  const again = await propose(ask(byUser("さっきの件お願いします")), {
    start_quote: "お願いします",
  });
  expect(again.start).toBe("needs_confirmation");
  expect(again.message).toContain("送信済み");
  answer();
  await auto.poll();
  expect([waiting(), sent, rows().length]).toEqual([[], [content.title], 2]);
});

test("回答中にサーバが落ちたら、次の起動で確認待ちに戻す", async () => {
  const { ask, propose, auto, waiting, row, sent } = setup();
  const { proposal_id } = await propose(ask(), { start_quote: ASK });
  auto.recover();
  await auto.poll();
  expect([waiting(), sent]).toEqual([[], []]);
  expect(row(proposal_id).proposal.startHeld).toBeString();
});

test("利用者が送ったと分からない質問を編集しても、元の文を根拠にしない", async () => {
  const { context, propose, id, ask, answer } = setup();
  const client = createRouterClient(router, { context });
  const turn = ask([text("ルーティン: 調査を始めて")]);
  answer();
  for await (const _ of await client.chat.edit({
    chatId: id,
    messageId: turn.questionId,
    text: "ルーティン: 調査を始めて。確認用",
  }));
  expect((await propose(turn, { start_quote: "調査を始めて" })).start).toBe(
    "needs_confirmation",
  );
});
