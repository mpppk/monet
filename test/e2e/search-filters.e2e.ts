import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

test("左ペインの検索対象とタスクの状態を絞り込む（#692）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const active = await api.tasks.create({ name: "請求照合の再送を確認" });
  const done = await api.tasks.create({ name: "請求照合の移行を完了" });
  await api.tasks.updateProgress({ id: active.id, status: "in_progress" });
  await api.tasks.updateProgress({ id: done.id, status: "done" });
  await api.wiki.create({
    taskId: done.id,
    title: "請求照合の運用メモ",
    aliases: [],
    body: "",
  });
  for (const [taskId, title] of [
    [active.id, "請求照合の再送について"],
    [done.id, "請求照合の移行について"],
    [undefined, "未所属の請求照合相談"],
  ] as const) {
    const chat = await api.chats.create({ taskId });
    await api.chats.rename({ id: chat.id, title });
  }
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("searchbox", { name: "検索" }).fill("請求照合");
  const results = page.getByRole("navigation", { name: "検索結果" });
  await expect(results.getByRole("heading")).toHaveText([
    "タスク（2）",
    "ノート（1）",
    "スレッド（3）",
  ]);

  await page.getByRole("button", { name: "検索条件", exact: true }).click();
  await page.getByRole("checkbox", { name: "完了", exact: true }).uncheck();
  await page
    .getByRole("checkbox", { name: "未所属のスレッドを含める" })
    .uncheck();
  await expect(results.getByRole("heading")).toHaveText([
    "タスク（1）",
    "ノート（1）",
    "スレッド（1）",
  ]);
  await expect(results).toContainText("請求照合の再送について");
  await expect(results).not.toContainText("請求照合の移行について");
  await expect(results).not.toContainText("未所属の請求照合相談");

  await page.getByRole("checkbox", { name: "タスク", exact: true }).uncheck();
  await page.getByRole("checkbox", { name: "スレッド", exact: true }).uncheck();
  await expect(results.getByRole("heading")).toHaveText(["ノート（1）"]);
  await expect(results).toContainText("請求照合の運用メモ");
});
