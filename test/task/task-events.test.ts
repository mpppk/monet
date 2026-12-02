import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { type Db, openDatabase } from "../../src/db/index.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { taskStatusRequests } from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  createTaskEventPublisherForDb,
  createTaskEventService,
  createTaskEventSettingsRepository,
  listManagerChatIds,
  retireTaskStatusRequests,
  startTaskEventDelivery,
  TASK_EVENT_MARKER,
  type TaskUpdatedEvent,
} from "../../src/task/task-events.ts";
import { createTaskToolHandlers } from "../../src/task/tools.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

let db: Db;
let queued: string[];
const setup = () => {
  const chats = createChatRepository(db);
  const queue = createQueueRepository(db);
  const settings = createTaskEventSettingsRepository(db);
  const tasks = createTaskRepository(db, {
    onProgressSaved: createTaskEventPublisherForDb(db, {
      settings: settings.get,
      queue,
      cwd: "/work",
      onQueued: (chatId) => queued.push(chatId),
    }),
  });
  const service = createTaskEventService({ settings });
  /** タスクのタスク管理スレッドの id（無ければ undefined）。 */
  const managerOf = (taskId: string) =>
    unwrap(chats.getManagerChat(taskId))?.id;
  return { chats, queue, settings, tasks, service, managerOf };
};

/** 予約の本文から、イベントの JSON を取り出す。 */
const eventsIn = (
  queue: ReturnType<typeof createQueueRepository>,
  chatId: string,
): { text: string; event: TaskUpdatedEvent; id: string }[] =>
  unwrap(queue.list(chatId)).map((item) => {
    const text = (item.parts[0] as { text: string }).text;
    const json = /<monet-task-event>\n([\s\S]*)\n<\/monet-task-event>/.exec(
      text,
    )?.[1];
    return { text, event: JSON.parse(json ?? "null"), id: item.id };
  });

beforeEach(() => {
  db = unwrap(openDatabase(":memory:")).db;
  queued = [];
});

describe("タスクの更新イベント（#313・#391）", () => {
  test("設定は自動送信とスキルだけを持ち、以前の共通スレッドの id は履歴として残す", () => {
    const { service, settings } = setup();
    expect(unwrap(service.get())).toEqual({
      enabled: false,
      chatId: null,
      skill: null,
    });
    // 以前（#313・#372）に保存した設定も読める。依頼の設定は読み捨てる
    unwrap(
      settings.save({
        enabled: true,
        chatId: "legacy",
        skill: null,
        requestStatusChanges: true,
      } as never),
    );
    expect(unwrap(service.get())).toEqual({
      enabled: true,
      chatId: "legacy",
      skill: null,
    });
    expect(unwrap(service.update({ skill: "task-sync" })).skill).toBe(
      "task-sync",
    );
    expect(unwrap(service.update({ skill: "" })).skill).toBeNull();
    expect(unwrap(service.update({ enabled: false }))).toEqual({
      enabled: false,
      chatId: "legacy",
      skill: null,
    });
  });

  test("イベントは、タスクごとのタスク管理スレッドに積む。スレッドは最初のイベントで作り、以後は使い回す", () => {
    const { chats, queue, service, tasks, managerOf } = setup();
    const a = unwrap(tasks.createTask({ name: "タスクA" }));
    const b = unwrap(tasks.createTask({ name: "タスクB" }));
    // 無効の間は積まず、スレッドも作らない
    unwrap(tasks.updateProgress(a.id, { status: "in_progress" }));
    expect(managerOf(a.id)).toBeUndefined();

    unwrap(service.update({ enabled: true }));
    unwrap(tasks.updateProgress(a.id, { status: "done" }));
    unwrap(tasks.updateProgress(b.id, { progressNote: "メモ" }));
    unwrap(tasks.updateProgress(a.id, { nextAction: "仕上げる" }));
    const chatA = managerOf(a.id) ?? "";
    const chatB = managerOf(b.id) ?? "";
    expect(chatA).not.toBe("");
    expect(chatB).not.toBe("");
    expect(chatA).not.toBe(chatB);
    expect(queued).toEqual([chatA, chatB, chatA]);
    expect(eventsIn(queue, chatA).map((item) => item.event.task.id)).toEqual([
      a.id,
      a.id,
    ]);
    expect(eventsIn(queue, chatB).map((item) => item.event.task.id)).toEqual([
      b.id,
    ]);
    // スレッドはタスクに属し、管理するタスクを持つ。環境のディレクトリが無ければ cwd で作る
    expect(unwrap(chats.getChat(chatA)).chat).toMatchObject({
      title: "タスク管理スレッド（タスクA）",
      taskId: a.id,
      managesTaskId: a.id,
      cwd: "/work",
    });
    expect(unwrap(listManagerChatIds(db)()).sort()).toEqual(
      [chatA, chatB].sort(),
    );
    // スレッドを消したら、次のイベントで作り直す
    unwrap(chats.deleteChat(chatA));
    unwrap(tasks.updateProgress(a.id, { status: "on_hold" }));
    const recreated = managerOf(a.id);
    expect(recreated).not.toBeUndefined();
    expect(recreated).not.toBe(chatA);
  });

  test("保存して変わった状態・進捗メモ・ゴールを、経路・理由・変更前後の値とともに予約に積む", () => {
    const { queue, service, tasks, managerOf } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    unwrap(service.update({ enabled: true }));
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "done", progressNote: "終わった", nextAction: "in_progress" },
        { source: "command_palette", reason: "  リリースした  " },
      ),
    );
    // 変わらない保存は積まない
    unwrap(tasks.updateProgress(task.id, { status: "done" }));
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "on_hold" },
        { source: "kanban", reason: "  " },
      ),
    );
    const chatId = managerOf(task.id) ?? "";
    const [first, second, ...rest] = eventsIn(queue, chatId);
    expect(rest).toHaveLength(0);
    expect(first?.event).toMatchObject({
      type: "task.updated",
      task: { id: task.id, name: "同期" },
      source: "command_palette",
      reason: "リリースした",
      changes: {
        status: { before: "in_progress", after: "done" },
        progress_note: { before: "", after: "終わった" },
        goal: { before: "", after: "in_progress" },
      },
    });
    // 理由が無ければ省く
    expect(second?.event.source).toBe("kanban");
    expect(second?.event).not.toHaveProperty("reason");
    // 予約の id がイベント ID（同じイベントを二度送らない）
    expect(first?.id).toBe(first?.event.event_id ?? "");
    expect(first?.text).toContain(TASK_EVENT_MARKER);
    expect(Number.isNaN(Date.parse(first?.event.occurred_at ?? ""))).toBe(
      false,
    );
  });

  test("スキルを指定すると、/<スキル名> で始めて呼び出す", () => {
    const { queue, service, tasks, managerOf } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    unwrap(service.update({ enabled: true, skill: "task-sync" }));
    unwrap(tasks.updateProgress(task.id, { status: "on_hold" }));
    expect(
      eventsIn(queue, managerOf(task.id) ?? "")[0]?.text.split("\n")[0],
    ).toBe("/task-sync");
  });

  test("タスク管理スレッドのイベント処理による更新は、タスク管理スレッドに送り返さない", () => {
    const { chats, queue, service, tasks, managerOf } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    const other = unwrap(tasks.createTask({ name: "別のタスク" }));
    unwrap(service.update({ enabled: true }));
    unwrap(tasks.updateProgress(task.id, { progressNote: "始める" }));
    unwrap(tasks.updateProgress(other.id, { progressNote: "始める" }));
    const chatId = managerOf(task.id) ?? "";
    const otherChat = managerOf(other.id) ?? "";
    // スレッド自身のツールからの更新
    unwrap(
      createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId,
      }).updateTask({ status: "in_progress" }),
    );
    // ほかのタスクのタスク管理スレッドのツールからの更新も、送り合い続けないよう送らない
    unwrap(
      createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId: otherChat,
      }).updateTask({ status: "on_hold" }),
    );
    // スレッドが生成中に MCP から来た更新
    chats.setStatus(chatId, "running");
    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "needs_review" },
        { source: "mcp" },
      ),
    );
    expect(eventsIn(queue, chatId)).toHaveLength(1);
    // 通常の会話のツールや、生成していないときの MCP からの更新は送る
    unwrap(
      createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId: "other",
      }).updateTask({ status: "on_hold" }),
    );
    chats.setStatus(chatId, "idle");
    unwrap(
      tasks.updateProgress(task.id, { status: "done" }, { source: "mcp" }),
    );
    expect(eventsIn(queue, chatId).map((item) => item.event.source)).toEqual([
      "task_screen",
      "chat",
      "mcp",
    ]);
  });

  test("起動時に、前回送れなかったイベントを送れるようにし、以後は送信待ちのあるタスク管理スレッドへ定期的に送る", async () => {
    const { chats, queue, service, tasks, managerOf } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    unwrap(service.update({ enabled: true }));
    unwrap(tasks.updateProgress(task.id, { status: "done" }));
    const chatId = managerOf(task.id) ?? "";
    const [item] = unwrap(queue.list(chatId));
    // 前回の終了時に送信中だったもの（復元で保留・一時停止になる）
    unwrap(queue.setStatus(item?.id ?? "", "sending"));
    // 通常の会話の予約は、ここでは送らない
    const normal = unwrap(chats.createChat({ cwd: "/w" }));
    unwrap(queue.add({ id: "q", chatId: normal.id, parts: [] }));
    unwrap(queue.recover());
    expect(unwrap(queue.isPaused(chatId))).toBe(true);
    const dispatched: string[] = [];
    const stop = startTaskEventDelivery({
      settings: service.get,
      managerChatIds: listManagerChatIds(db),
      queue,
      dispatch: (id) => dispatched.push(id),
      intervalMs: 10,
    });
    expect(unwrap(queue.isPaused(chatId))).toBe(false);
    expect(unwrap(queue.list(chatId))[0]?.status).toBe("pending");
    await Bun.sleep(35);
    stop();
    expect(dispatched.length).toBeGreaterThanOrEqual(2);
    expect(new Set(dispatched)).toEqual(new Set([chatId]));
  });

  test("以前の状態の変更の依頼のうち、結果の出ていないものは送らず、画面にも出さない", () => {
    const { chats, queue, tasks } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    const other = unwrap(tasks.createTask({ name: "別" }));
    const third = unwrap(tasks.createTask({ name: "三つ目" }));
    const legacy = unwrap(chats.createChat({ cwd: "/w" }));
    const now = new Date(1000);
    const row = (
      id: string,
      taskId: string,
      state: "queued" | "sent" | "failed" | "applied",
    ) => ({
      id,
      taskId,
      fromStatus: "not_started" as const,
      toStatus: "done" as const,
      state,
      chatId: legacy.id,
      createdAt: now,
    });
    db.insert(taskStatusRequests)
      .values([
        row("queued", task.id, "queued"),
        row("sent", other.id, "sent"),
        row("failed", third.id, "failed"),
        row("applied", third.id, "applied"),
      ])
      .run();
    unwrap(queue.add({ id: "queued", chatId: legacy.id, parts: [] }));
    unwrap(queue.add({ id: "unrelated", chatId: legacy.id, parts: [] }));

    expect(unwrap(retireTaskStatusRequests(db, new Date(2000)))).toBe(2);
    const states = Object.fromEntries(
      db
        .select()
        .from(taskStatusRequests)
        .all()
        .map((request) => [
          request.id,
          [request.state, request.dismissedAt !== null],
        ]),
    );
    expect(states).toEqual({
      queued: ["cancelled", false],
      sent: ["cancelled", false],
      failed: ["failed", true],
      applied: ["applied", false],
    });
    // 送る前の依頼の予約は消し、ほかの予約は残す
    expect(unwrap(queue.list(legacy.id)).map((item) => item.id)).toEqual([
      "unrelated",
    ]);
    // 状態は変えない
    expect(unwrap(tasks.getTask(task.id)).status).toBe("not_started");
  });
});
