import { expect, setSystemTime, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { and, eq } from "drizzle-orm";
import {
  type ClarificationQuestionExtractor,
  createClarificationQuestionExtractor,
} from "../../src/chat/clarification-questions.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import {
  appState,
  chats,
  cosDelegations,
  messages,
  queuedMessages,
  tasks as taskTable,
} from "../../src/db/schema.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  cosTools,
  createCosDelegations,
  discardAnswers,
  type Proposal,
} from "../../src/task/cos-delegations.ts";
import { waitForPrerequisites } from "../../src/task/cos-wait.ts";
import { createReplyInbox } from "../../src/task/reply-inbox.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

const unwrap = <T>(result: Result.Result<T, unknown>) => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
const content = {
  title: "リリース",
  prompt: "リリースする",
  background: "なし",
  sources: "依頼",
  completion: "公開済み",
  exclusions: "なし",
};
type Status = (typeof taskTable.$inferSelect)["status"];

function setup() {
  const ctx = createTestContext();
  const { db, context, tasks, queue, environments } = ctx;
  const [env, otherEnv] = ["仕事", "個人"].map((name) =>
    unwrap(environments.createEnvironment({ name, directories: ["/tmp"] })),
  );
  if (!env || !otherEnv) throw Error();
  const id = cosChatId(env.id);
  unwrap(ctx.chats.openCos({ id, environmentId: env.id, cwd: "/tmp" }));
  unwrap(ctx.chats.saveMessage(id, { id: "ask", role: "user", parts: [] }));
  const create = (name: string, environmentId = env.id) =>
    unwrap(tasks.createTask({ name, environmentId }));
  const task = create("リリース作業");
  const [a, b, c] = [create("設計"), create("実装"), create("検証")];
  const other = create("別環境", otherEnv.id);
  const target = unwrap(ctx.chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const failure = { text: "" };
  const real = createThreadSubmit({
    chats: ctx.chats,
    tasks,
    queue,
    chatService: ctx.chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: "/tmp",
    dispatch: () => {},
  });
  const service = createCosDelegations(db, tasks, (...args) =>
    failure.text ? { error: failure.text } : real(...args),
  );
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
  /** 再起動したサーバと同じように、DB の状態だけから作り直す。 */
  const start = () =>
    createCosAuto(db, service, context.preferences, limits, "/tmp", () => true);
  /** 担当の最後の回答の質問を確かめる処理も、本物でつなぐ。 */
  const startWithInbox = (extract: ClarificationQuestionExtractor) => {
    const inbox = createReplyInbox(db, { pendingFor: () => [] });
    const auto = createCosAuto(
      db,
      service,
      context.preferences,
      limits,
      "/tmp",
      () => true,
      {
        state: inbox.questionCheck,
        check: (chatId) => void inbox.recheck(chatId, ctx.chats, extract),
      },
    );
    return { ...auto, inbox };
  };
  const auto = start();
  const tools = cosTools(db, id);
  const propose = async (input: Parameters<typeof tools.propose>[0]) => {
    const result = await tools.propose(input);
    const text = result.content[0]?.text ?? "";
    return { isError: result.isError, text };
  };
  const set = (taskId: string, status: Status) =>
    db.update(taskTable).set({ status }).where(eq(taskTable.id, taskId)).run();
  const row = () => {
    const found = db
      .select()
      .from(cosDelegations)
      .where(eq(cosDelegations.environmentId, env.id))
      .get();
    if (!found) throw Error();
    return found;
  };
  const setChat = (values: Partial<typeof chats.$inferInsert>) =>
    db.update(chats).set(values).where(eq(chats.id, target.id)).run();
  const text = (value: string) => ({ type: "text", text: value });
  /** 予約を質問として送り、担当が答えている状態にする。 */
  const deliver = () => {
    const [item] = unwrap(queue.list(target.id));
    if (!item) throw Error("予約がありません");
    db.delete(queuedMessages).where(eq(queuedMessages.id, item.id)).run();
    unwrap(
      ctx.chats.saveMessage(target.id, {
        id: item.id,
        role: "user",
        parts: item.parts,
      }),
    );
    setChat({ status: "running" });
    return { questionId: item.id, prompt: JSON.stringify(item.parts) };
  };
  const answer = (metadata: Record<string, unknown> = {}) => {
    unwrap(
      ctx.chats.saveMessage(target.id, {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [text("前提を待ちます")],
        metadata,
      }),
    );
    setChat({ status: "idle" });
  };
  const queued = () => unwrap(queue.list(target.id));
  const resumes = () => auto.status(id)?.resumes ?? [];
  const wait = (questionId: string, ids: string[], note?: string) => {
    const result = waitForPrerequisites(
      db,
      target.id,
      { questionId },
      { task_ids: ids, ...(note ? { note } : {}) },
    );
    return {
      isError: result.isError === true,
      text: result.content[0]?.text ?? "",
    };
  };
  const notes = () =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, id))
      .all()
      .flatMap((m) => threadNoteOf(m.parts)?.entries ?? [])
      .map((e) => e.text);
  /** 依頼を手動で送り、担当が前提待ちを登録して回答を終えるところまで進める。 */
  const waiting = async (ids: string[], note?: string) => {
    await propose({ ...content, task_id: task.id, chat_id: target.id });
    service.act(id, row().id, false);
    const { questionId } = deliver();
    const registered = wait(questionId, ids, note);
    return { questionId, registered };
  };
  return {
    ...ctx,
    env,
    id,
    task,
    a,
    b,
    c,
    other,
    target,
    create,
    service,
    auto,
    start,
    startWithInbox,
    tools,
    propose,
    set,
    row,
    setChat,
    deliver,
    answer,
    queued,
    resumes,
    wait,
    waiting,
    notes,
    failure,
  };
}

test("複数の前提を指定でき、依頼先自身と重複を除き、使えない前提は理由を返して登録しない", async () => {
  const { propose, a, b, task, other, row, tools, tasks } = setup();
  const base = { ...content, task_id: task.id };
  const archived = unwrap(tasks.setArchived(b.id, true));
  for (const [ids, error] of [
    [[a.id, other.id], "この環境に見つかりません"],
    [[a.id, "missing"], "missing"],
    [
      [a.id, archived.id],
      "アーカイブ済みのタスクは前提タスクに指定できません（実装）",
    ],
    [[task.id], "提案先と同じ"],
  ] as const) {
    const result = await propose({ ...base, after_task_ids: [...ids] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(error);
    // 別の環境のタスクの名前は伝えない
    expect(result.text).not.toContain("別環境");
  }
  expect(
    (await propose({ ...base, after_task_ids: [a.id], after_task_id: a.id }))
      .text,
  ).toContain("どちらか一方");
  unwrap(tasks.setArchived(b.id, false));
  await propose({ ...base, after_task_ids: [a.id, task.id, b.id, a.id] });
  expect(row().proposal.after_task_ids).toEqual([a.id, b.id]);
  const detail = JSON.parse(
    (await tools.inspect({ task_id: task.id })).content[0]?.text ?? "{}",
  );
  expect(detail.delegations[0].after_tasks).toEqual([
    { task_id: a.id, name: "設計" },
    { task_id: b.id, name: "実装" },
  ]);
});

test("前提の一覧を書き換え・解除でき、並びだけの違いは変更とみなさない", async () => {
  const { propose, a, b, c, task, row, service, id, auto, tasks, set } =
    setup();
  await propose({
    ...content,
    task_id: task.id,
    after_task_ids: [a.id, b.id],
    after_reason: "どちらも必要",
  });
  const proposal_id = row().id;
  expect(
    (await propose({ proposal_id, after_task_ids: [a.id, c.id] })).text,
  ).toContain("after_reason も指定");
  auto.configure(id, {
    kind: "add",
    requestId: proposal_id,
    after: [c.id],
  });
  // 前提を変えない書き換えでは、利用者が選んだ一覧を引き継ぐ
  await propose({ proposal_id, title: "公開" });
  expect(row().proposal.selectedAfter).toEqual([c.id]);
  await propose({
    proposal_id,
    after_task_ids: [a.id, b.id, c.id],
    after_reason: "全部",
  });
  expect(row().proposal.selectedAfter).toBeUndefined();
  expect(service.list(id)[0]).toMatchObject({
    after: [a.id, b.id, c.id],
    changes: [
      { label: "前提タスク", before: "設計、実装", after: "設計、実装、検証" },
      { label: "前提の理由" },
    ],
  });
  // 完了してアーカイブした前提が残っていても、ほかの項目を書き換えられる
  set(a.id, "done");
  unwrap(tasks.setArchived(a.id, true));
  expect((await propose({ proposal_id, title: "再公開" })).isError).toBe(false);
  await propose({ proposal_id, after_task_ids: null });
  expect(row().proposal.after_task_ids).toBeUndefined();
  expect(row().proposal.after_reason).toBeUndefined();
});

test("一部の完了では待ち、全部が完了したときに一度だけ始める", async () => {
  const { propose, a, b, c, task, target, row, id, auto, set, queued, ...ctx } =
    setup();
  const after = [a.id, b.id, c.id];
  await propose({
    ...content,
    task_id: task.id,
    chat_id: target.id,
    after_task_ids: after,
  });
  auto.configure(id, { kind: "add", requestId: row().id, after });
  const waiting = () => auto.status(id)?.waiting[0];
  set(a.id, "done");
  await auto.poll();
  expect(queued()).toHaveLength(0);
  expect(waiting()?.reason).toBe(
    "前提3件中2件が未完了（実装 の完了待ち、検証 の完了待ち）",
  );
  // 完了したものをアーカイブしても、待ち続けない
  unwrap(ctx.tasks.setArchived(a.id, true));
  set(b.id, "done");
  set(c.id, "needs_review");
  await auto.poll();
  expect(queued()).toHaveLength(0);
  expect(waiting()).toMatchObject({
    reason: "前提3件中1件が未完了（検証 は確認待ち）",
    prerequisites: [{ text: "検証 は確認待ち", task: null }],
  });
  set(c.id, "done");
  await Promise.all([auto.poll(), ctx.start().poll()]);
  await ctx.start().poll();
  expect(queued()).toHaveLength(1);
  expect(JSON.stringify(queued()[0]?.parts)).toContain(
    `「検証」（task_id: ${c.id}、完了）`,
  );
});

test("前提が 1 件だけだった頃の提案・登録も、そのまま読んで動く", async () => {
  const { db, propose, a, task, target, row, id, env, auto, set, ...ctx } =
    setup();
  await propose({ ...content, task_id: task.id, chat_id: target.id });
  const { id: requestId, proposal } = row();
  const save = (next: Proposal) =>
    db
      .update(cosDelegations)
      .set({ proposal: next })
      .where(eq(cosDelegations.id, requestId))
      .run();
  save({ ...proposal, after_task_id: a.id, selectedAfter: a.id });
  expect(ctx.service.list(id)[0]?.after).toEqual([a.id]);
  // 変えていない書き換えは、保存の形が違っても変更とみなさない
  expect(
    (await propose({ proposal_id: requestId, after_task_ids: [a.id] })).text,
  ).toContain("内容が同じ");
  for (const after of [a.id, null]) {
    db.delete(appState)
      .where(eq(appState.key, `cos-auto:${env.id}`))
      .run();
    db.insert(appState)
      .values({
        key: `cos-auto:${env.id}`,
        value: { limit: 2, entries: [{ id: requestId, after }] },
        updatedAt: new Date(),
      })
      .run();
    expect(auto.settings(env.id).limit).toBe(2);
    expect(auto.status(id)?.waiting[0]).toMatchObject({
      after: after ? [after] : [],
      reason: after ? "設計 の完了待ち" : null,
    });
  }
  // 以前の画面が送る 1 件だけの形でも登録できる
  expect(auto.configure(id, { kind: "add", requestId, after: a.id })).toBe(
    true,
  );
  await auto.poll();
  expect(ctx.queued()).toHaveLength(0);
  set(a.id, "done");
  await auto.poll();
  await auto.poll();
  expect(ctx.queued()).toHaveLength(1);
});

test("送信後に担当が前提待ちを登録すると、全部の完了後に同じ担当で一度だけ続きを送る", async () => {
  const { a, b, task, target, row, auto, start, set, queued, notes, ...ctx } =
    setup();
  const { registered } = await ctx.waiting([a.id, b.id], "公開から続ける");
  expect(registered).toMatchObject({ isError: false });
  expect(registered.text).toContain("前提2件中2件が未完了");
  // 担当が答えている間に前提がそろっても、終わるまで送らない
  set(a.id, "done");
  set(b.id, "done");
  await auto.poll();
  expect(queued()).toHaveLength(0);
  set(b.id, "in_progress");
  ctx.answer();
  // 回答が終わっただけでは、完了とも再開ともみなさない
  await auto.poll();
  expect(queued()).toHaveLength(0);
  expect(ctx.resumes()).toMatchObject([
    {
      after: [a.id, b.id],
      note: "公開から続ける",
      reason: "前提2件中1件が未完了（実装 の完了待ち）",
    },
  ]);
  expect(unwrap(ctx.tasks.getTask(task.id)).status).toBe("in_progress");
  const waitId = row().proposal.waiting?.id;
  // 再起動しても待ち続け、最後の完了で一度だけ送る
  const restarted = start();
  restarted.recover();
  await restarted.poll();
  expect(row().proposal.waiting?.id).toBe(waitId);
  set(b.id, "done");
  await Promise.all([restarted.poll(), auto.poll(), start().poll()]);
  start().recover();
  await start().poll();
  expect(queued()).toHaveLength(1);
  expect(queued()[0]?.id).toBe(waitId);
  expect(row()).toMatchObject({
    chatId: target.id,
    proposal: { messageId: waitId },
  });
  expect(row().proposal.waiting).toBeUndefined();
  const { prompt } = ctx.deliver();
  expect(prompt).toContain("公開から続ける");
  expect(prompt).toContain("代わりにはなりません");
  // 続きの回答が終わっても、もう一度は送らない
  ctx.answer();
  await auto.poll();
  expect(queued()).toHaveLength(0);
  expect(notes().filter((n) => n.startsWith("前提の完了後に再開"))).toEqual([
    "前提の完了後に再開（予約）: リリース / タスク「リリース作業」",
  ]);
});

test("別の接続から同時に確認しても、続きを二重に送らない", async () => {
  const { a, set, row, service, queued, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  set(a.id, "done");
  const { id, proposal } = row();
  const waitId = proposal.waiting?.id ?? "";
  expect(service.resume(id, waitId, () => true)).toBe(true);
  expect(service.resume(id, waitId, () => true)).toBe(false);
  expect(service.resume(id, "古い前提待ち", () => true)).toBe(false);
  expect(queued()).toHaveLength(1);
});

test("前提がそろっても、利用者の判断・保留・承認・予約を待つ間は再開しない", async () => {
  const { db, a, task, target, set, auto, queued, resumes, env, ...ctx } =
    setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  set(a.id, "done");
  const blocked = async (reason: string) => {
    expect(resumes()[0]?.reason).toContain(reason);
    await auto.poll();
    expect(ctx.row().proposal.waiting).toBeDefined();
  };
  set(task.id, "needs_review");
  await blocked("確認待ち");
  set(task.id, "on_hold");
  await blocked("保留中");
  set(task.id, "in_progress");
  ctx.setChat({ status: "awaiting_approval" });
  await blocked("依頼先の会話の回答が終わるのを待っています");
  ctx.setChat({ status: "idle" });
  const last = db
    .select()
    .from(messages)
    .where(and(eq(messages.chatId, target.id), eq(messages.role, "assistant")))
    .get();
  db.insert(appState)
    .values({
      key: `reply-inbox:${env.id}`,
      value: {
        next: 2,
        items: [
          {
            number: 1,
            chatId: target.id,
            messageId: last?.id,
            questions: [{ question: "公開してよいですか" }],
            until: 0,
          },
        ],
      },
      updatedAt: new Date(),
    })
    .run();
  await blocked("利用者の回答を待っています");
  db.delete(appState)
    .where(eq(appState.key, `reply-inbox:${env.id}`))
    .run();
  unwrap(ctx.queue.add({ id: "q", chatId: target.id, parts: [] }));
  await blocked("予約が残っています");
  db.delete(queuedMessages).run();
  await auto.poll();
  expect(queued()).toHaveLength(1);
});

test("利用者が止めた・取り消した・やり直した・仕事が終わったあとは、自動で再開しない", async () => {
  type Ctx = ReturnType<typeof setup>;
  const cases: [string, (ctx: Ctx, questionId: string) => void][] = [
    ["回答が最後まで終わらなかった", (c) => c.answer({ aborted: true })],
    [
      // 前提待ちのあとの別の回答を止めたとき
      "回答が最後まで終わらなかった",
      (c) => {
        c.answer();
        unwrap(
          c.chats.saveMessage(c.target.id, {
            id: "later",
            role: "user",
            parts: [],
          }),
        );
        c.answer({ aborted: true });
      },
    ],
    [
      "回答が最後まで終わらなかった",
      // 答えている途中でサーバが落ちた
      (c) => c.start().recover(),
    ],
    [
      "利用者が取り消した",
      (c) => {
        c.answer();
        const change = {
          kind: "unwait" as const,
          requestId: c.row().id,
          waitId: c.resumes()[0]?.waitId ?? "",
        };
        expect(c.auto.configure(c.id, { ...change, waitId: "古い" })).toContain(
          "状況が変わった",
        );
        expect(c.auto.configure(c.id, change)).toBe(true);
      },
    ],
    [
      "全停止",
      (c) => {
        c.answer();
        c.auto.configure(c.id, { kind: "stop" });
      },
    ],
    [
      "やり直した",
      (c, questionId) => {
        discardAnswers(c.db, c.target.id, [questionId]);
        c.answer();
      },
    ],
    [
      "AI が取り消した",
      (c, questionId) => {
        expect(c.wait(questionId, []).text).toContain("取り消しました");
        c.answer();
      },
    ],
    [
      "タスクが完了した",
      (c) => {
        c.answer();
        c.set(c.task.id, "done");
      },
    ],
  ];
  for (const [reason, stop] of cases) {
    const ctx = setup();
    const { questionId } = await ctx.waiting([ctx.a.id]);
    stop(ctx, questionId);
    ctx.setChat({ status: "idle" });
    ctx.set(ctx.a.id, "done");
    await ctx.auto.poll();
    await ctx.start().poll();
    expect(ctx.queued()).toHaveLength(0);
    expect(ctx.row().proposal.waiting).toBeUndefined();
    expect(ctx.notes().at(-1)).toContain(reason);
  }
});

test("前提待ちは、依頼を受けた担当だけが、同じ環境の未完了のタスクにだけ登録できる", async () => {
  const { db, a, b, task, other, set, auto, id, ...ctx } = setup();
  const plain = waitForPrerequisites(
    db,
    ctx.target.id,
    { questionId: "q" },
    { task_ids: [a.id] },
  );
  expect(plain).toMatchObject({ isError: true });
  const { questionId } = await ctx.waiting([other.id]);
  for (const [ids, error] of [
    [[other.id], "この環境に見つかりません"],
    [[task.id], "このタスク自身"],
  ] as const) {
    const result = ctx.wait(questionId, [...ids]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain(error);
    expect(result.text).not.toContain("別環境");
  }
  expect(ctx.row().proposal.waiting).toBeUndefined();
  // 互いに待つと、いつまでも再開しないので断る
  await ctx.propose({
    ...content,
    title: "設計の依頼",
    task_id: a.id,
    after_task_ids: [task.id],
  });
  const design = ctx.service.list(id).find((j) => j.taskId === a.id);
  if (!design) throw Error();
  auto.configure(id, {
    kind: "add",
    requestId: design.id,
    after: design.after,
  });
  expect(ctx.wait(questionId, [b.id, a.id])).toMatchObject({ isError: true });
  auto.configure(id, { kind: "remove", requestId: design.id });
  // すべて完了していれば、待たずに続けさせる
  set(a.id, "done");
  expect(ctx.wait(questionId, [a.id]).text).toContain("このまま続けて");
  expect(ctx.row().proposal.waiting).toBeUndefined();
  // 担当が保留にしていると再開しないことを、その場で伝える
  set(task.id, "on_hold");
  expect(ctx.wait(questionId, [b.id]).text).toContain("「進行中」に戻して");
});

test("続きを送れなかったら理由を残し、自動では送り直さない", async () => {
  const { a, set, auto, failure, resumes, queued, notes, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  set(a.id, "done");
  failure.text = "busy";
  await auto.poll();
  failure.text = "";
  await auto.poll();
  expect(queued()).toHaveLength(0);
  expect(resumes()[0]?.reason).toContain("再開できませんでした");
  expect(resumes()[0]?.failed).toBe(true);
  expect(notes().filter((n) => n.startsWith("開始失敗"))).toHaveLength(1);
});

test("互いに待つ循環は、前提の並び順や先に未完了の前提によらず見つける", async () => {
  for (const order of ["前", "後"]) {
    const { a, b, task, auto, id, ...ctx } = setup();
    const { questionId } = await ctx.waiting([b.id]);
    await ctx.propose({
      ...content,
      title: "設計の依頼",
      task_id: a.id,
      after_task_ids: order === "前" ? [task.id, b.id] : [b.id, task.id],
    });
    const design = ctx.service.list(id).find((j) => j.taskId === a.id);
    if (!design) throw Error();
    auto.configure(id, {
      kind: "add",
      requestId: design.id,
      after: design.after,
    });
    const result = ctx.wait(questionId, [a.id]);
    expect(result.isError).toBe(true);
    expect(result.text).toContain("循環");
    // 断ったときは、登録済みの前提待ちを変えない
    expect(ctx.row().proposal.waiting?.after).toEqual([b.id]);
  }
});

test("前提を並べ替えただけの書き換えでは、自動委任を解除しない", async () => {
  const { propose, a, b, task, row, auto, id, service } = setup();
  await propose({ ...content, task_id: task.id, after_task_ids: [a.id, b.id] });
  const proposal_id = row().id;
  const after = [a.id, b.id];
  auto.configure(id, { kind: "add", requestId: proposal_id, after });
  expect(
    (await propose({ proposal_id, after_task_ids: [b.id, a.id] })).text,
  ).toContain("内容が同じ");
  expect(auto.status(id)?.waiting).toHaveLength(1);
  // 並びだけが違う提案は、同じ内容として二重に登録しない
  await propose({ ...content, task_id: task.id, after_task_ids: [b.id, a.id] });
  expect(service.list(id)).toHaveLength(1);
});

test("担当の回答に質問が無いかを確かめ終えるまで、再起動しても続きを送らない", async () => {
  for (const asks of [true, false]) {
    const { a, set, queued, resumes: _, ...ctx } = setup();
    await ctx.waiting([a.id]);
    set(a.id, "done");
    ctx.answer();
    let calls = 0;
    const extraction =
      Promise.withResolvers<
        Result.Result<{ question: string; options: [] }[], never>
      >();
    // 作り直した直後は、どの回答も確かめていない
    const auto = ctx.startWithInbox((() => {
      calls++;
      return extraction.promise;
    }) as never);
    await auto.poll();
    await auto.poll();
    expect(calls).toBe(1);
    expect(queued()).toHaveLength(0);
    expect(auto.status(ctx.id)?.resumes[0]?.reason).toContain(
      "質問が無いかを確認",
    );
    extraction.resolve(
      Result.succeed(
        asks ? [{ question: "公開してよいですか", options: [] }] : [],
      ),
    );
    await Bun.sleep(0);
    await auto.poll();
    await auto.poll();
    expect(calls).toBe(1);
    expect(queued()).toHaveLength(asks ? 0 : 1);
    if (asks)
      expect(auto.status(ctx.id)?.resumes[0]?.reason).toBe(
        "依頼先の会話が利用者の回答を待っています",
      );
  }
});

test("予約が無いのに残った一時停止では、続きを止めない", async () => {
  const { db, a, set, auto, queued, target, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  ctx.setChat({ queuePaused: true });
  set(a.id, "done");
  await auto.poll();
  expect(queued()).toHaveLength(1);
  expect(
    db.select().from(chats).where(eq(chats.id, target.id)).get()?.queuePaused,
  ).toBe(false);
});

test("登録のあとの、本文の無い正常な回答では前提待ちを終えない", async () => {
  const { a, set, auto, queued, chats: repo, target, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  unwrap(
    repo.saveMessage(target.id, { id: "compact", role: "user", parts: [] }),
  );
  unwrap(
    repo.saveMessage(target.id, {
      id: "compacted",
      role: "assistant",
      parts: [{ type: "data-compact" }],
    }),
  );
  await auto.poll();
  ctx.start().recover();
  expect(ctx.resumes()).toHaveLength(1);
  set(a.id, "done");
  await auto.poll();
  expect(queued()).toHaveLength(1);
});

test("同じ担当の別の依頼で待ち直したら、先の前提待ちを終えたことを担当に伝える", async () => {
  const { a, b, id, task, target, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  await ctx.propose({
    ...content,
    title: "告知",
    task_id: task.id,
    chat_id: target.id,
  });
  const second = ctx.service.list(id).find((j) => !j.chatId);
  if (!second) throw Error();
  ctx.service.act(id, second.id, false);
  const { questionId } = ctx.deliver();
  const { text } = ctx.wait(questionId, [b.id]);
  expect(text).toContain("「リリース」（待っていたタスク: 「設計」）");
  expect(ctx.resumes().map((r) => r.after)).toEqual([[b.id]]);
});

/** 抽出の出力を順に返す。null は失敗。 */
const scripted = (outputs: (string[] | null)[]) => {
  const state = { calls: 0 };
  const extract = createClarificationQuestionExtractor(async () => {
    const questions = outputs[state.calls++];
    if (!questions) throw Error("抽出失敗");
    return JSON.stringify({
      questions: questions.map((question) => ({ question })),
    });
  });
  return { state, extract };
};

test("質問の抽出に失敗したら再開を保留し、間隔を空けて確かめ直して、質問なしと分かったときだけ一度再開する", async () => {
  const { a, set, queued, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  const { state, extract } = scripted([null, null, []]);
  const auto = ctx.startWithInbox(extract);
  const poll = async () => {
    await auto.poll();
    await Bun.sleep(1);
    await auto.poll();
  };
  const resume = () => auto.status(ctx.id)?.resumes[0];
  try {
    // 前提がそろうまでは、確かめ直しも始めない
    await poll();
    expect(state.calls).toBe(0);
    set(a.id, "done");
    const start = Date.now();
    await poll();
    await poll();
    expect(state.calls).toBe(1);
    expect(resume()).toMatchObject({ unverified: true, failed: false });
    expect(resume()?.reason).toContain("確認できなかったため、再開を保留");
    // 1 回目は 1 分後、2 回目はその 2 分後
    setSystemTime(start + 65_000);
    await poll();
    expect(state.calls).toBe(2);
    setSystemTime(start + 150_000);
    await poll();
    expect(state.calls).toBe(2);
    expect(queued()).toHaveLength(0);
    expect(ctx.row().proposal.waiting).toBeDefined();
    setSystemTime(start + 200_000);
    await poll();
    await poll();
    expect(state.calls).toBe(3);
    expect(queued()).toHaveLength(1);
    expect(ctx.row().proposal.waiting).toBeUndefined();
  } finally {
    setSystemTime();
  }
});

test("確かめ直して質問が見つかったら、利用者が答えるまで待ち、既存の条件がそろってから一度だけ再開する", async () => {
  const { db, a, set, queued, target, task, ...ctx } = setup();
  await ctx.waiting([a.id]);
  // answer() の本文を質問とみなす
  ctx.answer();
  set(a.id, "done");
  const { state, extract } = scripted([null, ["前提を待ちます"], []]);
  const auto = ctx.startWithInbox(extract);
  const poll = async () => {
    await auto.poll();
    await Bun.sleep(1);
    await auto.poll();
  };
  const reason = () => auto.status(ctx.id)?.resumes[0]?.reason;
  await poll();
  expect(reason()).toContain("再開を保留");
  // 担当の会話を開いたときなど、間隔を待たずに確かめ直した
  await auto.inbox.collect(target.id, ctx.chats, extract);
  await poll();
  expect(reason()).toBe("依頼先の会話が利用者の回答を待っています");
  expect(queued()).toHaveLength(0);
  // 利用者が答え、担当がもう一度答えた。新しい回答も確かめ、要確認の間は再開しない
  unwrap(
    ctx.chats.saveMessage(target.id, { id: "reply", role: "user", parts: [] }),
  );
  ctx.answer();
  set(task.id, "needs_review");
  await poll();
  expect(state.calls).toBe(3);
  expect(reason()).toContain("確認待ち");
  expect(queued()).toHaveLength(0);
  set(task.id, "in_progress");
  await Promise.all([poll(), poll()]);
  expect(queued()).toHaveLength(1);
});

test("質問を確かめられないまま再起動しても、質問なしとは扱わない", async () => {
  const { a, set, queued, ...ctx } = setup();
  await ctx.waiting([a.id]);
  ctx.answer();
  set(a.id, "done");
  for (let i = 0; i < 2; i++) {
    const auto = ctx.startWithInbox(scripted([null]).extract);
    auto.recover();
    await auto.poll();
    await Bun.sleep(1);
    await auto.poll();
    expect(queued()).toHaveLength(0);
    expect(auto.status(ctx.id)?.resumes[0]?.unverified).toBe(true);
  }
});
