import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";

const setup = () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  return createRouterClient(router, { context: ctx.context });
};

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

describe("タスクの進捗", () => {
  test("作成時は未着手・空欄で、最終更新日時は無い", async () => {
    const client = setup();
    const task = await client.tasks.create({ name: "認可基盤" });
    expect(task).toMatchObject({
      status: "not_started",
      progressNote: "",
      progressUpdatedAt: null,
    });
  });

  test("状態・進捗メモを保存でき、別のタスクには反映されない", async () => {
    const client = setup();
    const a = await client.tasks.create({ name: "a" });
    const b = await client.tasks.create({ name: "b" });
    const updated = await client.tasks.updateProgress({
      id: a.id,
      status: "in_progress",
      progressNote: "設計と調査を進めた",
    });
    expect(updated).toMatchObject({
      status: "in_progress",
      progressNote: "設計と調査を進めた",
    });
    expect(updated.progressUpdatedAt).not.toBeNull();

    // 指定しなかった項目は変わらない
    const onHold = await client.tasks.updateProgress({
      id: a.id,
      status: "on_hold",
    });
    expect(onHold).toMatchObject({
      status: "on_hold",
      progressNote: "設計と調査を進めた",
    });

    const list = await client.tasks.list();
    expect(list.find((p) => p.id === b.id)).toMatchObject({
      status: "not_started",
      progressNote: "",
      progressUpdatedAt: null,
    });
  });

  test("完了したタスクも進行中に戻せる", async () => {
    const client = setup();
    const task = await client.tasks.create({ name: "p" });
    await client.tasks.updateProgress({ id: task.id, status: "done" });
    expect(
      (
        await client.tasks.updateProgress({
          id: task.id,
          status: "in_progress",
        })
      ).status,
    ).toBe("in_progress");
  });

  test("スレッドで会話を続けても、状態と進捗の最終更新日時は変わらない", async () => {
    const client = setup();
    const task = await client.tasks.create({ name: "p" });
    const progressed = await client.tasks.updateProgress({
      id: task.id,
      status: "in_progress",
    });
    const chat = await client.chats.create({ taskId: task.id });
    await Bun.sleep(5);
    await drain(
      await client.chat.send({
        chatId: chat.id,
        message: {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "続き" }],
        },
      }),
    );
    await drain(await client.chat.regenerate({ chatId: chat.id }));
    const [after] = await client.tasks.list();
    expect(after?.status).toBe("in_progress");
    expect(after?.progressUpdatedAt).toEqual(progressed.progressUpdatedAt);
  });

  test("不正な状態は BAD_REQUEST、存在しないタスクは NOT_FOUND", async () => {
    const client = setup();
    const task = await client.tasks.create({ name: "p" });
    expect(
      client.tasks.updateProgress({
        id: task.id,
        status: "archived" as never,
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      client.tasks.updateProgress({ id: "missing", status: "done" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
