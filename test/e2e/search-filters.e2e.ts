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

test("検索条件は入力欄の右のアイコンで開き、最小幅でも消すボタンと重ならない（#1033）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#token=e2e-token");
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const handle = page.getByRole("separator", { name: "サイドバーの幅" });
  await handle.focus();
  await page.keyboard.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "232");
  await sidebar.getByRole("button", { name: "検索", exact: true }).click();
  const input = sidebar.getByRole("searchbox", { name: "検索" });
  const filter = sidebar.getByRole("button", { name: "検索条件", exact: true });
  const kinds = sidebar.getByRole("group", { name: "検索対象" });
  await expect(filter).toHaveAttribute("title", "検索条件");
  await expect(filter).toHaveText("");
  await expect(input).toBeFocused();
  await expect(filter).toHaveAttribute("aria-expanded", "false");
  await filter.click();
  await expect(input).toBeVisible();
  await expect(kinds).toBeVisible();
  await expect(filter).toHaveAttribute("aria-expanded", "true");
  await filter.click();
  await expect(kinds).toHaveCount(0);
  await input.focus();
  await page.keyboard.press("Tab");
  await expect(filter).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(kinds).toBeVisible();
  await page.keyboard.press("Space");
  await expect(kinds).toHaveCount(0);

  await input.fill("検索文字列がアイコンに重ならない");
  const clear = sidebar.getByRole("button", { name: "検索を消す" });
  await expect(clear).toBeVisible();
  const box = await input.boundingBox();
  const clearBox = await clear.boundingBox();
  const filterBox = await filter.boundingBox();
  if (box === null || clearBox === null || filterBox === null) {
    throw new Error("検索欄の操作が見えない");
  }
  expect(clearBox.x).toBeGreaterThan(box.x);
  expect(clearBox.x + clearBox.width).toBeLessThanOrEqual(filterBox.x);
  expect(filterBox.x + filterBox.width).toBeLessThanOrEqual(box.x + box.width);
  expect(filterBox.y).toBeGreaterThanOrEqual(box.y);
  expect(filterBox.y + filterBox.height).toBeLessThanOrEqual(
    box.y + box.height,
  );
  const padding = await input.evaluate((element) =>
    Number.parseFloat(getComputedStyle(element).paddingRight),
  );
  expect(box.x + box.width - padding).toBeLessThan(clearBox.x);
  await filter.click();
  await expect(kinds).toBeVisible();
  await expect(input).toHaveValue("検索文字列がアイコンに重ならない");
  await clear.click();
  await expect(input).toHaveCount(0);
});
