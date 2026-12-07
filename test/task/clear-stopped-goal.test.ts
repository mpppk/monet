import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createGoalRunRepository } from "../../src/db/goal-run-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createStoppedGoalClearer } from "../../src/task/clear-stopped-goal.ts";

const unwrap = <T>(result: Result.Result<T, unknown>) => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

test("過去の停止済みゴールも解除し、同じセッションでは再び解除しない（#584）", async () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chatRepo = createChatRepository(db);
  const runs = createGoalRunRepository(db);
  const task = unwrap(
    createTaskRepository(db).createTask({ name: "再開するタスク" }),
  );
  const chat = unwrap(chatRepo.createChat({ cwd: "/e2e", taskId: task.id }));
  const first = unwrap(
    runs.start({ taskId: task.id, chatId: chat.id, goal: "検証する" }),
  );
  unwrap(runs.setState(first.id, "stopped", "停止"));
  const next = unwrap(chatRepo.createChat({ cwd: "/e2e", taskId: task.id }));
  const second = unwrap(
    runs.start({ taskId: task.id, chatId: next.id, goal: "検証する" }),
  );
  unwrap(runs.setState(second.id, "needs_review", "要確認"));

  const cleared: string[] = [];
  const prepare = createStoppedGoalClearer({
    runs,
    clear: async ({ sessionId }) => {
      cleared.push(sessionId);
      return cleared.length === 1 ? "失敗" : "Goal cleared: 検証する";
    },
  });
  const context = {
    sessionId: "stopped-session",
    cwd: "/e2e",
    model: "haiku",
    signal: new AbortController().signal,
  };
  await expect(prepare({ ...context, chatId: chat.id })).rejects.toThrow(
    "解除を確認できませんでした",
  );
  expect(unwrap(runs.latestForChat(chat.id))?.clearedSessionId).toBeNull();
  await prepare({ ...context, chatId: chat.id });
  await prepare({ ...context, chatId: chat.id });
  await prepare({ ...context, chatId: next.id, sessionId: "review-session" });
  expect(cleared).toEqual([context.sessionId, context.sessionId]);
  expect(unwrap(runs.latestForChat(chat.id))).toMatchObject({
    state: "stopped",
    clearedSessionId: context.sessionId,
  });
  expect(unwrap(runs.latestForChat(next.id))?.state).toBe("needs_review");
});
