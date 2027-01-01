import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { asc, eq } from "drizzle-orm";
import { cosChatId, cosInstructions } from "../../src/chat/cos.ts";
import { senderOf } from "../../src/chat/message-sender.ts";
import { createRateLimitRepository } from "../../src/db/rate-limit-repository.ts";
import { chats as chatTable, messages } from "../../src/db/schema.ts";
import { createCosAuto } from "../../src/task/cos-auto.ts";
import {
  createCosDelegations,
  PROPOSE_WORK_DESCRIPTION,
  PROPOSE_WORK_START_DESCRIPTION,
} from "../../src/task/cos-delegations.ts";
import { type CosToolDeps, createCosTools } from "../../src/task/cos-tools.ts";
import { COS_TASK_LINK_INSTRUCTIONS } from "../../src/task/task-links.ts";
import { createThreadSubmit } from "../../src/task/thread-requests.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext, TEST_AGENTS } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

function unwrap<T>(result: Result.Result<T, unknown>) {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
}

const ASK = "調査と実装を始めてください";

/** 担当の会話が 1 つあるタスクに、CoS のツールで依頼する。 */
function setup() {
  const ctx = createTestContext({ query: createScriptedQuery() });
  const { db, context, chats, tasks, queue, registry, environments } = ctx;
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
  const old = unwrap(chats.createChat({ taskId: task.id, cwd: "/tmp" }));
  const submit = createThreadSubmit({
    chats,
    tasks,
    queue,
    chatService: ctx.chatService,
    environments,
    preferences: context.preferences,
    agents: () => TEST_AGENTS,
    cwd: "/tmp",
    dispatch: (chatId) => context.queueDispatcher.dispatch(chatId),
  });
  const service = createCosDelegations(db, tasks, submit);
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
    (n) => registry.hasCapacity(n),
  );
  auto.saveSettings(env.id, {
    limit: 3,
    worktree: false,
    start: "requested",
    events: false,
  });
  const say = (role: "user" | "assistant", parts: unknown[]) => {
    const messageId = crypto.randomUUID();
    unwrap(chats.saveMessage(id, { id: messageId, role, parts }));
    chats.setStatus(id, role === "user" ? "running" : "idle");
    return messageId;
  };
  /** 利用者が画面から頼み、CoS がそれに答えている状態にする。 */
  const ask = () => {
    const questionId = say("user", [
      { type: "data-sender", data: { by: "user" } },
      { type: "text", text: ASK },
    ]);
    return createCosTools(
      db,
      id,
      { tasks, environments, submit } as unknown as CosToolDeps,
      { questionId, mixed: () => false },
    );
  };
  let tools = ask();
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await tools.find((tool) => tool.name === name)?.run(args);
    const text = result?.content[0]?.text ?? "";
    if (!result || result.isError) throw Error(text);
    // タスクの操作の結果は文章で返る
    return text.startsWith("{") ? JSON.parse(text) : text;
  };
  const row = (title: string) => {
    const found = service.list(id).find((r) => r.proposal.title === title);
    if (!found) throw Error(title);
    return found;
  };
  let quote = false;
  return {
    old: old.id,
    task,
    auto,
    call,
    row,
    /** 以降の提案に start_quote を付けて、確認なしの開始を登録する。 */
    quoteStarts: () => {
      quote = true;
    },
    ask: () => {
      tools = ask();
    },
    /** CoS の回答を終える。 */
    answer: () => say("assistant", [{ type: "text", text: "提案しました" }]),
    propose: async (title: string, chat_id?: string) => {
      await call("propose_work", {
        task_id: task.id,
        ...(chat_id ? { chat_id } : {}),
        title,
        prompt: `${title}をする`,
        background: `${title}の経緯`,
        sources: "議事録",
        completion: "報告",
        exclusions: "マージ",
        ...(quote ? { start_quote: ASK } : {}),
      });
      return row(title).id;
    },
    start: (title: string) => service.act(id, row(title).id, false),
    register: (requestId: string) =>
      auto.configure(id, {
        kind: "add",
        requestId,
        after: null,
        worktree: false,
      }),
    waiting: (requestId: string) =>
      auto.status(id)?.waiting.find((w) => w.id === requestId)?.reason,
    /** タスクの会話。 */
    threads: () =>
      db
        .select()
        .from(chatTable)
        .where(eq(chatTable.taskId, task.id))
        .all()
        .map((chat) => chat.id),
    /** その会話に届いた質問。 */
    questions: (chatId: string) =>
      db
        .select()
        .from(messages)
        .where(eq(messages.chatId, chatId))
        .orderBy(asc(messages.seq))
        .all()
        .filter((m) => m.role === "user")
        .map((m) => ({
          text: (m.parts as { text?: string }[])
            .flatMap((part) => part.text ?? [])
            .join(""),
          by: senderOf(m.parts)?.by,
        })),
    settled: () =>
      waitFor(() => registry.runningChatIds().length === 0, 10_000),
  };
}
type Context = ReturnType<typeof setup>;

/** 独立した 2 件が別のスレッドになり、続き・修正・返答がそれぞれの元の会話に届くこと。 */
async function expectRouted(
  c: Context,
  begin: (titles: string[]) => Promise<void>,
) {
  await c.propose("調査");
  await c.propose("実装");
  expect(c.threads()).toEqual([c.old]);
  c.answer();
  await begin(["調査", "実装"]);
  const [a, b] = [c.row("調査").chatId, c.row("実装").chatId];
  if (!a || !b) throw Error();
  expect(c.threads().toSorted()).toEqual([c.old, a, b].toSorted());
  expect(new Set([c.old, a, b]).size).toBe(3);
  expect(c.questions(a)).toHaveLength(1);
  expect(c.questions(b)).toHaveLength(1);
  // 新しい担当は前の会話を知らないので、背景と出典も届ける
  for (const [chatId, title] of [
    [a, "調査"],
    [b, "実装"],
  ] as const)
    for (const text of [`${title}をする`, `${title}の経緯`, "議事録"])
      expect(c.questions(chatId)[0]?.text).toContain(text);

  // どの作業の会話かが一覧で分かり、続きの chat_id を選べる
  const { delegations } = await c.call("cos_tasks", { task_id: c.task.id });
  expect(delegations).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ title: "調査", chat_id: a }),
      expect.objectContaining({ title: "実装", chat_id: b }),
    ]),
  );

  // 最近動いた「実装」ではなく、「調査」の会話に続きを送る
  c.ask();
  await c.propose("調査の続き", a);
  await c.propose("実装の修正", b);
  c.answer();
  await begin(["調査の続き", "実装の修正"]);
  expect(c.row("調査の続き").chatId).toBe(a);
  expect(c.row("実装の修正").chatId).toBe(b);
  // 質問への答えは、答えた内容だけが、尋ねた会話に届く
  c.ask();
  await c.call("send_to_thread", { chat_id: a, prompt: "案 2 で進める" });
  await c.settled();
  expect(c.questions(a).map((q) => q.text.split("\n")[0])).toEqual([
    "調査をする",
    "調査の続きをする",
    "案 2 で進める",
  ]);
  expect(c.questions(a).at(-1)).toEqual({ text: "案 2 で進める", by: "cos" });
  expect(c.questions(b).map((q) => q.text.split("\n")[0])).toEqual([
    "実装をする",
    "実装の修正をする",
  ]);
  expect(c.questions(c.old)).toEqual([]);
  expect(c.threads()).toHaveLength(3);
}

test("手動の開始で、同じタスクの独立した 2 件は別のスレッドになり、続き・修正・返答は元の会話に届く", async () => {
  const c = setup();
  await expectRouted(c, async (titles) => {
    for (const title of titles) {
      expect(c.start(title).error).toBeNull();
      // 二重に押しても、スレッドも依頼も増えない
      expect(c.start(title).error).toBeNull();
    }
    await c.settled();
  });
});

test.each([
  ["利用者", false],
  ["CoS", true],
])(
  "%s が登録した自動の開始でも同じように振り分け、作業場所が重なる間は待つ",
  async (_, byCos) => {
    const c = setup();
    if (byCos) c.quoteStarts();
    await expectRouted(c, async (titles) => {
      const ids = titles.map((title) => c.row(title).id);
      if (!byCos) for (const id of ids) expect(c.register(id)).toBe(true);
      await c.auto.poll();
      // 同じ作業場所の 2 件目は、独立した作業でもこれまでどおり待つ
      expect(titles.filter((title) => c.row(title).chatId)).toHaveLength(1);
      const later = titles.findIndex((title) => !c.row(title).chatId);
      expect(c.waiting(ids[later] ?? "")).toContain("作業場所");
      await c.auto.poll();
      expect(titles.filter((title) => c.row(title).chatId)).toHaveLength(1);
      await c.settled();
      await c.auto.poll();
      await c.settled();
      await c.auto.poll();
      expect(titles.filter((title) => c.row(title).chatId)).toHaveLength(2);
    });
  },
);

test("一覧の担当にどの作業かを付け、送信済みの提案の書き換えは元の会話を案内する", async () => {
  const c = setup();
  const proposalId = await c.propose("調査");
  c.answer();
  c.start("調査");
  await c.settled();
  c.ask();
  const { tasks } = await c.call("cos_tasks", {});
  expect(tasks[0].workers[0]).toMatchObject({
    chat_id: c.row("調査").chatId,
    title: "調査",
  });
  expect(tasks[0].omitted_workers).toBe(1);
  await expect(
    c.call("propose_work", { proposal_id: proposalId, prompt: "変更" }),
  ).rejects.toThrow(`chat_id（${c.row("調査").chatId}）`);
});

test("完了済みのタスクへの別件は新しいタスクで始まり、続きは元の会話に届く", async () => {
  const c = setup();
  await c.propose("実装");
  c.answer();
  c.start("実装");
  await c.settled();
  const worker = c.row("実装").chatId;
  if (!worker) throw Error();
  c.ask();
  await c.call("update_task", { task_id: c.task.id, status: "done" });
  await c.propose("実装の修正", worker);
  await c.call("propose_work", {
    new_task: "別の目的",
    title: "別件",
    prompt: "別件をする",
    background: "同じ画面の別の目的",
    sources: "利用者の依頼",
    completion: "別件の完了条件",
    exclusions: "マージ",
  });
  c.answer();
  for (const title of ["実装の修正", "別件"]) {
    expect(c.start(title).error).toBeNull();
    await c.settled();
  }
  expect(c.row("実装の修正").chatId).toBe(worker);
  expect(c.questions(worker)).toHaveLength(2);
  // 別件の会話は、元のタスクに混ざらない
  const other = c.row("別件");
  expect(other.taskId).not.toBe(c.task.id);
  expect(c.threads().toSorted()).toEqual([c.old, worker].toSorted());
  c.ask();
  const { tasks } = await c.call("cos_tasks", {});
  expect(tasks).toHaveLength(2);
  const detail = await c.call("cos_tasks", { task_id: other.taskId });
  expect(detail).toMatchObject({
    name: "別の目的",
    description: "別件の完了条件",
    threads: [{ chat_id: other.chatId }],
  });
});

test("CoS への指示とツールの説明で、委任先の選び方が食い違わない", () => {
  for (const text of [
    cosInstructions(),
    cosInstructions("", true),
    PROPOSE_WORK_DESCRIPTION,
    PROPOSE_WORK_START_DESCRIPTION,
  ]) {
    expect(text).toMatch(
      /独立した新しい作業では、.{0,10}タスクに会話があっても ?chat_id ?を省/,
    );
    expect(text).toMatch(/続き.*修正では、その作業をした元の会話の ?chat_id/);
    // タスクは目的で選び、関連するだけでは使わない。会話の選び方より先に決める
    expect(text).toMatch(/目的と完了条件/);
    expect(text).toMatch(/続き.{0,10}検証・修正なら、?完了済みでも/);
    expect(text).toMatch(/同じ画面.*キーワードに関わるだけのタスク.*使/);
    expect(text).toMatch(
      /別々に完了を判断できる独立した目的は、合うタスクがなければ.*new_task ?に分け/,
    );
    expect(text).toMatch(/同じ目的のタスクか未開始の提案があれば、?重ねて作ら/);
    expect(text).toMatch(/利用者が(委任先を)?指定した/);
    expect(text.search(/目的と完了条件/)).toBeLessThan(
      text.search(/独立した新しい作業では/),
    );
    // 会話があれば必ず使う、という以前の指示を残さない
    expect(text).not.toMatch(/担当の会話があればその|既存担当に送る場合のみ/);
  }
});

test("CoS への指示は、環境ごとの指示も含めて区切り、続く利用者の依頼と混ざらない", () => {
  for (const startsRequested of [false, true]) {
    const text = cosInstructions("環境ごとの指示", startsRequested);
    expect(text).toMatch(
      /^<monet-cos>\n[\s\S]*\n環境ごとの指示\n<\/monet-cos>$/,
    );
    expect(text).toContain(COS_TASK_LINK_INSTRUCTIONS);
  }
});
