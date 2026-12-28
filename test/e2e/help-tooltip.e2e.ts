import { expect, test } from "./fixtures.ts";

test("設定の補足はホバーとキーボードで読み、ダイアログの端でも見切れない", async ({
  page,
}) => {
  await page.setViewportSize({ width: 640, height: 490 });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "一般", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "一般" });
  const help = dialog.getByRole("button", {
    name: "タスク作成時に作業を開始の説明",
  });
  await expect(dialog).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(help).toHaveAccessibleDescription(/自動で推奨アクションを作り/);
  await help.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("自動で推奨アクションを作り");
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await tooltip.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);

  const linkHelp = dialog.getByRole("button", {
    name: "関連リンクを折りたたむ URL パターンの説明",
  });
  await linkHelp.focus();
  await expect(tooltip).toContainText("1 行に 1 件");
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
});
