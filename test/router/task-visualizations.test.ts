import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

test("図の一覧は、図が無いタスクでは空、存在しないタスクでは NOT_FOUND になる", async () => {
  const client = createRouterClient(router, {
    context: createTestContext().context,
  });
  const task = await client.tasks.create({ name: "図なし" });
  expect(await client.visualization.listByTask({ taskId: task.id })).toEqual(
    [],
  );
  await expect(
    client.visualization.listByTask({ taskId: "missing" }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
