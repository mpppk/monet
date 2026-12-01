import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { type Db, openDatabase } from "../../src/db/index.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  chatIsGenerating,
  createTaskEventPublisher,
  createTaskEventService,
  createTaskEventSettingsRepository,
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
    onProgressSaved: createTaskEventPublisher({
      settings: settings.get,
      queue,
      isGenerating: chatIsGenerating(db),
      onQueued: (chatId) => queued.push(chatId),
    }),
  });
  const service = createTaskEventService({
    settings,
    chats,
    cwd: "/work",
  });
  return { chats, queue, settings, tasks, service };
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

describe("タスクの更新イベント（#313）", () => {
  test("有効にするとタスク管理スレッドを 1 本作り、無効にしても残して、次に有効にしたら使い回す", () => {
    const { chats, service } = setup();
    expect(unwrap(service.get())).toEqual({
      enabled: false,
      chatId: null,
      skill: null,
      requestStatusChanges: true,
    });
    const enabled = unwrap(service.update({ enabled: true }));
    expect(enabled.chatId).not.toBeNull();
    const chatId = enabled.chatId ?? "";
    expect(unwrap(chats.getChat(chatId)).chat).toMatchObject({
      title: "タスク管理スレッド",
      taskId: null,
      cwd: "/work",
    });
    expect(unwrap(service.update({ enabled: false }))).toEqual({
      enabled: false,
      chatId,
      skill: null,
      requestStatusChanges: true,
    });
    expect(unwrap(service.update({ enabled: true })).chatId).toBe(chatId);
    expect(unwrap(service.update({ skill: "task-sync" })).skill).toBe(
      "task-sync",
    );
    expect(unwrap(service.update({ skill: "" })).skill).toBeNull();
    // 進捗の状態の変更を AI に依頼するか（#372）。ほかの項目を変えても保つ
    expect(
      unwrap(service.update({ requestStatusChanges: false }))
        .requestStatusChanges,
    ).toBe(false);
    expect(unwrap(service.update({ enabled: true })).requestStatusChanges).toBe(
      false,
    );
    unwrap(service.update({ requestStatusChanges: true }));
    // スレッドを消したら、次に有効にしたときに作り直す
    unwrap(service.update({ enabled: false }));
    chats.deleteChat(chatId);
    const recreated = unwrap(service.update({ enabled: true })).chatId;
    expect(recreated).not.toBe(chatId);
  });

  test("保存して変わった状態・進捗メモ・ゴールを、経路と変更前後の値とともに予約に積む", () => {
    const { queue, service, tasks } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    // 無効の間は積まない
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    const chatId = unwrap(service.update({ enabled: true })).chatId ?? "";
    expect(unwrap(queue.list(chatId))).toHaveLength(0);

    unwrap(
      tasks.updateProgress(
        task.id,
        { status: "done", progressNote: "終わった", nextAction: "in_progress" },
        { source: "kanban" },
      ),
    );
    // 変わらない保存は積まない
    unwrap(tasks.updateProgress(task.id, { status: "done" }));
    const [first, ...rest] = eventsIn(queue, chatId);
    expect(rest).toHaveLength(0);
    expect(queued).toEqual([chatId]);
    expect(first?.event).toMatchObject({
      type: "task.updated",
      task: { id: task.id, name: "同期" },
      source: "kanban",
      changes: {
        status: { before: "in_progress", after: "done" },
        progress_note: { before: "", after: "終わった" },
        goal: { before: "", after: "in_progress" },
      },
    });
    // 予約の id がイベント ID（同じイベントを二度送らない）
    expect(first?.id).toBe(first?.event.event_id ?? "");
    expect(first?.text).toContain(TASK_EVENT_MARKER);
    expect(Number.isNaN(Date.parse(first?.event.occurred_at ?? ""))).toBe(
      false,
    );
  });

  test("スキルを指定すると、/<スキル名> で始めて呼び出す", () => {
    const { queue, service, tasks } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    const chatId =
      unwrap(service.update({ enabled: true, skill: "task-sync" })).chatId ??
      "";
    unwrap(tasks.updateProgress(task.id, { status: "on_hold" }));
    expect(eventsIn(queue, chatId)[0]?.text.split("\n")[0]).toBe("/task-sync");
  });

  test("タスク管理スレッドのイベント処理による更新は、そのスレッドに送り返さない", () => {
    const { chats, queue, service, tasks } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    const chatId = unwrap(service.update({ enabled: true })).chatId ?? "";
    // スレッド自身のツールからの更新
    unwrap(
      createTaskToolHandlers({ tasks }, task.id, {
        source: "chat",
        chatId,
      }).updateTask({ status: "in_progress" }),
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
    expect(unwrap(queue.list(chatId))).toHaveLength(0);
    // ほかの会話のツールや、生成していないときの MCP からの更新は送る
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
      "chat",
      "mcp",
    ]);
  });

  test("起動時に、前回送れなかったイベントを送れるようにし、以後は定期的に送る", async () => {
    const { queue, service, tasks } = setup();
    const task = unwrap(tasks.createTask({ name: "同期" }));
    const chatId = unwrap(service.update({ enabled: true })).chatId ?? "";
    unwrap(tasks.updateProgress(task.id, { status: "done" }));
    const [item] = unwrap(queue.list(chatId));
    // 前回の終了時に送信中だったもの（復元で保留・一時停止になる）
    unwrap(queue.setStatus(item?.id ?? "", "sending"));
    unwrap(queue.recover());
    expect(unwrap(queue.isPaused(chatId))).toBe(true);
    const dispatched: string[] = [];
    const stop = startTaskEventDelivery({
      settings: service.get,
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
});
