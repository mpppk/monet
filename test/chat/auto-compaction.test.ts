import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createAutoCompactionScheduler } from "../../src/chat/auto-compaction.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createQueueRepository } from "../../src/db/queue-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import type { ProviderPromptCacheObservation } from "../../src/provider/prompt-cache.ts";

const MINUTE = 60_000;
const INITIAL_TIME = 2 * 60 * MINUTE;

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = (branch = false) => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const queue = createQueueRepository(db);
  const tasks = createTaskRepository(db);
  const root = unwrap(chats.createChat({ cwd: "/repo" }));
  const chat = branch
    ? unwrap(
        chats.createBranch({
          id: "branch",
          parent: root,
          forkMessageId: "fork",
          upToSeq: 0,
          branchTitle: "分岐",
          forkSessionId: "original",
          forkFromUuid: "fork",
          model: "default",
          effort: null,
          selectBranch: false,
        }),
      )
    : root;
  unwrap(chats.updateChat(chat.id, { sessionId: "original" }));
  const timers = new Map<() => void, number>();
  const starts: string[] = [];
  let now = INITIAL_TIME;
  const scheduler = createAutoCompactionScheduler({
    chats,
    queue,
    now: () => now,
    after: (delay, callback) => {
      timers.set(callback, now + delay);
      return () => {
        timers.delete(callback);
      };
    },
    start: (_, target) => {
      starts.push(target.answerId);
      return true;
    },
  });
  const addTurn = (
    name: string,
    ttl: "1h" | "5m" | "unknown" = "1h",
    at = now,
  ) => {
    unwrap(
      chats.saveMessage(chat.id, {
        id: `question-${name}`,
        role: "user",
        parts: [{ type: "text", text: name }],
      }),
    );
    unwrap(
      chats.saveMessage(chat.id, {
        id: name,
        role: "assistant",
        parts: [{ type: "text", text: name }],
        sdkUuid: `sdk-${name}`,
        metadata: {
          model: "default",
          ...(ttl === "unknown"
            ? {}
            : {
                claudeCode: {
                  promptCache: {
                    requestStartedAt: at,
                    cacheReadTokens: 0,
                    cacheWrite1hTokens: ttl === "1h" ? 100 : 0,
                    cacheWrite5mTokens: ttl === "5m" ? 100 : 0,
                  },
                },
              }),
        },
      }),
    );
  };

  const tick = (time: number) => {
    now = time;
    for (const [callback, scheduledAt] of [...timers]) {
      if (scheduledAt > now) continue;
      timers.delete(callback);
      callback();
    }
  };
  const setEnabled = (autoCompact: boolean) => {
    unwrap(chats.updateChat(chat.id, { autoCompact }));
    scheduler.refresh(chat.id, autoCompact);
  };
  return {
    chat,
    chats,
    queue,
    tasks,
    addTurn,
    tick,
    starts,
    setEnabled,
    startsAt: () => scheduler.startsAt(chat.id),
    refresh: () => scheduler.refresh(chat.id),
    refreshTask: scheduler.refreshTask,
  };
};

test.each([
  "完了したタスク",
  "アーカイブしたタスク",
  "アーカイブしたスレッド",
  "アーカイブした分岐",
] as const)("%sでは、予約済みでも自動コンパクションしない", (status) => {
  const {
    chat,
    chats,
    tasks,
    addTurn,
    setEnabled,
    refresh,
    startsAt,
    tick,
    starts,
  } = setup(status === "アーカイブした分岐");
  const task = unwrap(tasks.createTask({ name: "作業" }));
  unwrap(chats.setTask(chat.id, task.id));
  addTurn("回答");
  setEnabled(true);
  const planned = INITIAL_TIME + 55 * MINUTE;
  expect(startsAt()).toBe(planned);

  switch (status) {
    case "完了したタスク":
      unwrap(tasks.updateProgress(task.id, { status: "done" }));
      break;
    case "アーカイブしたタスク":
      unwrap(tasks.setArchived(task.id, true));
      break;
    case "アーカイブしたスレッド":
      unwrap(chats.setGroupArchived(chat.groupId, true));
      break;
    case "アーカイブした分岐":
      unwrap(chats.setBranchArchived(chat.id, true));
      break;
  }
  expect(startsAt()).toBeUndefined();
  tick(planned);
  expect(starts).toEqual([]);
  refresh();
  expect(startsAt()).toBeUndefined();
  setEnabled(true);
  expect(starts).toEqual([]);
});

test("タスクを進行中に戻すと、開始時刻がまだ先なら予約し直す", () => {
  const {
    chat,
    chats,
    tasks,
    addTurn,
    setEnabled,
    refreshTask,
    startsAt,
    tick,
    starts,
  } = setup();
  const task = unwrap(tasks.createTask({ name: "作業" }));
  unwrap(chats.setTask(chat.id, task.id));
  addTurn("回答");
  setEnabled(true);
  const planned = INITIAL_TIME + 55 * MINUTE;
  expect(startsAt()).toBe(planned);

  unwrap(tasks.updateProgress(task.id, { status: "done" }));
  refreshTask(task.id);
  expect(startsAt()).toBeUndefined();
  unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
  refreshTask(task.id);
  expect(startsAt()).toBe(planned);
  tick(planned);
  expect(starts).toEqual(["回答"]);
});

test("Copilot の報告期限で自動コンパクションを予約し、Codex の目安では予約しない", () => {
  for (const source of ["copilot", "codex"] as const) {
    const { chat, chats, tick, starts, startsAt, setEnabled } = setup();
    unwrap(chats.updateChat(chat.id, { agent: source }));
    const expiresAt = INITIAL_TIME + 15 * MINUTE;
    const promptCache: ProviderPromptCacheObservation = {
      source,
      observedAt: INITIAL_TIME,
      ...(source === "copilot" ? { expiresAt } : {}),
      cacheReadTokens: 100,
    };
    for (const [role, id] of [
      ["user", "質問"],
      ["assistant", "回答"],
    ] as const) {
      unwrap(
        chats.saveMessage(chat.id, {
          id,
          role,
          parts: [{ type: "text", text: id }],
          ...(role === "assistant"
            ? { metadata: { model: "default", promptCache } }
            : {}),
        }),
      );
    }
    setEnabled(true);
    expect(startsAt()).toBe(
      source === "copilot" ? expiresAt - 5 * MINUTE : undefined,
    );
    tick(expiresAt - 5 * MINUTE);
    expect(starts).toEqual(source === "copilot" ? ["回答"] : []);
  }
});

test("新しい回答で自動コンパクションの予約を延長し、生成中や予約待ちがなくなるまで実行しない", () => {
  const {
    chat,
    chats,
    queue,
    addTurn,
    tick,
    starts,
    setEnabled,
    startsAt,
    refresh,
  } = setup();
  addTurn("最初の回答");
  refresh();
  tick(INITIAL_TIME + 54 * MINUTE);
  expect(starts).toEqual([]);
  setEnabled(true);
  expect(startsAt()).toBe(INITIAL_TIME + 55 * MINUTE);

  addTurn("新しい回答");
  refresh();
  tick(INITIAL_TIME + 55 * MINUTE);
  expect(starts).toEqual([]);

  const due = INITIAL_TIME + 109 * MINUTE;
  expect(startsAt()).toBe(due);
  unwrap(chats.setStatus(chat.id, "awaiting_approval"));
  tick(due);
  expect(starts).toEqual([]);
  expect(startsAt()).toBeUndefined();
  unwrap(chats.setStatus(chat.id, "idle"));
  unwrap(
    queue.add({
      id: "queued",
      chatId: chat.id,
      parts: [{ type: "text", text: "次の質問" }],
    }),
  );
  tick(due + 3000);
  expect(starts).toEqual([]);
  unwrap(queue.remove("queued"));
  tick(due + 6000);
  expect(starts).toEqual(["新しい回答"]);

  unwrap(
    chats.recordAutomaticCompaction(chat.id, "新しい回答", "compacted", {
      sourceSessionId: "original",
      completedAt: due + 6000,
      preTokens: 2500,
    }),
  );
  refresh();
  tick(due + 55 * MINUTE);
  expect(starts).toEqual(["新しい回答"]);
});

test("設定オフ・予約時刻を過ぎた観測・TTL が 5 分・期限不明では実行しない", () => {
  const { addTurn, tick, starts, setEnabled, startsAt, refresh } = setup();
  addTurn("期限不明", "unknown");
  setEnabled(true);
  tick(INITIAL_TIME + 56 * MINUTE);

  addTurn("予約には遅い回答", "1h", INITIAL_TIME);
  refresh();
  tick(INITIAL_TIME + 57 * MINUTE);

  addTurn("TTL 5 分の回答", "5m");
  refresh();
  tick(INITIAL_TIME + 63 * MINUTE);
  expect(starts).toEqual([]);

  addTurn("取り消す予約");
  refresh();
  setEnabled(false);
  expect(startsAt()).toBeUndefined();
  tick(INITIAL_TIME + 118 * MINUTE);
  expect(starts).toEqual([]);
});

test.each(["1h", "5m"] as const)(
  "会話の操作からオンにすると、残り 4 分のキャッシュ（TTL %s）をその場でコンパクションする",
  (ttl) => {
    const { addTurn, tick, starts, setEnabled, startsAt } = setup();
    addTurn("有効なキャッシュ", ttl);
    tick(INITIAL_TIME + (ttl === "1h" ? 56 : 1) * MINUTE);
    setEnabled(true);
    expect(starts).toEqual(["有効なキャッシュ"]);
    expect(startsAt()).toBeUndefined();
  },
);

test("承認待ちなら実行を待ち、キャッシュの期限切れ後にオンにしても開始しない", () => {
  const { chat, chats, addTurn, tick, starts, setEnabled } = setup();
  addTurn("承認待ち", "5m");
  tick(INITIAL_TIME + MINUTE);
  unwrap(chats.setStatus(chat.id, "awaiting_approval"));
  setEnabled(true);
  expect(starts).toEqual([]);
  unwrap(chats.setStatus(chat.id, "idle"));
  tick(INITIAL_TIME + MINUTE + 3000);
  expect(starts).toEqual(["承認待ち"]);

  setEnabled(false);
  tick(INITIAL_TIME + 5 * MINUTE);
  setEnabled(true);
  expect(starts).toEqual(["承認待ち"]);
});

test("別の質問の生成中にオンにすると、完了した最新の回答で予約し直す", () => {
  const { chat, chats, addTurn, tick, starts, setEnabled, refresh } = setup();
  addTurn("前の回答", "5m");
  tick(INITIAL_TIME + MINUTE);
  unwrap(
    chats.saveMessage(chat.id, {
      id: "送信した質問",
      role: "user",
      parts: [{ type: "text", text: "送信した質問" }],
    }),
  );
  unwrap(chats.setStatus(chat.id, "running"));
  setEnabled(true);
  expect(starts).toEqual([]);
  addTurn("新しく完了した回答", "5m");
  unwrap(chats.setStatus(chat.id, "idle"));
  refresh();
  expect(starts).toEqual(["新しく完了した回答"]);
});
