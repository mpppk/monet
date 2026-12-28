import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { appState, taskStatusRequests } from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { retireTaskManager } from "../../src/task/retire-task-manager.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  return {
    db,
    chats: createChatRepository(db),
    queue: createQueueRepository(db),
    tasks: createTaskRepository(db),
  };
};

/** 以前の版が積んだイベントの予約（スキルの指定があれば先頭に付く）。 */
const eventParts = (skill = "") => [
  {
    type: "text",
    text: `${skill}[monet:task-event] monet からの自動送信: タスク「同期」が更新されました。\n<monet-task-event>\n{}\n</monet-task-event>`,
  },
];

describe("廃止したタスク管理スレッドの後始末（#1243）", () => {
  test("送り終えていないイベントだけを消し、やり取りと、利用者が書いた予約は残す", () => {
    const { db, chats, queue, tasks } = setup();
    const manager = (name: string) => {
      const task = unwrap(tasks.createTask({ name }));
      return unwrap(
        chats.createChat({
          cwd: "/w",
          taskId: task.id,
          managesTaskId: task.id,
        }),
      ).id;
    };
    const [onlyEvents, mixed] = [manager("A"), manager("B")];
    const normal = unwrap(chats.createChat({ cwd: "/w" })).id;
    unwrap(
      chats.saveMessage(onlyEvents, {
        id: "sent",
        role: "user",
        parts: eventParts(),
        metadata: undefined,
      } as never),
    );
    unwrap(queue.add({ id: "e1", chatId: onlyEvents, parts: eventParts() }));
    unwrap(
      queue.add({
        id: "e2",
        chatId: onlyEvents,
        parts: eventParts("/task-sync\n"),
      }),
    );
    // 送っている途中で終了した予約（送ったか分からない）も、送り直さない
    unwrap(queue.setStatus("e2", "sending"));
    unwrap(queue.add({ id: "e3", chatId: mixed, parts: eventParts() }));
    unwrap(
      queue.add({
        id: "mine",
        chatId: mixed,
        parts: [{ type: "text", text: "利用者の予約" }],
      }),
    );
    // 利用者の予約とマージしたイベント・目印だけの引用は、利用者の文章を残す
    const event = eventParts("/task-sync\n")[0]?.text;
    unwrap(
      queue.add({
        id: "merged",
        chatId: mixed,
        parts: [{ type: "text", text: `先に書いた\n\n${event}\n\n後に書いた` }],
      }),
    );
    unwrap(
      queue.add({
        id: "marker",
        chatId: mixed,
        parts: [{ type: "text", text: "[monet:task-event] とは？" }],
      }),
    );
    // ふつうの会話に貼り付けた文章は、イベントではない
    unwrap(queue.add({ id: "quoted", chatId: normal, parts: eventParts() }));
    unwrap(queue.recover());

    expect(unwrap(retireTaskManager(db)).events).toBe(4);
    const ids = (chatId: string) =>
      unwrap(queue.list(chatId)).map((item) => item.id);
    expect(ids(onlyEvents)).toEqual([]);
    expect(ids(mixed)).toEqual(["mine", "merged", "marker"]);
    const merged = unwrap(queue.get("merged")).parts[0] as { text: string };
    expect(merged.text).not.toContain("monet-task-event");
    expect(merged.text).toMatch(/^先に書いた\s+後に書いた$/);
    expect(ids(normal)).toEqual(["quoted"]);
    // 予約が無くなった会話だけ、一時停止を解く
    expect(unwrap(queue.isPaused(onlyEvents))).toBe(false);
    expect(unwrap(queue.isPaused(mixed))).toBe(true);
    expect(unwrap(chats.getChat(onlyEvents)).messages).toHaveLength(1);
    expect(unwrap(retireTaskManager(db)).events).toBe(0);
  });

  test("更新前の版で動き続ける monet mcp がイベントを積まないよう、以前の設定を無効にする", () => {
    const { db } = setup();
    const settings = () =>
      db.select().from(appState).where(eq(appState.key, "task_events")).get();
    // 設定したことがなければ、何も作らない
    unwrap(retireTaskManager(db));
    expect(settings()).toBeUndefined();
    db.insert(appState)
      .values({
        key: "task_events",
        value: { enabled: true, skill: "task-sync" },
        updatedAt: new Date(0),
      })
      .run();
    unwrap(retireTaskManager(db));
    expect(settings()?.value).toEqual({ enabled: false, skill: "task-sync" });
  });

  test("以前の状態の変更の依頼のうち、結果の出ていないものは送らず、画面にも出さない", () => {
    const { db, chats, queue, tasks } = setup();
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

    expect(unwrap(retireTaskManager(db, new Date(2000))).requests).toBe(2);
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
