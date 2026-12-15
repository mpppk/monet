import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

test("ルーティンの既読操作は省略されたスレッドを含み、他のルーティンには及ばない（#820）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const create = (name: string) =>
    api.routines.create({
      name,
      prompt: name,
      frequency: "daily",
      localStart: "2099-01-01T09:00",
      timeZone: "Asia/Tokyo",
      environmentId: null,
      model: "default",
    });
  const target = await create("朝の確認");
  const other = await create("夕方の確認");
  for (const id of [target.id, target.id, target.id, target.id, other.id]) {
    const run = await api.routines.runNow({ id });
    await expect
      .poll(
        async () =>
          (await api.routines.history({ id })).find(
            (item) => item.id === run.id,
          )?.status,
      )
      .toBe("succeeded");
  }
  const count = async (id: string) =>
    (await api.chats.list()).filter(
      (chat) => chat.routineId === id && chat.unreadToken,
    ).length;
  expect(await count(target.id)).toBe(4);
  await page.goto("/#token=e2e-token");
  const group = page.locator(`li[data-routine="${target.id}"]`);
  await expect(group.locator("[data-unread]")).toHaveCount(3);
  await group.locator(":scope > div").hover();
  await group
    .getByRole("button", { name: "「朝の確認」のスレッドをすべて既読にする" })
    .click();
  await expect(group.locator("[data-unread]")).toHaveCount(0);
  expect(await count(target.id)).toBe(0);
  expect(await count(other.id)).toBe(1);
});
