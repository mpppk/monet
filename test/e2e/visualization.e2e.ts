import { expect, test } from "./fixtures.ts";

test("会話の本文中に可視化を表示し、再読み込みとサイドチャットでも描画する", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  // 同じワーカーに残った未送信の別エージェントの会話を再利用しない。
  test.setTimeout(60000);
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "claude-code" } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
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

  const node = flow.locator(".node").first();
  await node.click();
  const tools = side.getByRole("toolbar", { name: "選択範囲の操作" });
  await expect(tools).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tools).toBeHidden();
  await flow.locator(".edgePaths path").click({ force: true });
  await expect(tools).toBeVisible();
  await expect(tools.getByText("ノートを作成")).toHaveCount(0);
  await page.keyboard.press("Escape");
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

test("フロー図を全画面から引用し、線と文章の質問をまとめて送って再表示する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "claude-code" } },
  });
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("フロー図の確認");
  await input.press("Enter");
  const chart = page.locator("svg.flowchart").first();
  const node = chart.locator(".node").first();
  await expect(node).toBeVisible({ timeout: 15000 });
  const tools = page.getByRole("toolbar", { name: "選択範囲の操作" });
  const ask = async () => {
    await tools.getByText("質問", { exact: true }).click();
    await tools.getByText("この会話で続ける").click();
  };
  const box = await node.boundingBox();
  if (!box) return expect(box).not.toBeNull();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 22, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(tools).toBeHidden();
  await page.getByRole("button", { name: "View fullscreen" }).click();
  await page
    .locator('[data-streamdown="mermaid-fullscreen"] .node')
    .first()
    .click();
  await ask();
  await input.fill("入口は？");
  await chart.locator(".edgeLabel").first().click();
  await ask();
  await page.getByRole("textbox", { name: "質問 2" }).fill("向きは？");
  await page.getByText("処理の流れです。", { exact: true }).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await ask();
  const third = page.getByRole("textbox", { name: "質問 3" });
  await third.fill("概要は？");
  await third.press("Enter");
  const answer = page.locator("[data-assistant-message]").last();
  await expect(answer).toContainText(
    "受付 (id=input_a) → 集計 (id=end_b)（確認）",
  );
  await page.reload();
  await expect(page.locator("blockquote")).toHaveText([
    "図のノード『受付』",
    "図の線『受付 → 集計』",
    "処理の流れです。",
  ]);
  await page.getByRole("button", { name: "引用元を表示" }).nth(1).click();
  await expect(chart.locator(".edgePaths [data-diagram-flash]")).toHaveCount(1);
});
