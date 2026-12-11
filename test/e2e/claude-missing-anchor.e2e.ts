import { expect, test } from "./fixtures.ts";

test("Claude Code が分岐の再開位置を見つけられないとき、続け方を案内する（#724）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("引き継ぎ前の確認");
  await composer.press("Enter");
  await expect(main.getByText("了解: 引き継ぎ前の確認")).toBeVisible();
  const root = page.url();
  await main.getByRole("button", { name: "ここから分岐", exact: true }).click();
  await composer.fill("再開位置を失った会話を検証");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(root);
  const alert = main
    .getByRole("alert")
    .filter({ hasText: "会話の再開位置を見つけられませんでした" });
  await expect(alert).toContainText("新しいスレッドに必要な文脈を添えて送信");
  await expect(alert).not.toContainText("message.uuid");
  await page.reload();
  await expect(alert).toBeVisible();
});
