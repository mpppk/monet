import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { asc, eq } from "drizzle-orm";
import { pendingContext } from "../../src/chat/branch-summary.ts";
import { cosChatId } from "../../src/chat/cos.ts";
import {
  isWriteToolName,
  withEventTurnHooks,
} from "../../src/chat/event-turn.ts";
import { senderOf, withSender } from "../../src/chat/message-sender.ts";
import { shownTaskEvents } from "../../src/chat/task-events.ts";
import { threadNoteOf } from "../../src/chat/thread-note.ts";
import { isUserTurn } from "../../src/chat/user-turn.ts";
import { DatabaseError } from "../../src/db/chat-repository.ts";
import {
  chats,
  messages,
  queuedMessages,
  usageRecords,
} from "../../src/db/schema.ts";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { readAuto, saveAuto } from "../../src/task/cos-auto-entries.ts";
import { saveCosDailyReport } from "../../src/task/cos-daily.ts";
import { createCosDelegations } from "../../src/task/cos-delegations.ts";
import {
  changeCosEventOwner,
  changeCosEvents,
  listCosEventStates,
} from "../../src/task/cos-event-store.ts";
import {
  type COS_EVENT_TIMING,
  createCosEvents,
} from "../../src/task/cos-events.ts";
import { cosToolRefusal, createCosTools } from "../../src/task/cos-tools.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}
const until = async (done: () => boolean, message = "") => {
  for (let i = 0; i < 800 && !done(); i++) await Bun.sleep(10);
  expect(done(), message).toBe(true);
};

const setup = (timing: Partial<typeof COS_EVENT_TIMING> = {}) => {
  const scripted = createScriptedQuery();
  /** hold の間は答え始めず、fail なら答えずに失敗する。 */
  const claude = { hold: false, fail: false };
  /** AI に渡した内容。 */
  const sent: string[] = [];
  const query: QueryFunction = (input) => {
    if (claude.fail) throw Error("mock failure");
    const { prompt } = input;
    const stream = scripted({
      ...input,
      prompt:
        typeof prompt === "string"
          ? prompt
          : (async function* () {
              for await (const message of prompt) {
                sent.push(JSON.stringify(message));
                yield message;
              }
            })(),
    });
    const signal = input.options?.abortController?.signal;
    return (async function* () {
      while (claude.hold && signal?.aborted !== true) await Bun.sleep(5);
      if (signal?.aborted !== true) yield* stream;
    })() as unknown as ReturnType<QueryFunction>;
  };
  const ctx = createTestContext({
    query,
    steering: true,
    cosSend: true,
    cosEvents: { quietMs: 0, ...timing },
  });
  const { db, chats, tasks, environments, queue, chatService, context } = ctx;
  const { cosEvents, approvals, registry } = ctx;
  if (!cosEvents) throw Error("cosEvents");
  const env = unwrap(
    environments.createEnvironment({ name: "仕事", directories: ["/tmp"] }),
  ).id;
  const cos = unwrap(
    chats.openCos({ id: cosChatId(env), environmentId: env, cwd: "/tmp" }),
  ).id;
  const task = unwrap(tasks.createTask({ name: "認証", environmentId: env }));
  const worker = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" })).id;
  const submit = createThreadSubmit({
    chats,
    tasks,
    queue,
    chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: "/tmp",
    dispatch: (id) => context.queueDispatcher.dispatch(id),
  });
  const rows = (chatId: string) =>
    db
      .select()
      .from(messages)
      .where(eq(messages.chatId, chatId))
      .orderBy(asc(messages.seq))
      .all();
  const textOf = (parts: readonly unknown[]) =>
    (parts as { type: string; text?: string }[])
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  return {
    ...ctx,
    client: createRouterClient(router, { context }),
    cosEvents,
    claude,
    sent,
    env,
    cos,
    task,
    worker,
    submit,
    rows,
    /** CoS から担当への直接の送信。 */
    ask: (prompt: string, chatId = worker) =>
      submit({
        thread_id: chatId,
        chat_id: chatId,
        prompt,
        cos_chat_id: cos,
      }),
    /** CoS に自動で送った知らせの本文。 */
    reports: () =>
      rows(cos)
        .filter(({ parts }) => senderOf(parts)?.by === "event")
        .map(({ parts }) => textOf(parts)),
    records: () =>
      rows(cos).flatMap(({ parts }) =>
        (threadNoteOf(parts)?.entries ?? []).map(({ text }) => text),
      ),
    /** 画面に出す出来事を、上から順に。自動の報告を始めた知らせの側に出すものは「報告:」を付ける。 */
    shown: () => {
      const saved = rows(cos);
      const { notes, events } = shownTaskEvents(saved);
      return saved.flatMap((message) => [
        ...(notes.get(message)?.entries ?? []).map(({ text }) => text),
        ...(events.get(message)?.entries ?? []).map(
          ({ text }) => `報告: ${text}`,
        ),
      ]);
    },
    state: () => listCosEventStates(db).find((item) => item.env === env)?.state,
    /** 会話の生成が終わり、後始末も済むまで待つ。 */
    idle: async (id: string) => {
      await until(() => registry.get(id) === undefined, `${id} の終了`);
      await Bun.sleep(5);
    },
    approvals,
  };
};
type Setup = ReturnType<typeof setup>;
const pending = ({ state }: Setup) =>
  (state()?.pending ?? []).map(({ kind }) => kind);

test("CoS の依頼に担当が答え終えると 1 回だけ報告し、その回答では変更も送信もできない", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  expect(pending(s)).toEqual(["finished"]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toEqual([
    "依頼先の会話とタスクの状況が変わりました。\n- 「認証」の会話「調べて」: 回答が終わりました",
  ]);
  expect(s.state()).toMatchObject({
    pending: [],
    watching: {},
    inflight: null,
  });

  const question = s.rows(s.cos).find(({ role }) => role === "user");
  const turn = { questionId: question?.id ?? "", mixed: () => false };
  expect(isUserTurn(s.db, s.cos, turn)).toBe(false);
  for (const [name, input] of [
    ["update_task", { task_id: s.task.id, status: "done" }],
    ["create_task", { name: "勝手な起票" }],
    ["send_to_thread", { chat_id: s.worker, prompt: "続けて" }],
  ] as const)
    expect(cosToolRefusal(s.db, s.cos, turn, name, input)).toContain(
      "変更も送信もできません",
    );
  expect(cosToolRefusal(s.db, s.cos, turn, "propose_work", {})).toBeUndefined();
  // 使用量で、利用者との会話と見分けられる
  expect(
    s.db
      .select({ kind: usageRecords.kind })
      .from(usageRecords)
      .where(eq(usageRecords.chatId, s.cos))
      .all(),
  ).toEqual([{ kind: "cos-event" }]);
});

test("委任で始めた担当は報告し、利用者が続けたやり取りと停止は未読にせず記録だけにする", async () => {
  const s = setup();
  unwrap(
    s.chats.saveMessage(s.cos, {
      id: "依頼",
      role: "user",
      parts: [{ type: "text", text: "整理して" }],
    }),
  );
  const delegations = createCosDelegations(s.db, s.tasks, s.submit);
  const tools = createCosTools(s.db, s.cos, undefined, undefined);
  await tools
    .find(({ name }) => name === "propose_work")
    ?.run({
      title: "調査",
      prompt: "調べる",
      background: "背景",
      sources: "出典",
      completion: "完了",
      exclusions: "対象外",
      task_id: s.task.id,
    });
  const [job] = delegations.list(s.cos);
  s.claude.hold = true;
  expect(delegations.act(s.cos, job?.id ?? "", false)).toEqual({ error: null });
  const chatId = delegations.list(s.cos)[0]?.chatId ?? "";
  // 委任と会話が結び付いたあとで、見守りを始める
  await until(() => s.state()?.watching[chatId] !== undefined);
  s.claude.hold = false;
  await s.idle(chatId);
  expect(pending(s)).toEqual(["finished"]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);

  const unread = () => unwrap(s.chats.getChatRow(s.cos)).unreadToken;
  const before = unread();
  s.submit({ thread_id: chatId, chat_id: chatId, prompt: "利用者の質問" });
  await s.idle(chatId);
  s.claude.hold = true;
  s.submit({ thread_id: chatId, chat_id: chatId, prompt: "もう一度" });
  s.chatService.stop(chatId);
  await s.idle(chatId);
  s.cosEvents.poll();
  expect(s.registry.get(s.cos)).toBeUndefined();
  expect(s.reports()).toHaveLength(1);
  // 同じ担当の記録は、最新のものにまとめる
  expect(s.records().slice(-1)).toEqual([
    "「認証」の会話「調査」: 利用者が回答を止めました",
  ]);
  expect(unread()).toBe(before);
});

test("質問・承認待ちは待ちごとに 1 回だけ、エラーは終わったときに報告する", async () => {
  const s = setup();
  s.ask("選択肢で質問して");
  await until(() => s.approvals.pendingFor(s.worker).length === 1);
  s.cosEvents.onPendingChange(s.worker);
  expect(pending(s)).toEqual(["question"]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  expect(s.reports()[0]).toContain("質問への答えを待っています");
  s.cosEvents.onPendingChange(s.worker);
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(1);

  s.approvals.dismissQuestions(s.worker, "dismissed");
  await s.idle(s.worker);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(2);

  // 送る前に利用者が答えれば、待ちとしては報告しない
  s.ask("承認して");
  await until(() => s.approvals.pendingFor(s.worker).length === 1);
  const [waiting] = s.approvals.pendingFor(s.worker);
  unwrap(
    s.approvals.respond({
      chatId: s.worker,
      approvalId: waiting?.approvalId ?? "",
      behavior: "allow",
    }),
  );
  await s.idle(s.worker);
  expect(pending(s)).toEqual(["finished"]);
  s.cosEvents.poll();
  await s.idle(s.cos);

  s.claude.fail = true;
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.fail = false;
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(4);
  expect(s.reports()[3]).toContain("エラーで止まりました");
});

test("自動の報告は承認を待たずに断り、利用者の予約を止めない", async () => {
  const s = setup();
  s.ask("承認して");
  await until(() => s.approvals.pendingFor(s.worker).length === 1);
  // 台本の Claude は、CoS の指示や知らせの「承認」に反応してコマンドの実行を求める
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.approvals.pendingFor(s.cos)).toEqual([]);
  expect(JSON.stringify(s.rows(s.cos).at(-1)?.parts)).toContain(
    "拒否されました",
  );
  s.approvals.denyAll(s.worker);
  await s.idle(s.worker);
});

test("要確認は利用者以外の操作だけで起動し、変えた会話が答え終わるのを待ってまとめる", async () => {
  const s = setup();
  const set = (
    status: "in_progress" | "needs_review",
    origin: Parameters<typeof s.tasks.updateProgress>[2],
  ) => unwrap(s.tasks.updateProgress(s.task.id, { status }, origin));
  set("needs_review", { source: "kanban" });
  expect(pending(s)).toEqual([]);
  set("in_progress", { source: "mcp" });
  expect(pending(s)).toEqual([]);
  set("needs_review", { source: "chat", chatId: s.cos });
  expect(pending(s)).toEqual([]);

  // 別のプロセス（monet mcp）からの変更
  set("in_progress", { source: "mcp" });
  set("needs_review", { source: "mcp" });
  expect(pending(s)).toEqual(["review"]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);

  // 担当が答えている途中で変えたら、回答の終了と 1 回にまとめる
  set("in_progress", { source: "mcp" });
  s.claude.hold = true;
  s.ask("調べて");
  set("needs_review", { source: "chat", chatId: s.worker });
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(1);
  s.claude.hold = false;
  await s.idle(s.worker);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(2);
  expect(s.reports()[1]).toContain(
    "「認証」 進行中 → 要確認（会話「調べて」）",
  );
  expect(s.reports()[1]).toContain("回答が終わりました");

  // 送る前に利用者が状態を変えたら、起動しない
  set("in_progress", { source: "mcp" });
  set("needs_review", { source: "mcp" });
  set("in_progress", { source: "task_screen" });
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(2);
});

/** CoS への利用者の質問。台本の Claude が、並べたツールを順に呼ぶ。 */
const question = (s: Setup, calls: unknown[] = [["cos_tasks", {}]]) => ({
  chatId: s.cos,
  message: {
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text: `CoSの操作テスト ${JSON.stringify(calls)}` }],
  },
});
const senders = (s: Setup) =>
  s
    .rows(s.cos)
    .filter(({ role }) => role === "user")
    .map(({ parts }) => senderOf(parts)?.by);

test("自動の報告の途中に送った利用者の依頼は、差し込まずに次の独立した回答として実行できる", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.hold = true;
  s.cosEvents.poll();
  expect(s.registry.get(s.cos)).toBeDefined();
  await Bun.sleep(50);
  expect(s.chatService.canSteer(s.cos)).toBe(false);

  const queued = question(s, [
    ["update_task", { task_id: s.task.id, status: "done" }],
  ]);
  await s.client.queue.add(queued);
  await expect(
    s.client.queue.steer({ id: queued.message.id }),
  ).rejects.toThrow();
  // 画面が生成中と気づく前に送ったものも断らず、順番に答える
  const direct = question(s);
  const sending = s.client.chat.send(direct);
  await until(() => s.db.select().from(queuedMessages).all().length === 2);
  s.claude.hold = false;
  await until(() => s.approvals.pendingFor(s.cos).length === 1);
  unwrap(
    s.approvals.respond({
      chatId: s.cos,
      approvalId: s.approvals.pendingFor(s.cos)[0]?.approvalId ?? "",
      behavior: "allow",
    }),
  );
  s.claude.hold = true;
  const stream = await sending;
  s.claude.hold = false;
  let answer = "";
  for await (const chunk of stream) answer += JSON.stringify(chunk);
  expect(answer).toContain("操作しました");
  await s.idle(s.cos);
  expect(unwrap(s.tasks.getTask(s.task.id)).status).toBe("done");
  expect(senders(s)).toEqual(["event", "user", "user"]);
  expect(
    s
      .rows(s.cos)
      .filter(({ role }) => role === "user")
      .slice(1),
  ).toEqual([
    expect.objectContaining({ id: queued.message.id }),
    expect.objectContaining({ id: direct.message.id }),
  ]);
});

test("自動の報告を止めても利用者の予約は送り、予約があれば報告より先に送る", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.hold = true;
  s.cosEvents.poll();
  await s.client.queue.add(question(s));
  s.chatService.stop(s.cos);
  await until(() => s.db.select().from(queuedMessages).all().length === 0);
  s.claude.hold = false;
  await s.idle(s.cos);
  expect(s.state()?.inflight).toBeNull();

  // 一時停止中の予約が残っていれば、報告は待つ
  unwrap(s.queue.setPaused(s.cos, true));
  await s.client.queue.add(question(s));
  s.ask("調べて");
  await s.idle(s.worker);
  s.cosEvents.poll();
  expect(s.registry.get(s.cos)).toBeUndefined();
  expect(pending(s)).toEqual(["finished"]);
  await s.client.queue.resume({ chatId: s.cos });
  await s.idle(s.cos);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(senders(s)).toEqual(["event", "user", "user", "event"]);
});

test("続けて起きた出来事を 1 回にまとめ、上限を超えた分とオフの間は記録だけにする", async () => {
  const s = setup({ quietMs: 300, limit: 1 });
  const second = unwrap(
    s.chats.createChat({ taskId: s.task.id, cwd: "/tmp" }),
  ).id;
  s.ask("一つ目");
  s.ask("二つ目", second);
  await Promise.all([s.idle(s.worker), s.idle(second)]);
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(0);
  await Bun.sleep(320);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  expect(s.reports()[0]).toContain("一つ目");
  expect(s.reports()[0]).toContain("二つ目");

  s.ask("三つ目");
  await s.idle(s.worker);
  await Bun.sleep(320);
  s.cosEvents.poll();
  expect(s.registry.get(s.cos)).toBeUndefined();
  expect(s.records().at(-1)).toContain("自動の報告の上限に達しました");
  expect(pending(s)).toEqual([]);

  saveAuto(s.db, s.env, { ...readAuto(s.db, s.env), events: false });
  s.ask("四つ目");
  await s.idle(s.worker);
  expect(pending(s)).toEqual([]);
  expect(s.records().at(-1)).toBe(
    "「認証」の会話「一つ目」: 回答が終わりました",
  );
  unwrap(
    s.tasks.updateProgress(
      s.task.id,
      { status: "needs_review" },
      { source: "mcp" },
    ),
  );
  expect(pending(s)).toEqual([]);
});

test("再起動しても、未処理のイベントを失わず、答え終えたものは繰り返さない", async () => {
  const s = setup();
  const restart = () => {
    const events = createCosEvents({
      db: s.db,
      registry: s.registry,
      approvals: s.approvals,
      send: s.chatService.send,
      timing: { quietMs: 0 },
    });
    events.recover();
    return events;
  };
  // まだ送っていない分は残る
  s.ask("調べて");
  await s.idle(s.worker);
  restart();
  expect(pending(s)).toEqual(["finished"]);
  // 取り出してから送る前に終わった分は戻る
  const [event] = s.state()?.pending ?? [];
  if (!event) throw Error("event");
  const taken = (messageId: string, retries = 0) =>
    changeCosEvents(s.db, s.env, (state) => {
      state.pending = [];
      state.inflight = { messageId, events: [{ ...event, retries }] };
    });
  taken("送っていない");
  restart();
  expect(s.state()).toMatchObject({
    inflight: null,
    pending: [{ retries: 0 }],
  });
  // 答えている途中で終わった分は 1 回だけ送り直す
  const save = (id: string, role: "user" | "assistant", metadata?: object) =>
    unwrap(
      s.chats.saveMessage(s.cos, {
        id,
        role,
        parts: withSender([{ type: "text", text: id }], undefined),
        ...(metadata === undefined ? {} : { metadata }),
      }),
    );
  save("途中", "user");
  save("途中の回答", "assistant", { aborted: true });
  taken("途中");
  restart();
  expect(s.state()?.pending).toMatchObject([{ retries: 1 }]);
  taken("途中", 1);
  restart();
  expect(pending(s)).toEqual([]);
  expect(s.records().at(-1)).toContain("自動の報告が途切れました");
  // 答え終えていれば繰り返さない
  save("済み", "user");
  save("済みの回答", "assistant");
  taken("済み");
  restart();
  expect(s.state()).toMatchObject({ inflight: null, pending: [] });

  // 担当が答えている途中で終わった分は、起動し直したあとに知らせる
  unwrap(
    s.chats.saveMessage(s.worker, {
      id: "止まった依頼",
      role: "user",
      parts: withSender([{ type: "text", text: "調べて" }], {
        by: "cos",
        chatId: s.cos,
      }),
    }),
  );
  changeCosEvents(s.db, s.env, (state) => {
    state.watching = {
      [s.worker]: { questionId: "止まった依頼", approvals: [] },
    };
  });
  unwrap(s.chats.setStatus(s.worker, "running"));
  const events = restart();
  expect(pending(s)).toEqual(["interrupted"]);
  expect(unwrap(s.chats.getChatRow(s.worker)).status).toBe("idle");
  events.poll();
  await s.idle(s.cos);
  restart();
  expect(pending(s)).toEqual([]);
  expect(s.reports()).toEqual([
    expect.stringContaining("回答が途中で止まりました"),
  ]);
});

test("報告の途中で外から要確認になったものは報告のあとに知らせ、報告自身の変更では起動しない", async () => {
  const s = setup();
  const review = (id: string, source: "mcp" | "snooze") =>
    unwrap(s.tasks.updateProgress(id, { status: "needs_review" }, { source }));
  const other = unwrap(
    s.tasks.createTask({ name: "別件", environmentId: s.env }),
  );
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.hold = true;
  s.cosEvents.poll();
  const reporting = s.state()?.inflight?.messageId ?? "";
  review(s.task.id, "mcp");
  review(other.id, "snooze");
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(1);
  s.claude.hold = false;
  await s.idle(s.cos);
  // 利用者が登録した monet mcp で、報告自身が変えた記録
  unwrap(
    s.chats.saveMessage(s.cos, {
      id: "報告の続き",
      role: "assistant",
      parts: [
        {
          type: "dynamic-tool",
          toolName: "mcp__monet__update_task",
          toolCallId: "1",
          state: "output-available",
          input: { task_id: s.task.id, status: "needs_review" },
          output: "ok",
        },
      ],
    }),
  );
  expect(s.state()?.pending).toMatchObject([
    { taskId: s.task.id, during: reporting },
    { taskId: other.id },
  ]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(2);
  expect(s.reports()[1]).toContain("「別件」");
  expect(s.reports()[1]).not.toContain("「認証」");
});

test("複数の承認のうち 1 つに答えても、残りの待ちを報告する", async () => {
  const s = setup();
  s.claude.hold = true;
  s.ask("調べて");
  await until(() => s.state()?.watching[s.worker] !== undefined);
  const ids = ["a", "b"];
  const events = createCosEvents({
    db: s.db,
    registry: s.registry,
    approvals: {
      pendingFor: (id: string) =>
        id === s.worker
          ? ids.map((approvalId) => ({
              approvalId,
              toolCallId: approvalId,
              toolName: "Bash",
              input: {},
            }))
          : [],
    } as unknown as Parameters<typeof createCosEvents>[0]["approvals"],
    send: s.chatService.send,
    timing: { quietMs: 0 },
  });
  events.onPendingChange(s.worker);
  expect(pending(s)).toEqual(["approval", "approval"]);
  ids.pop();
  events.onPendingChange(s.worker);
  events.poll();
  expect(s.reports()).toHaveLength(1);
  expect(s.reports()[0]).toContain("承認を待っています");
  expect(s.records().join()).not.toContain("その後に対応が進みました");
  s.claude.hold = false;
  await Promise.all([s.idle(s.worker), s.idle(s.cos)]);
});

test("予約が無いのに残った一時停止では、報告の途中の送信を止めない", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  unwrap(s.queue.setPaused(s.cos, true));
  s.claude.hold = true;
  s.cosEvents.poll();
  const sending = s.client.chat.send(question(s));
  await until(() => s.db.select().from(queuedMessages).all().length === 1);
  s.claude.hold = false;
  for await (const _ of await sending);
  await s.idle(s.cos);
  expect(senders(s)).toEqual(["event", "user"]);
});

test("利用者が担当の画面で再生成した回答は、記録だけにする", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  expect(pending(s)).toEqual(["finished"]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  unwrap(s.chatService.regenerate(s.worker));
  await s.idle(s.worker);
  expect(pending(s)).toEqual([]);
  expect(s.state()?.watching).toEqual({});
  // 続けて CoS が依頼すれば、また報告する
  s.ask("続けて");
  await s.idle(s.worker);
  expect(pending(s)).toEqual(["finished"]);
});

test("同じ DB で 2 つ動いていても 1 つだけが報告し、担当が終わればもう 1 つが引き継ぐ", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.hold = true;
  s.cosEvents.poll();
  // 動いている別のプロセス（このテストの親）を模擬する
  const other = createCosEvents({
    db: s.db,
    registry: { get: () => undefined, canStart: () => Result.succeed() },
    approvals: { pendingFor: () => [] },
    send: () => {
      throw Error("担当でないサーバが送った");
    },
    timing: { quietMs: 0 },
    pid: process.ppid,
  });
  const inflight = s.state()?.inflight;
  other.poll();
  expect(s.state()?.inflight).toEqual(inflight ?? null);
  s.claude.hold = false;
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);

  // 担当のプロセスが無くなったら引き継ぎ、途切れた分を復元する
  changeCosEvents(s.db, s.env, (state) => {
    state.inflight = {
      messageId: "送っていない",
      events: inflight?.events ?? [],
    };
  });
  changeCosEventOwner(s.db, (owner) => owner && { ...owner, pid: 2 ** 30 });
  const sent: unknown[] = [];
  createCosEvents({
    db: s.db,
    registry: { get: () => undefined, canStart: () => Result.succeed() },
    approvals: { pendingFor: () => [] },
    send: (input) => {
      sent.push(input);
      return Result.succeed({} as never);
    },
    timing: { quietMs: 0 },
    pid: process.ppid,
  }).poll();
  expect(sent).toHaveLength(1);
});

test("自動の報告では、常に許可した monet mcp からの変更と送信もフックで断る", async () => {
  const call = async (tool_name: string) => {
    const [matcher] = withEventTurnHooks(undefined).PreToolUse ?? [];
    return JSON.stringify(
      await matcher?.hooks[0]?.(
        { hook_event_name: "PreToolUse", tool_name } as never,
        undefined,
        { signal: new AbortController().signal },
      ),
    );
  };
  for (const name of ["update_task", "send_to_thread", "create_tasks"])
    expect(await call(`mcp__monet__${name}`)).toContain("deny");
  for (const name of [
    "mcp__monet__list_tasks",
    "mcp__monet_visuals__visualize",
    "mcp__task__propose_work",
    "Read",
  ])
    expect(await call(name)).toBe("{}");
  expect(isWriteToolName("tool-mcp__monet__update_task")).toBe(true);
  expect(isWriteToolName("mcp__monet__get_task")).toBe(false);
});

test("報告の後始末や送信に失敗しても、再起動せずに次の確認で立て直す", async () => {
  const s = setup();
  s.ask("調べて");
  await s.idle(s.worker);
  const events = s.state()?.pending ?? [];
  // 後始末に失敗して、報告中のまま残った
  changeCosEvents(s.db, s.env, (state) => {
    state.pending = [];
    state.inflight = { messageId: "送っていない", events };
  });
  s.cosEvents.poll();
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(0);
  s.cosEvents.poll();
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  expect(s.state()?.inflight).toBeNull();

  // 送信が例外を投げても、報告中のまま残さない
  s.ask("続けて");
  await s.idle(s.worker);
  createCosEvents({
    db: s.db,
    registry: s.registry,
    approvals: s.approvals,
    send: () => {
      throw Error("送れない");
    },
    timing: { quietMs: 0 },
    onError: () => {},
  }).poll();
  expect(s.state()).toMatchObject({ pending: [], inflight: null });
  expect(s.records().at(-1)).toContain("自動の報告を始められませんでした");
});

test("前の担当と同じ pid が使われていても、引き継いだときに待っている承認を報告する", async () => {
  const s = setup();
  changeCosEventOwner(s.db, () => ({ id: "前", pid: process.ppid, beat: 1 }));
  s.ask("承認して");
  await until(() => s.approvals.pendingFor(s.worker).length === 1);
  await Bun.sleep(5);
  expect(pending(s)).toEqual([]);
  expect(s.records().at(-1)).toContain("承認を待っています");
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(0);
  // 前の担当が居なくなった
  changeCosEventOwner(s.db, (owner) => owner && { ...owner, pid: 2 ** 30 });
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  expect(s.reports()[0]).toContain("承認を待っています");
  s.approvals.denyAll(s.worker);
  await s.idle(s.worker);
});

test("担当の後始末に失敗しても報告し、その間に生成中の報告は途切れたとみなさない", async () => {
  const s = setup();
  const second = unwrap(
    s.chats.createChat({ taskId: s.task.id, cwd: "/tmp" }),
  ).id;
  s.ask("一つ目");
  await s.idle(s.worker);
  s.claude.hold = true;
  s.cosEvents.poll();
  const inflight = s.state()?.inflight ?? null;
  expect(inflight).not.toBeNull();
  // 二つ目の担当は答え終えたが、終わったことを保存できなかった
  unwrap(
    s.chats.saveMessage(second, {
      id: "二つ目",
      role: "user",
      parts: withSender([{ type: "text", text: "調べて" }], {
        by: "cos",
        chatId: s.cos,
      }),
    }),
  );
  unwrap(
    s.chats.saveMessage(second, {
      id: "二つ目の回答",
      role: "assistant",
      parts: [{ type: "text", text: "済み" }],
    }),
  );
  changeCosEvents(s.db, s.env, (state) => {
    state.watching[second] = { questionId: "二つ目", approvals: [] };
  });
  for (let i = 0; i < 4; i++) s.cosEvents.poll();
  expect(s.state()).toMatchObject({
    inflight,
    watching: {},
    pending: [{ kind: "finished", chatId: second }],
  });
  s.claude.hold = false;
  await s.idle(s.cos);
  s.cosEvents.poll();
  await s.idle(s.cos);
  s.cosEvents.poll();
  expect(s.reports()).toHaveLength(2);
});

test("自動の報告を保存できなければ、予約を送らずに止め、報告も送り直さない", async () => {
  const s = setup();
  const save = s.chats.saveMessage;
  s.ask("調べて");
  await s.idle(s.worker);
  s.chats.saveMessage = (id, message, title) =>
    id === s.cos && message.role === "assistant"
      ? Result.fail(new DatabaseError())
      : save(id, message, title);
  s.claude.hold = true;
  s.cosEvents.poll();
  await until(() => s.registry.get(s.cos) !== undefined);
  unwrap(
    s.queue.add({
      id: crypto.randomUUID(),
      chatId: s.cos,
      parts: withSender([{ type: "text", text: "次の質問" }], { by: "user" }),
    }),
  );
  s.claude.hold = false;
  await s.idle(s.cos);
  s.context.queueDispatcher.dispatchAll();
  expect(s.db.select().from(queuedMessages).all()).toHaveLength(1);
  expect(unwrap(s.queue.isPaused(s.cos))).toBe(true);
  s.cosEvents.recover();
  expect(pending(s)).toEqual([]);
  expect(s.reports()).toHaveLength(1);
});

/** 1 日 1 回の報告は、テストを動かす時刻によって始まるので止めておく。 */
const setupWithoutDaily = (timing?: Partial<typeof COS_EVENT_TIMING>) => {
  const s = setup(timing);
  saveCosDailyReport(s.db, { enabled: false, time: "09:00" });
  return s;
};
const change = (
  s: Setup,
  status: "in_progress" | "needs_review" | "on_hold" | "done",
  origin: Parameters<Setup["tasks"]["updateProgress"]>[2],
) => unwrap(s.tasks.updateProgress(s.task.id, { status }, origin));

test("出来事は起きたときに 1 回だけ記録し、報告を始めたら知らせの側に移して、画面にも AI にも重ねない", async () => {
  const s = setupWithoutDaily();
  change(s, "in_progress", { source: "kanban", reason: "着手" });
  change(s, "needs_review", { source: "mcp", reason: "二択の仕様" });
  s.ask("調べて");
  await s.idle(s.worker);
  // AI を起動する前から、起きた順に全部読める
  const plain = "「認証」 未着手 → 進行中（カンバン） / 理由: 着手";
  const review = "「認証」 進行中 → 要確認（MCP） / 理由: 二択の仕様";
  const finished = "「認証」の会話「調べて」: 回答が終わりました";
  expect(s.shown()).toEqual([plain, review, finished]);
  const before = s.rows(s.cos);
  s.cosEvents.poll();
  await s.idle(s.cos);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  expect(s.shown()).toEqual([plain, `報告: ${review}`, `報告: ${finished}`]);
  // 記録は消さず、知らせに書いた分だけを AI に重ねて渡さない
  expect(s.records()).toEqual([plain, review, finished]);
  const event = s.rows(s.cos).find(({ role }) => role === "user");
  const sender = senderOf(event?.parts ?? []);
  if (sender?.by !== "event") throw Error("event");
  const [prompt = "", ...others] = s.sent.filter((text) =>
    text.includes("二択の仕様"),
  );
  expect(others).toEqual([]);
  expect(prompt.split("二択の仕様")).toHaveLength(2);
  expect(prompt.split("理由: 着手")).toHaveLength(2);
  expect(pendingContext(before).join()).toContain("二択の仕様");
  expect(sender.entries?.map(({ statusChange }) => statusChange)).toEqual([
    {
      taskName: "認証",
      beforeStatus: "in_progress",
      afterStatus: "needs_review",
    },
    undefined,
  ]);
  expect(sender.entries?.[1]?.chatId).toBe(s.worker);
});

test("連続する変化は、起動するものとしないものが混ざっても、欠けも重なりもなく残す", async () => {
  const s = setupWithoutDaily();
  const second = unwrap(
    s.chats.createChat({ taskId: s.task.id, cwd: "/tmp" }),
  ).id;
  change(s, "needs_review", { source: "mcp" });
  change(s, "in_progress", { source: "mcp" });
  change(s, "needs_review", { source: "mcp" });
  change(s, "on_hold", { source: "kanban" });
  change(s, "needs_review", { source: "snooze" });
  s.ask("一つ目");
  s.ask("二つ目", second);
  await Promise.all([s.idle(s.worker), s.idle(second)]);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(1);
  const shown = s.shown();
  expect(shown.filter((text) => !text.startsWith("報告: "))).toEqual([
    "「認証」 未着手 → 要確認（MCP）",
    "「認証」 要確認 → 進行中（MCP）",
    "「認証」 進行中 → 要確認（MCP）",
    "「認証」 要確認 → 保留（カンバン）",
  ]);
  expect(shown.filter((text) => text.startsWith("報告: ")).toSorted()).toEqual(
    [
      "報告: 「認証」 保留 → 要確認（スヌーズの終了）",
      "報告: 「認証」の会話「一つ目」: 回答が終わりました",
      "報告: 「認証」の会話「二つ目」: 回答が終わりました",
    ].toSorted(),
  );
  // 報告のあとの通常の変更は、起動せずに続きへ残す
  change(s, "done", { source: "mcp" });
  s.cosEvents.poll();
  expect(s.registry.get(s.cos)).toBeUndefined();
  expect(s.shown().at(-1)).toBe("「認証」 要確認 → 完了（MCP）");
});

test("オフと上限の間も、依頼ごとの結果と要確認を理由付きで残し、起動しない", async () => {
  const s = setupWithoutDaily({ limit: 0 });
  change(s, "needs_review", { source: "mcp", reason: "確認" });
  s.ask("調べて");
  await s.idle(s.worker);
  s.cosEvents.poll();
  const unread = unwrap(s.chats.getChatRow(s.cos)).unreadToken;
  expect(unread).not.toBeNull();
  saveAuto(s.db, s.env, { ...readAuto(s.db, s.env), events: false });
  for (const prompt of ["続けて", "さらに"]) {
    s.ask(prompt);
    await s.idle(s.worker);
  }
  s.claude.fail = true;
  s.ask("調べて");
  await s.idle(s.worker);
  s.claude.fail = false;
  s.cosEvents.poll();
  expect(s.reports()).toEqual([]);
  const worker = "「認証」の会話「調べて」: ";
  expect(s.shown()).toEqual([
    "「認証」 未着手 → 要確認（MCP） / 理由: 確認 / 自動の報告の上限に達しました",
    `${worker}回答が終わりました（自動の報告の上限に達しました）`,
    `${worker}回答が終わりました`,
    `${worker}回答が終わりました`,
    `${worker}エラーで止まりました`,
  ]);
});

test("報告する前に済んだ待ちも残し、同じ回答の承認の待ちは 1 件にまとめる", async () => {
  const s = setupWithoutDaily();
  s.ask("承認して");
  await until(() => s.approvals.pendingFor(s.worker).length === 1);
  s.cosEvents.onPendingChange(s.worker);
  expect(s.shown()).toEqual([
    "「認証」の会話「承認して」: ツール実行の承認を待っています",
  ]);
  s.approvals.denyAll(s.worker);
  await s.idle(s.worker);
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.shown()).toEqual([
    "「認証」の会話「承認して」: ツール実行の承認を待っています（その後に対応が進みました）",
    "報告: 「認証」の会話「承認して」: 回答が終わりました",
  ]);
});

test("送れなかった報告と途切れた報告でも、出来事を欠かさず重ねない", async () => {
  const s = setupWithoutDaily();
  s.ask("調べて");
  await s.idle(s.worker);
  const [event] = s.state()?.pending ?? [];
  if (!event) throw Error("event");
  const finished = "「認証」の会話「調べて」: 回答が終わりました";
  // 途切れてやり直した分は、はじめの知らせにだけ出す
  s.claude.hold = true;
  s.cosEvents.poll();
  const inflight = s.state()?.inflight;
  s.chatService.stop(s.cos);
  await s.idle(s.cos);
  s.claude.hold = false;
  changeCosEvents(s.db, s.env, (state) => {
    state.inflight = inflight ?? null;
  });
  s.cosEvents.recover();
  s.cosEvents.poll();
  await s.idle(s.cos);
  expect(s.reports()).toHaveLength(2);
  expect(s.shown()).toEqual([`報告: ${finished}`]);
  // 知らせを保存できなければ、記録に理由を足して残す
  s.ask("続けて");
  await s.idle(s.worker);
  createCosEvents({
    db: s.db,
    registry: s.registry,
    approvals: s.approvals,
    send: () => {
      throw Error("送れない");
    },
    timing: { quietMs: 0 },
    onError: () => {},
  }).poll();
  expect(s.shown()).toEqual([
    `報告: ${finished}`,
    `${finished}（自動の報告を始められませんでした）`,
  ]);
});

test("利用者が続けて質問したあとに報告を見送っても、見終えた記録で未読にしない", async () => {
  const s = setupWithoutDaily({ limit: 0 });
  s.ask("調べて");
  await s.idle(s.worker);
  for await (const _ of await s.client.chat.send(question(s)));
  await s.idle(s.cos);
  s.db
    .update(chats)
    .set({ unreadToken: null })
    .where(eq(chats.id, s.cos))
    .run();
  s.cosEvents.poll();
  expect(s.shown()[0]).toContain("自動の報告の上限に達しました");
  expect(unwrap(s.chats.getChatRow(s.cos)).unreadToken).toBeNull();
});
