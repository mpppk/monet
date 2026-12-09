import { expect, test } from "./fixtures.ts";

test("分岐だけをアーカイブし、子の分岐と元の履歴を残す（#643）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const rootUrl = page.url();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const send = async (prompt: string) => {
    await composer.fill(prompt);
    await composer.press("Enter");
    await expect(
      main.getByText(`了解: ${prompt}`, { exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "停止", exact: true }),
    ).toHaveCount(0);
  };
  const fork = () =>
    main
      .locator("[data-assistant-message]")
      .last()
      .getByRole("button", { name: "ここから分岐" });
  const trigger = page.getByRole("button", { name: "会話を切り替える" });
  const menu = page.getByRole("dialog", { name: "会話", exact: true });
  const active = menu.getByRole("list", { name: "スレッドの会話" });
  const archived = menu.getByRole("list", {
    name: "アーカイブ済みの分岐",
    exact: true,
  });
  const choose = async (name: string) => {
    await trigger.click();
    await active.getByRole("button", { name, exact: true }).click();
  };

  await send("資料の構成を考えて");
  await fork().click();
  await send("分岐A");
  const branchAUrl = page.url();
  await fork().click();
  await send("分岐Aの子");
  await choose("元の会話");
  await expect(page).toHaveURL(rootUrl);
  await fork().click();
  await page.getByRole("button", { name: "新しい分岐を作成" }).click();
  await send("分岐B");
  await choose("分岐A（元の会話 から分岐）");

  await trigger.click();
  await active.getByRole("button", { name: "「分岐A」をアーカイブ" }).click();
  await expect(page).toHaveURL(rootUrl);
  await expect(fork()).toHaveAttribute("data-fork-count", "1");
  await trigger.click();
  await expect(
    active.getByRole("button", {
      name: "分岐A（元の会話 から分岐）",
      exact: true,
    }),
  ).toHaveCount(0);
  await expect(
    active.getByRole("button", {
      name: "分岐B（元の会話 から分岐）",
      exact: true,
    }),
  ).toBeVisible();
  await active
    .getByRole("button", { name: "分岐Aの子（分岐A から分岐）", exact: true })
    .click();
  await expect(
    main.getByText("了解: 分岐Aの子", { exact: true }),
  ).toBeVisible();

  await page.reload();
  await trigger.click();
  await archived
    .getByRole("button", { name: "分岐A（元の会話 から分岐）", exact: true })
    .click();
  await expect(page).toHaveURL(branchAUrl);
  await expect(main.getByText("了解: 分岐A", { exact: true })).toBeVisible();
  await expect(trigger).toContainText("アーカイブ済み");

  await trigger.click();
  await archived.getByRole("button", { name: "「分岐A」を復元" }).click();
  await expect(archived).toHaveCount(0);
  await expect(
    active.getByRole("button", {
      name: "分岐A（元の会話 から分岐）",
      exact: true,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(branchAUrl);
  await expect(main.getByText("了解: 分岐A", { exact: true })).toBeVisible();
});
