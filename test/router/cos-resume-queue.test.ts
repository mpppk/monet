import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import { chats, messages, queuedMessages, tasks } from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  cosTools,
  createCosDelegations,
} from "../../src/task/cos-delegations.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

const PAUSED = "委任先の予約が一時停止中";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

/** 担当に止まった予約が 2 件あり、同じ担当への提案を自動委任に登録した状態。 */
async function setup(maxConcurrent?: number) {
  const ctx = createTestContext({
    query: createScriptedQuery(),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
  const { db, context, registry } = ctx;
  const { queue } = context;
  const service = createCosDelegations(
    db,
    context.tasks,
    createThreadSubmit({
      chats: context.chats,
      tasks: context.tasks,
      queue,
      chatService: context.chatService,
      environments: context.environments,
      preferences: context.preferences,
      agents: () => TEST_AGENTS,
      cwd: "/tmp",
      dispatch: (id) => context.queueDispatcher.dispatch(id),
    }),
  );
  const limits = createRateLimitRepository(db);
  const quota = (status: "allowed" | "rejected") =>
    unwrap(
      limits.save({
        status,
        observedAt: Date.now(),
        resetsAt: null,
        windows: [],
        rateLimitType: null,
      }),
    );
  quota("allowed");
  const cosAuto = createCosAuto(
    db,
    service,
    context.preferences,
    limits,
    "/tmp",
    (n) => registry.hasCapacity(n),
  );
  const client = createRouterClient(router, {
    context: { ...context, cosDelegations: service, cosAuto },
  });
  const environment = async (name: string) => {
    const env = await client.environments.create({
      name,
      directories: ["/tmp"],
    });
    const cos = await client.environments.openCos({ id: env.id });
    return { env: env.id, cos: cos.id };
  };
  const { env, cos } = await environment("仕事");
  const task = await client.tasks.create({ name: "認証", environmentId: env });
  const worker = await client.chats.create({ taskId: task.id });
  // 依頼の出どころになる質問
  db.insert(messages)
    .values({
      id: crypto.randomUUID(),
      chatId: cos,
      seq: 0,
      role: "user",
      parts: [],
    })
    .run();
  const pause = (chatId: string, texts: string[]) => {
    for (const text of texts)
      unwrap(
        queue.add({
          id: crypto.randomUUID(),
          chatId,
          parts: [{ type: "text", text }],
        }),
      );
    unwrap(queue.setPaused(chatId, true));
  };
  pause(worker.id, ["予約1", "予約2"]);
  await cosTools(db, cos).propose({
    title: "後続",
    prompt: "後続の依頼",
    background: "背景",
    sources: "出典",
    completion: "完了条件",
    exclusions: "対象外",
    task_id: task.id,
    chat_id: worker.id,
  });
  const requestId = service.list(cos)[0]?.id ?? "";
  cosAuto.configure(cos, {
    kind: "add",
    requestId,
    after: null,
    worktree: false,
    revision: 0,
  });
  const waiting = () => cosAuto.status(cos)?.waiting[0];
  /** 画面で確かめた内容。 */
  const seen = async (chatId = worker.id) =>
    (await client.queue.list({ chatId })).items.map(({ id, updatedAt }) => ({
      id,
      updatedAt,
    }));
  const resume = async (
    items: Awaited<ReturnType<typeof seen>>,
    input: { id?: string; requestId?: string; workerId?: string } = {},
  ) =>
    client.cos.resumeQueue({
      id: cos,
      requestId,
      workerId: worker.id,
      items,
      ...input,
    });
  /** 担当に送った発話（送った順）。 */
  const sent = async () =>
    (await client.chats.get({ id: worker.id })).messages.flatMap((m) =>
      m.role === "user"
        ? (m.parts as { text?: string }[]).map((p) => p.text?.split("\n")[0])
        : [],
    );
  /** 何も送らず、一時停止のままか。 */
  const untouched = async () => {
    expect(await sent()).toEqual([]);
    expect((await client.queue.list({ chatId: worker.id })).paused).toBe(true);
  };
  const setWorker = (values: Partial<typeof chats.$inferInsert>) =>
    db.update(chats).set(values).where(eq(chats.id, worker.id)).run();
  const setTask = (values: Partial<typeof tasks.$inferInsert>) =>
    db.update(tasks).set(values).where(eq(tasks.id, task.id)).run();
  return {
    ...ctx,
    client,
    cosAuto,
    env,
    cos,
    worker,
    requestId,
    quota,
    environment,
    service,
    queue,
    pause,
    waiting,
    seen,
    resume,
    sent,
    untouched,
    setWorker,
    setTask,
  };
}

test("委任先の止まった予約が原因なら理由を分けて示し、再開すると予約を順に送ってから後続を一度だけ始める", async () => {
  const { cosAuto, worker, waiting, seen, resume, sent, service, cos } =
    await setup();
  // 同時実行数が既定の 1 件でも、委任先自身を「同時実行の上限」に数えない
  expect(waiting()).toMatchObject({
    reason: PAUSED,
    pausedChatId: worker.id,
  });
  await cosAuto.poll();
  expect(service.list(cos)[0]?.chatId).toBeNull();

  await resume(await seen());
  // 送っている間は、ふつうの待機に戻る
  expect(waiting()?.pausedChatId).toBeNull();
  expect(waiting()?.reason).toBe("同時実行の上限に達しています");
  await waitFor(async () => {
    await cosAuto.poll();
    return (await sent()).length === 3;
  }, 15_000);
  await cosAuto.poll();
  expect(await sent()).toEqual(["予約1", "予約2", "後続の依頼"]);
  expect(service.list(cos)[0]).toMatchObject({
    chatId: worker.id,
    error: null,
  });
}, 20_000);

test("連打や別の画面から同時に再開しても、受け付けるのは一度だけで、予約を重ねて送らない", async () => {
  const { seen, resume, sent, queue, worker } = await setup();
  const items = await seen();
  const results = await Promise.allSettled([
    resume(items),
    resume(items),
    resume(items),
  ]);
  expect(results.map((r) => r.status).sort()).toEqual([
    "fulfilled",
    "rejected",
    "rejected",
  ]);
  await waitFor(async () => unwrap(queue.list(worker.id)).length === 0, 15_000);
  expect(await sent()).toEqual(["予約1", "予約2"]);
}, 20_000);

test("確認したあとに予約が変わっていれば、再開せずに止めたままにする", async () => {
  const { client, db, seen, resume, untouched, queue, worker, pause } =
    await setup();
  const [first, second] = await seen();
  if (!first || !second) throw Error();
  const refused = async (items: (typeof first)[]) => {
    await expect(resume(items)).rejects.toThrow("予約の内容が変わった");
    await untouched();
  };
  // 一部だけ・順番違い・別の予約
  await refused([first]);
  await refused([second, first]);
  await refused([first, { id: crypto.randomUUID(), updatedAt: 0 }]);

  await Bun.sleep(5);
  await client.queue.update({ id: first.id, text: "書き換え" });
  await refused([first, second]);
  const edited = await seen();
  pause(worker.id, ["追加"]);
  await refused(edited);
  const added = await seen();
  await client.queue.remove({ id: second.id });
  await refused(added);

  // 送信済みか分からない予約は、担当の会話で選んでもらう
  db.update(queuedMessages)
    .set({ status: "held" })
    .where(eq(queuedMessages.id, first.id))
    .run();
  await expect(resume(await seen())).rejects.toThrow("送信済みか確認できない");
  await untouched();
  expect(unwrap(queue.list(worker.id))).toHaveLength(2);
});

test("作業場所の重複・同時実行の上限・保留などの理由と区別し、その間は再開を受け付けない", async () => {
  const ctx = await setup();
  const { client, cosAuto, env, seen, resume, waiting, untouched } = ctx;
  const items = await seen();
  const blockedBy = async (reason: string) => {
    expect(waiting()?.reason).toContain(reason);
    expect(waiting()?.pausedChatId).toBeNull();
    await expect(resume(items)).rejects.toThrow("待機の状況が変わった");
    await untouched();
  };
  const other = await client.chats.create({});
  const setOther = (status: "running" | "idle") =>
    ctx.db
      .update(chats)
      .set({ status, cwd: "/tmp" })
      .where(eq(chats.id, other.id))
      .run();

  // ほかの会話が同じ場所で動いている
  setOther("running");
  await blockedBy("作業場所が重なる");
  setOther("idle");
  expect(waiting()?.reason).toBe(PAUSED);
  // ほかの会話の予約が止まっている。委任先の予約とは扱わない
  ctx.pause(other.id, ["別の予約"]);
  await blockedBy("作業場所が重なる");
  await expect(
    resume(await seen(other.id), { workerId: other.id }),
  ).rejects.toThrow("待機の状況が変わった");
  expect((await client.queue.list({ chatId: other.id })).paused).toBe(true);
  for (const item of await seen(other.id))
    await client.queue.remove({ id: item.id });

  // 同じ環境の別の担当が、同時実行数を使い切っている
  const task = await client.tasks.create({ name: "別件", environmentId: env });
  const busy = await client.chats.create({ taskId: task.id });
  ctx.db
    .update(chats)
    .set({ status: "running", cwd: "/var/empty" })
    .where(eq(chats.id, busy.id))
    .run();
  await blockedBy("同時実行の上限");
  cosAuto.saveSettings(env, { limit: 2, worktree: false, events: true });
  expect(waiting()?.reason).toBe(PAUSED);

  // 委任先が動いているなら、止まった予約のせいにしない
  ctx.setWorker({ status: "running" });
  await blockedBy("同時実行の上限");
  ctx.setWorker({ status: "error" });
  await blockedBy("会話でエラーが発生しました");
  ctx.setWorker({ status: "idle" });
  ctx.setTask({ status: "on_hold" });
  await blockedBy("保留中");
  ctx.setTask({ status: "needs_review" });
  await blockedBy("確認待ち");
  ctx.setTask({ status: "in_progress" });
  ctx.quota("rejected");
  await blockedBy("利用枠が不足");
  ctx.quota("allowed");
  expect(waiting()?.reason).toBe(PAUSED);
});

test("別の環境の CoS・待機していない提案・移動やアーカイブした担当からは再開できない", async () => {
  const ctx = await setup();
  const { seen, resume, untouched, cos, requestId } = ctx;
  const items = await seen();
  const other = await ctx.environment("個人");
  const refused = async (input: Parameters<typeof resume>[1] = {}) => {
    await expect(resume(items, input)).rejects.toThrow("待機の状況が変わった");
    await untouched();
  };
  await refused({ id: other.cos });
  await refused({ id: ctx.worker.id });
  await refused({ requestId: crypto.randomUUID() });
  ctx.setTask({ environmentId: other.env });
  await refused();
  ctx.setTask({ environmentId: ctx.env });
  ctx.setWorker({ archivedAt: new Date() });
  await refused();
  ctx.setWorker({ archivedAt: null });
  ctx.cosAuto.configure(cos, { kind: "remove", requestId });
  await refused();
});

test("全体の上限に達しているときに再開しても、空いてから一度だけ順に送る", async () => {
  const { registry, queue, worker, seen, resume, sent, context, waiting } =
    await setup(1);
  let end = () => {};
  const runner = unwrap(
    registry.start(crypto.randomUUID(), () => {
      return new ReadableStream({
        start: (controller) => {
          end = () => controller.close();
        },
      });
    }),
  );
  const items = await seen();
  await resume(items);
  expect(await sent()).toEqual([]);
  expect(waiting()?.pausedChatId).toBeNull();
  await expect(resume(items)).rejects.toThrow("待機の状況が変わった");
  end();
  await runner.done;
  context.queueDispatcher.dispatchAll();
  await waitFor(async () => unwrap(queue.list(worker.id)).length === 0, 15_000);
  expect(await sent()).toEqual(["予約1", "予約2"]);
}, 20_000);

test("上限 4 件で、生成中が 2 件・予約の停止だけが 2 件なら、別の作業場所の提案を始める", async () => {
  const ctx = await setup();
  const { client, db, cosAuto, env, cos, service, queue } = ctx;
  cosAuto.saveSettings(env, { limit: 4, worktree: false, events: true });
  const chat = async (
    name: string,
    values: Partial<typeof chats.$inferInsert> = {},
  ) => {
    const task = await client.tasks.create({ name, environmentId: env });
    const { id } = await client.chats.create({ taskId: task.id });
    const cwd = `/var/empty/${name}`;
    db.update(chats)
      .set({ cwd, ...values })
      .where(eq(chats.id, id))
      .run();
    return { id, cwd, taskId: task.id };
  };
  const set = (id: string, values: Partial<typeof chats.$inferInsert>) =>
    db.update(chats).set(values).where(eq(chats.id, id)).run();
  await chat("生成中", { status: "running" });
  await chat("承認待ち", { status: "awaiting_approval" });
  // 予約の停止は、setup の担当と、完了したタスクの担当の 2 件
  const finished = await chat("完了済み");
  ctx.pause(finished.id, ["残った予約"]);
  db.update(tasks)
    .set({ status: "done" })
    .where(eq(tasks.id, finished.taskId))
    .run();

  /** 既存の担当への提案を自動委任に登録し、待機理由を返す関数を返す。 */
  const register = async (title: string, target: typeof finished) => {
    await cosTools(db, cos).propose({
      title,
      prompt: title,
      background: "背景",
      sources: "出典",
      completion: "完了条件",
      exclusions: "対象外",
      task_id: target.taskId,
      chat_id: target.id,
    });
    const row = () =>
      service.list(cos).find((item) => item.proposal.title === title);
    const requestId = row()?.id ?? "";
    cosAuto.configure(cos, {
      kind: "add",
      requestId,
      after: null,
      worktree: false,
      revision: 0,
    });
    const waiting = () =>
      cosAuto.status(cos)?.waiting.find((item) => item.id === requestId);
    return { row, waiting };
  };
  const free = await chat("空き");
  const next = await register("空いた枠", free);
  expect(next.waiting()?.reason).toBeNull();

  // 枠を使っていなくても、止まった予約がある作業場所は守る
  set(free.id, { cwd: `${finished.cwd}/src` });
  expect(next.waiting()?.reason).toBe("作業場所が重なるため待機中");
  set(free.id, { cwd: free.cwd });

  // 止まっていない予約は、これまでどおり枠を使う
  const third = await chat("予約中");
  const fourth = await chat("予約中2");
  for (const { id } of [third, fourth])
    unwrap(
      queue.add({
        id: crypto.randomUUID(),
        chatId: id,
        parts: [{ type: "text", text: "予約" }],
      }),
    );
  expect(next.waiting()?.reason).toBe("同時実行の上限に達しています");
  // 上限なら、予約が止まった委任先への提案も上限を示し、再開の対象にしない
  expect(ctx.waiting()).toMatchObject({
    reason: "同時実行の上限に達しています",
    pausedChatId: null,
  });
  // 一時停止の印があっても、生成中なら枠を使う
  set(fourth.id, { status: "running", queuePaused: true });
  await cosAuto.poll();
  expect(next.row()?.chatId).toBeNull();
  set(fourth.id, { status: "idle" });
  expect(next.waiting()?.reason).toBeNull();
  expect(ctx.waiting()?.reason).toBe(PAUSED);

  await cosAuto.poll();
  await cosAuto.poll();
  expect(next.row()).toMatchObject({ chatId: free.id, error: null });
  // 止まった予約は送らず、そのまま残す
  await ctx.untouched();
  expect(unwrap(queue.list(finished.id))).toHaveLength(1);

  // 始めた担当が終わって枠が空けば再開できる。連打しても、予約も後続も一度ずつ送る
  await waitFor(() => ctx.waiting()?.reason === PAUSED, 15_000);
  const items = await ctx.seen();
  const results = await Promise.allSettled([
    ctx.resume(items),
    ctx.resume(items),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  await waitFor(async () => {
    await cosAuto.poll();
    return (await ctx.sent()).length === 3;
  }, 15_000);
  await cosAuto.poll();
  expect(await ctx.sent()).toEqual(["予約1", "予約2", "後続の依頼"]);
  const received = (await client.chats.get({ id: free.id })).messages;
  expect(received.filter((m) => m.role === "user")).toHaveLength(1);
}, 20_000);
