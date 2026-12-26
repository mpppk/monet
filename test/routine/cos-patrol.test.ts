import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { cosChatId } from "../../src/chat/cos.ts";
import { chats, cosDelegations, messages, tasks } from "../../src/db/index.ts";
import { createRoutineRepository } from "../../src/db/routine-repository.ts";
import { patrolCos } from "../../src/routine/cos-patrol.ts";
import { createTestContext } from "../helpers/context.ts";

function ok<T>(r: Result.Result<T, unknown>) {
  if (Result.isFailure(r)) throw r.error;
  return r.value;
}
test("停滞は更新ごとに一度だけ通知し、保留・スヌーズ・回答待ち・完了・別環境を除く", () => {
  const ctx = createTestContext();
  const { db } = ctx;
  const environmentId = ok(
    ctx.environments.createEnvironment({ name: "仕事", directories: ["/tmp"] }),
  ).id;
  const sourceId = cosChatId(environmentId);
  ok(ctx.chats.openCos({ environmentId, id: sourceId, cwd: "/tmp" }));
  const now = Date.now() + 90000000;
  const worker = (
    name: string,
    status: "in_progress" | "on_hold" | "done" = "in_progress",
    snooze = false,
  ) => {
    const taskId = ok(ctx.tasks.createTask({ name, environmentId })).id;
    db.update(tasks)
      .set({ status, snoozedUntil: snooze ? new Date(now + 60000) : null })
      .where(eq(tasks.id, taskId))
      .run();
    const chatId = ok(ctx.chats.createChat({ taskId, cwd: "/tmp" })).id;
    db.insert(cosDelegations)
      .values({
        id: crypto.randomUUID(),
        sourceId,
        environmentId,
        questionId: "q",
        taskId,
        chatId,
        proposal: {
          title: name,
          prompt: name,
          background: "調査",
          sources: "依頼",
          completion: "報告",
          exclusions: "実装",
        },
        createdAt: Date.now(),
      })
      .run();
    return chatId;
  };
  const id = worker("停滞");
  worker("保留", "on_hold");
  worker("完了", "done");
  worker("後で", "in_progress", true);
  const waiting = new Set([worker("質問")]);
  const run = () => ok(patrolCos(db, environmentId, waiting, now)).detail;
  expect(ok(patrolCos(db, "別環境", waiting, now)).detail).toContain(
    "新しい停滞 0件",
  );
  expect(run()).toBe(
    "新しい停滞 1件 ・ 保留 1件 ・ スヌーズ 1件 ・ 返事待ち 1件 ・ 通知済み 0件",
  );
  expect(run()).toContain("通知済み 1件");
  const notes = () =>
    db.select().from(messages).where(eq(messages.chatId, sourceId)).all();
  expect(notes()).toHaveLength(1);
  db.update(chats)
    .set({ updatedAt: new Date(now - 87000000) })
    .where(eq(chats.id, id))
    .run();
  expect(run()).toContain("新しい停滞 1件");
  expect(notes()).toHaveLength(2);
  const repo = createRoutineRepository(db);
  expect(
    Result.isFailure(
      repo.create(
        {
          environmentId,
          targetChatId: "cos-elsewhere",
          name: "別",
          prompt: "確認",
          model: "default",
          frequency: "daily",
          localStart: "2026-01-01T09:00",
          timeZone: "Asia/Tokyo",
          mode: "patrol",
        },
        now,
      ),
    ),
  ).toBe(true);
});
