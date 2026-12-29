import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { TurnOrigin } from "../../src/chat/chat-service.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  type MessageSender,
  withSender,
} from "../../src/chat/message-sender.ts";
import { chats as chatTable, messages } from "../../src/db/schema.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { router } from "../../src/router.ts";
import { describeTaskToolApproval } from "../../src/task/chat-tools.ts";
import {
  createCosMessageHold,
  createCosToolGate,
  createCosTools,
  describeCosResume,
} from "../../src/task/cos-tools.ts";
import {
  createQueueResumer,
  type QueueResumeOutcome,
} from "../../src/task/queue-resume.ts";
import {
  pollThreadRequests,
  requestQueueResume,
} from "../../src/task/thread-requests.ts";
import { TASK_TOOL_NAMES } from "../../src/task/tool-names.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

/** すぐ終わる回答になる本文。 */
const text = (label: string) => `${label}\nCoSの操作テスト []`;
type Queues = {
  chat_id: string;
  revision: string;
  paused: boolean;
  pending: number;
  unconfirmed?: number;
}[];

function setup(maxConcurrent?: number) {
  const ctx = createTestContext({
    query: createScriptedQuery(),
    ...(maxConcurrent === undefined ? {} : { maxConcurrent }),
  });
  const { db, chats, tasks, environments, queue, context, wiki, registry } =
    ctx;
  const environment = (name: string) => {
    const env = unwrap(
      environments.createEnvironment({ name, directories: ["/tmp"] }),
    );
    const { id } = unwrap(
      chats.openCos({
        id: cosChatId(env.id),
        environmentId: env.id,
        cwd: "/tmp",
      }),
    );
    return { id: env.id, cos: id };
  };
  const [own, other] = [environment("仕事"), environment("個人")];
  const worker = (environmentId: string, name: string) => {
    const task = unwrap(tasks.createTask({ name, environmentId }));
    const chat = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
    return { task: task.id, id: chat.id };
  };
  const [a, b] = [worker(own.id, "認証"), worker(own.id, "資料")];
  const hidden = worker(other.id, "非公開");
  const add = (chatId: string, label: string, sender?: MessageSender) =>
    unwrap(
      queue.add({
        id: crypto.randomUUID(),
        chatId,
        parts: withSender<unknown>(
          [{ type: "text", text: text(label) }],
          sender,
        ),
      }),
    );
  const pause = (chatId: string, ...labels: string[]) => {
    for (const label of labels) add(chatId, label);
    unwrap(queue.setPaused(chatId, true));
  };
  const resumeQueues = createQueueResumer({
    db,
    queue,
    dispatcher: context.queueDispatcher,
    hold: createCosMessageHold(db),
  });
  const ask = (
    body: string,
    sender: MessageSender | undefined = { by: "user" },
    metadata?: object,
  ): TurnOrigin => {
    const questionId = crypto.randomUUID();
    unwrap(
      chats.saveMessage(own.cos, {
        id: questionId,
        role: "user",
        parts: withSender<unknown>([{ type: "text", text: body }], sender),
        ...(metadata === undefined ? {} : { metadata }),
      } as never),
    );
    return { questionId, mixed: () => false };
  };
  const using = (turn: TurnOrigin | undefined) => {
    const tools = createCosTools(
      db,
      own.cos,
      {
        tasks,
        environments,
        wiki,
        tags: createTagRepository(db),
        submit: undefined,
        resumeQueues,
      },
      turn,
    );
    return async (name: string, args: Record<string, unknown>) => {
      const tool = tools.find((item) => item.name === name);
      if (!tool) throw Error(name);
      const { content, isError } = await tool.run(args);
      return { text: content[0]?.text ?? "", isError: isError === true };
    };
  };
  const call = using(ask("認証の予約を再開して。残りも全部再開して"));
  const listed = async (): Promise<Queues> =>
    JSON.parse((await call("cos_tasks", {})).text).queues ?? [];
  const targets = async (...ids: string[]) =>
    (await listed())
      .filter((q) => ids.includes(q.chat_id))
      .map(({ chat_id, revision }) => ({ chat_id, revision }));
  const resume = async (
    queues: { chat_id: string; revision: string }[],
    quote = "再開して",
    run = call,
  ) => {
    const result = await run("resume_queues", { queues, quote });
    return {
      ...result,
      queues: result.text.startsWith("{")
        ? (JSON.parse(result.text).queues as QueueResumeOutcome[])
        : [],
    };
  };
  /** 送った発話の 1 行目（送った順）。 */
  const sent = (chatId: string) =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(messages.seq)
      .all()
      .filter((m) => m.role === "user")
      .map(
        (m) =>
          (m.parts as { type: string; text?: string }[])
            .find((p) => p.type === "text")
            ?.text?.split("\n")[0],
      );
  const paused = (chatId: string) => unwrap(queue.isPaused(chatId));
  const settled = () => registry.get(a.id) === undefined;
  return {
    ...ctx,
    client: createRouterClient(router, { context }),
    own,
    other,
    a,
    b,
    hidden,
    add,
    pause,
    ask,
    using,
    call,
    listed,
    targets,
    resume,
    resumeQueues,
    sent,
    paused,
    settled,
  };
}

test("cos_tasks は、環境内の担当の予約の停止状態と件数だけを返す", async () => {
  const s = setup();
  expect(await s.listed()).toEqual([]);
  s.pause(s.a.id, "予約1", "予約2");
  s.add(s.b.id, "順番待ち");
  s.pause(s.hidden.id, "漏れる");
  const held = unwrap(s.queue.list(s.a.id))[1];
  unwrap(s.queue.setStatus(held?.id ?? "", "held"));
  expect(await s.listed()).toMatchObject([
    { chat_id: s.a.id, task: "認証", paused: true, pending: 1, unconfirmed: 1 },
    { chat_id: s.b.id, task: "資料", paused: false, pending: 1 },
  ]);
  const all = await s.call("cos_tasks", {});
  expect(all.text).not.toContain("漏れる");
  expect(all.text).not.toContain("予約1");
  // 本文は、会話を選んだときだけ返す
  for (const args of [{ task_id: s.a.task }, { chat_id: s.a.id }]) {
    const { text: detail } = await s.call("cos_tasks", args);
    const parsed = JSON.parse(detail);
    expect((parsed.threads?.[0] ?? parsed).queue).toMatchObject({
      paused: true,
      items: [
        { text: text("予約1") },
        { state: "送信済みか不明", text: text("予約2") },
      ],
    });
  }
  // アーカイブしたタスクの担当は、依頼先にならないので出さない
  unwrap(s.tasks.setArchived(s.a.task, true));
  expect((await s.listed()).map((q) => q.chat_id)).toEqual([s.b.id]);
});

test("指定した会話だけを、並び順のまま一度ずつ再開する", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1", "予約2");
  s.pause(s.b.id, "対象外");
  const targets = await s.targets(s.a.id);
  const [first, second] = await Promise.all([
    s.resume([...targets, ...targets]),
    s.resume(targets),
  ]);
  expect(first).toMatchObject({
    isError: false,
    queues: [{ chat_id: s.a.id, task: "認証", result: "resumed" }],
  });
  expect(first.queues).toHaveLength(1);
  // 同時に頼んでも、再開は一度だけ
  expect(second.queues).toMatchObject([{ result: "skipped" }]);
  await waitFor(() => s.sent(s.a.id).length === 2 && s.settled());
  expect(s.sent(s.a.id)).toEqual(["予約1", "予約2"]);
  expect(unwrap(s.queue.list(s.a.id))).toEqual([]);
  expect(s.sent(s.b.id)).toEqual([]);
  expect(s.paused(s.b.id)).toBe(true);
});

test("まとめて再開すると、できなかった会話の理由も会話ごとに返す", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1");
  s.pause(s.b.id, "予約A", "不明");
  s.pause(s.hidden.id, "非公開");
  const unknown = unwrap(s.queue.list(s.b.id))[1];
  unwrap(s.queue.setStatus(unknown?.id ?? "", "held"));
  const result = await s.resume([
    ...(await s.targets(s.a.id, s.b.id)),
    { chat_id: s.hidden.id, revision: "x" },
    { chat_id: "no-such-chat", revision: "x" },
  ]);
  expect(result.isError).toBe(false);
  expect(
    Object.fromEntries(result.queues.map((q) => [q.chat_id, q.result])),
  ).toEqual({
    [s.a.id]: "resumed",
    [s.b.id]: "failed",
    [s.hidden.id]: "failed",
    "no-such-chat": "failed",
  });
  const messageOf = (id: string) =>
    result.queues.find((q) => q.chat_id === id)?.message;
  expect(messageOf(s.b.id)).toContain("送信済みか確認できない予約");
  // 別の環境の会話は、存在しない会話と区別できない
  const { chat_id: _a, ...foreign } =
    result.queues.find((q) => q.chat_id === s.hidden.id) ?? {};
  const { chat_id: _b, ...missing } = result.queues.at(-1) ?? {};
  expect(foreign).toEqual(missing as never);
  await waitFor(() => s.sent(s.a.id).length === 1);
  for (const id of [s.b.id, s.hidden.id]) {
    expect(s.sent(id)).toEqual([]);
    expect(s.paused(id)).toBe(true);
  }
});

test("確かめたあとで予約が変わった・再開済み・担当が移った場合は再開しない", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1");
  const before = await s.targets(s.a.id);
  s.add(s.a.id, "あとから");
  expect(await s.resume(before)).toMatchObject({
    isError: true,
    queues: [
      { result: "failed", message: expect.stringContaining("変わった") },
    ],
  });
  expect(s.sent(s.a.id)).toEqual([]);

  const targets = await s.targets(s.a.id);
  unwrap(s.tasks.setEnvironment(s.a.task, s.other.id));
  expect(
    s.resumeQueues({
      cos_chat_id: s.own.cos,
      question_id: "q",
      resume_queues: targets,
    }),
  ).toMatchObject([{ result: "failed" }]);
  expect((await s.resume(targets)).isError).toBe(true);
  expect(s.paused(s.a.id)).toBe(true);
  unwrap(s.tasks.setEnvironment(s.a.task, s.own.id));

  // 画面で先に再開した
  await s.client.queue.resume({ chatId: s.a.id });
  await waitFor(() => s.sent(s.a.id).length === 2 && s.settled());
  expect((await s.resume(targets)).queues).toMatchObject([
    { result: "skipped" },
  ]);
  expect(s.sent(s.a.id)).toEqual(["予約1", "あとから"]);
});

test("別の環境の CoS からの予約は、内容を見ていない CoS からは再開しない", async () => {
  const s = setup();
  s.pause(s.a.id, "利用者の予約");
  s.add(s.a.id, "別の環境から", { by: "cos", chatId: s.other.cos });
  const result = await s.resume(await s.targets(s.a.id));
  expect(result.queues).toMatchObject([
    { result: "failed", message: expect.stringContaining("別の環境の CoS") },
  ]);
  expect(s.sent(s.a.id)).toEqual([]);
  expect(s.paused(s.a.id)).toBe(true);
});

test("担当の生成中や同時生成の上限では、再開だけして、空いたら順に送る", async () => {
  const s = setup(1);
  const running = async (chatId: string) => {
    unwrap(
      s.chatService.send({
        chatId,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "CoSの操作テスト 待つ" }],
        },
      }),
    );
  };
  await running(s.b.id);
  s.pause(s.a.id, "予約1", "予約2");
  const result = await s.resume(await s.targets(s.a.id));
  expect(result.queues).toMatchObject([
    {
      result: "resumed",
      remaining: 2,
      message: expect.stringContaining("枠が空くと"),
    },
  ]);
  await waitFor(() => s.sent(s.a.id).length === 2 && s.settled());
  expect(s.sent(s.a.id)).toEqual(["予約1", "予約2"]);
});

test("利用者が今回の発言で頼んだときだけ再開し、自動の通知・引用・AI の文面では断る", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1");
  const targets = await s.targets(s.a.id);
  const gate = createCosToolGate(s.db);
  const refused = async (turn: TurnOrigin | undefined, quote = "再開して") => {
    const result = await s.resume(targets, quote, s.using(turn));
    expect(result.isError).toBe(true);
    expect(s.sent(s.a.id)).toEqual([]);
    expect(s.paused(s.a.id)).toBe(true);
    // 承認を求める前にも、同じ理由で断る
    expect(
      gate({ chatId: s.own.cos, turn }, TASK_TOOL_NAMES.resumeQueues, {
        queues: targets,
        quote,
      }),
    ).toBeString();
  };
  await refused(undefined);
  // 担当の回答終了などの自動の通知、ルーティン、別の会話の AI
  await refused(s.ask("再開して", { by: "event", targets: [] } as never));
  await refused({ ...s.ask("再開して"), mixed: () => true });
  await refused(s.ask("再開して", { by: "cos", chatId: s.other.cos }));
  const unsigned = s.ask("再開して");
  s.db
    .update(messages)
    .set({ parts: [{ type: "text", text: "再開して" }] })
    .where(eq(messages.id, unsigned.questionId))
    .run();
  await refused(unsigned);
  // 引用・コードブロックの中の文、発言に無い文
  await refused(s.ask("> 予約を再開して\n\nこれはどういう意味？"));
  await refused(s.ask("```\n予約を再開して\n```\n説明して"));
  await refused(s.ask("予約の状況を教えて"));
  // おすすめの操作から送った、AI が書いた質問
  const suggested = s.ask("予約を再開して");
  s.db
    .update(messages)
    .set({ metadata: { sideRecommendationActionId: "x" } })
    .where(eq(messages.id, suggested.questionId))
    .run();
  await refused(suggested);

  const ok = s.using(s.ask("止まっている予約を再開して"));
  expect((await s.resume(targets, "再開して", ok)).queues).toMatchObject([
    { result: "resumed" },
  ]);
});

test("承認のカードに、再開する担当と件数を出し、別の環境のものは名前を出さない", () => {
  const s = setup();
  s.pause(s.a.id, "予約1", "予約2");
  s.pause(s.hidden.id, "漏れる");
  const detail = describeTaskToolApproval({
    chats: s.chats,
    tasks: s.tasks,
    environments: s.environments,
    cosDb: s.db,
  } as never)(
    TASK_TOOL_NAMES.resumeQueues,
    { queues: [{ chat_id: s.a.id }, { chat_id: s.hidden.id }] },
    s.own.cos,
  );
  expect(detail).toContain("タスク「認証」の担当「新しいスレッド」: 2 件");
  expect(detail).toContain("確認できない会話: 1 件");
  expect(detail).not.toContain("漏れる");
  expect(detail).not.toContain("非公開");
});

test("普段は読み込まず、monet mcp からの依頼でも monet が一度だけ再開する", async () => {
  const s = setup();
  const tool = createCosTools(
    s.db,
    s.own.cos,
    { resumeQueues: s.resumeQueues, submit: undefined } as never,
    undefined,
  ).find(({ name }) => name === "resume_queues");
  expect(tool).toMatchObject({
    alwaysLoad: false,
    annotations: { readOnlyHint: false },
  });
  s.pause(s.a.id, "予約1");
  const request = {
    cos_chat_id: s.own.cos,
    question_id: "q",
    resume_queues: await s.targets(s.a.id),
  };
  const pending = requestQueueResume(s.db, request);
  const submit = () => {
    throw Error("送信ではない");
  };
  pollThreadRequests(s.db, submit, s.resumeQueues);
  pollThreadRequests(s.db, submit, s.resumeQueues);
  expect(await pending).toMatchObject([{ chat_id: s.a.id, result: "resumed" }]);
  await waitFor(() => s.sent(s.a.id).length === 1);
  // monet が動いていない間の依頼は、あとから実行しない
  s.pause(s.b.id, "予約A");
  expect(
    await requestQueueResume(
      s.db,
      { ...request, resume_queues: await s.targets(s.b.id) },
      0,
    ),
  ).toHaveProperty("error");
  pollThreadRequests(s.db, submit, s.resumeQueues);
  expect(s.paused(s.b.id)).toBe(true);
  // CoS の会話でなければ、どの会話も再開しない
  s.db
    .update(chatTable)
    .set({ archivedAt: new Date() })
    .where(eq(chatTable.id, s.own.cos))
    .run();
  expect(s.resumeQueues(request)).toMatchObject([{ result: "failed" }]);
});

test("再開しても送れなければ、理由と対処を CoS にも返し、順番のまま止める", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1", "予約2");
  // 担当の worktree が無い（#1292）
  s.db
    .update(chatTable)
    .set({ cwd: `/tmp/.monet-worktree-${crypto.randomUUID()}` })
    .where(eq(chatTable.id, s.a.id))
    .run();
  const before = unwrap(s.queue.list(s.a.id)).map(({ id }) => id);
  const result = await s.resume(await s.targets(s.a.id));
  expect(result).toMatchObject({
    isError: true,
    queues: [
      {
        result: "failed",
        message: expect.stringContaining("担当の Git worktree がありません"),
      },
    ],
  });
  expect(s.sent(s.a.id)).toEqual([]);
  expect(s.paused(s.a.id)).toBe(true);
  expect(unwrap(s.queue.list(s.a.id)).map(({ id }) => id)).toEqual(before);
});

test("承認のカードには、一覧で省く予約も含めた件数を出す", () => {
  const s = setup();
  s.pause(s.a.id, ...Array.from({ length: 12 }, (_, i) => `予約${i}`));
  expect(
    describeCosResume(s.db, s.own.cos, { queues: [{ chat_id: s.a.id }] }),
  ).toContain("12 件（最初: 予約0");
});

test("同じ依頼では、止め直された会話をもう一度は再開しない", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1");
  expect((await s.resume(await s.targets(s.a.id))).isError).toBe(false);
  await waitFor(() => s.sent(s.a.id).length === 1 && s.settled());
  s.pause(s.a.id, "予約2");
  const again = await s.resume(await s.targets(s.a.id));
  expect(again).toMatchObject({
    isError: true,
    queues: [{ message: expect.stringContaining("すでに一度再開") }],
  });
  expect(s.sent(s.a.id)).toEqual(["予約1"]);
  expect(s.paused(s.a.id)).toBe(true);
  // 改めて頼まれたら再開する
  const next = s.using(s.ask("もう一度再開して"));
  expect(
    (await s.resume(await s.targets(s.a.id), "再開して", next)).isError,
  ).toBe(false);
  await waitFor(() => s.sent(s.a.id).length === 2);
});

test("途中の会話で例外が出ても、先に再開した会話の記録を巻き戻さず、結果を会話ごとに返す", async () => {
  const s = setup();
  s.pause(s.a.id, "予約1");
  s.pause(s.b.id, "予約A");
  const resumer = createQueueResumer({
    db: s.db,
    queue: s.queue,
    dispatcher: s.context.queueDispatcher,
    hold: (chatId) => {
      if (chatId === s.b.id) throw Error("読めない");
      return false;
    },
  });
  const pending = requestQueueResume(s.db, {
    cos_chat_id: s.own.cos,
    question_id: "q",
    resume_queues: [...(await s.targets(s.a.id)), ...(await s.targets(s.b.id))],
  });
  pollThreadRequests(s.db, () => ({ error: "送信ではない" }), resumer);
  expect(await pending).toMatchObject([
    { chat_id: s.a.id, result: "resumed" },
    { chat_id: s.b.id, result: "failed" },
  ]);
  await waitFor(() => s.settled());
  expect(s.sent(s.a.id)).toEqual(["予約1"]);
  expect(unwrap(s.queue.list(s.a.id))).toEqual([]);
  expect(s.sent(s.b.id)).toEqual([]);
  expect(s.paused(s.b.id)).toBe(true);
});
