import { expect, test } from "./fixtures.ts";

test("会話の本文中に可視化を表示し、再読み込みとサイドチャットでも描画する", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  const previousUrl = page.url();
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();

  await expect(page).not.toHaveURL(previousUrl);
  await expect(page).toHaveURL(/\/c\/.+/);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const bar = main.getByRole("figure", { name: "月ごとの集計" });
  await expect(bar.getByRole("img", { name: "棒グラフ" })).toBeVisible();
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  const before = main.getByText("可視化の前の説明です。");
  await expect(before).toBeVisible();
  await expect(
    main.locator("[data-assistant-message]").last().locator("p, figcaption"),
  ).toContainText([
    "可視化の前の説明です。",
    "月ごとの集計",
    "可視化の後の説明です。",
  ]);
  await bar.getByText("データを表示").click();
  await expect(
    bar.getByRole("cell", { name: "10", exact: true }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "東" }).click();
  await expect(bar.getByRole("button", { name: "東" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(bar.getByRole("cell", { name: "10", exact: true })).toHaveCount(
    0,
  );
  await expect(main.getByText("可視化の後の説明です。")).toHaveCount(1);
  await page.screenshot({
    path: testInfo.outputPath("visualization-main.png"),
  });
  await page.reload();
  await expect(bar).toBeVisible();

  await before.scrollIntoViewIfNeeded();
  await before.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideComposer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideComposer.fill("可視化の確認: 折れ線");
  await sideComposer.press("Enter");
  await expect(side.getByRole("img", { name: "折れ線グラフ" })).toBeVisible();
  const flow = side.getByRole("figure", { name: "集計の流れ" });
  await expect(
    flow.locator("svg.flowchart").filter({ hasText: "受付" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(side.getByText("可視化の後の説明です。")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("visualization-side.png"),
  });

  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  const beforeBranch = page.url();
  const branch = main.getByRole("button", {
    name: "ここから分岐",
    exact: true,
  });
  await branch.click();
  const menu = page.getByRole("dialog", { name: "ここから分岐" });
  if (await menu.isVisible()) {
    await menu
      .getByRole("button", { name: /新しい分岐を作成$/ })
      .first()
      .click();
  }
  await composer.fill("図の説明を続けて");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(beforeBranch);
  await expect(main.getByText("了解: 図の説明を続けて")).toBeVisible();
  if (!(await bar.isVisible()))
    await main
      .getByRole("button", { name: /^回答を開く/ })
      .first()
      .click();
  await expect(bar).toBeVisible();
});
