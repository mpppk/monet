import { expect, test } from "./fixtures.ts";

test("回答生成中の「送信を予約」を送信メニューに統合し、各操作・ショートカットを維持する（#854）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const panel = page.getByRole("region", { name: "予約したメッセージ" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const menuButton = main.getByRole("button", { name: "送信のメニュー" });
  const stopButton = main.getByRole("button", { name: "停止", exact: true });
  const standaloneQueueButton = main.getByRole("button", {
    name: "送信を予約",
    exact: true,
  });

  // 新しいスレッドを開き、まず完了した回答を 1 件作る（現在地を維持して送信も有効にする）
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(/\/c\/.+/);
  await box.fill("最初の質問");
  await box.press("Enter");
  await expect(
    main.getByText("了解: 最初の質問", { exact: true }),
  ).toBeVisible();
  await expect(stopButton).toHaveCount(0);

  // 生成を開始する（この先の操作に時間がかかっても、「停止」を押すまで終わらない）
  const addBtn = main.getByRole("button", { name: "メッセージを追加" });
  if (await addBtn.isVisible().catch(() => false)) {
    await addBtn.click();
  }
  await box.fill("止めるまで数えて");
  await box.press("Enter");
  await expect(stopButton).toBeVisible();

  // 1. 生成中は独立した「送信を予約」ボタンが無く、「停止」と「送信のメニュー」のみ
  await expect(standaloneQueueButton).toHaveCount(0);
  await expect(menuButton).toBeVisible();

  // 2. 送信メニューの項目順序と既定表示を確認
  await box.fill("メニューから予約");
  await menuButton.click();
  const menu = main.getByRole("menu", { name: "送信のメニュー" });
  const items = menu.getByRole("menuitem");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText("送信を予約");
  await expect(items.nth(0)).toContainText("既定");
  await expect(items.nth(0)).toContainText("Enter");
  await expect(items.nth(1)).toContainText("今の回答を止めてすぐに送る");
  await expect(items.nth(2)).toContainText("現在地を維持して送信");

  // メニューから「送信を予約」を選ぶと予約に積まれる
  await items.nth(0).click();
  await expect(panel).toContainText("予約 1 件");
  await expect(panel).toContainText("メニューから予約");

  // 3. メニューから「現在地を維持して送信」を選ぶとメインを動かさずサイドチャットに分岐する
  await box.fill("サイドへの質問");
  await menuButton.click();
  await menu.getByRole("menuitem", { name: /現在地を維持して送信/ }).click();
  await expect(side).toBeVisible();
  await expect(
    side.getByText("了解: サイドへの質問", { exact: true }),
  ).toBeVisible();

  // 4. サイドチャットでも独立ボタンは出ず、メインと同じ3種類の操作を選べる（#1101）
  const sideBox = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
    exact: true,
  });
  const sideAddBtn = side.getByRole("button", { name: "メッセージを追加" });
  if (await sideAddBtn.isVisible().catch(() => false)) {
    await sideAddBtn.click();
  }
  await sideBox.fill("止めるまで数えて");
  await sideBox.press("Enter");
  await expect(
    side.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await expect(
    side.getByRole("button", { name: "送信を予約", exact: true }),
  ).toHaveCount(0);
  await sideBox.fill("サイド予約");
  await side.getByRole("button", { name: "送信のメニュー" }).click();
  const sideMenu = side.getByRole("menu", { name: "送信のメニュー" });
  const sideItems = sideMenu.getByRole("menuitem");
  await expect(sideItems).toHaveCount(3);
  await expect(sideItems.nth(0)).toContainText("送信を予約");
  await expect(sideItems.nth(1)).toContainText("今の回答を止めてすぐに送る");
  await expect(sideItems.nth(2)).toContainText("現在地を維持して送信");
  await expect(sideItems.nth(2)).not.toHaveAttribute("aria-disabled", "true");
  await sideMenu.getByRole("menuitem", { name: /送信を予約/ }).click();
  await expect(
    side.getByRole("region", { name: "予約したメッセージ" }),
  ).toContainText("サイド予約");
  // メニューの第3項目も実際に子サイドへ送り、親の予約と生成を維持する。
  await sideBox.fill("メニューから子サイドへ");
  await side.getByRole("button", { name: "送信のメニュー" }).click();
  await sideMenu
    .getByRole("menuitem", { name: /現在地を維持して送信/ })
    .click();
  await expect(side).toHaveCount(2);
  await expect(
    side.last().getByText("了解: メニューから子サイドへ", { exact: true }),
  ).toBeVisible();
  await expect(
    side.first().getByRole("region", { name: "予約したメッセージ" }),
  ).toContainText("サイド予約");
  await expect(
    side.first().getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await side
    .last()
    .getByRole("button", { name: "サイドチャットを閉じる" })
    .click();
  await expect(side).toHaveCount(1);
  await side.getByRole("button", { name: "停止", exact: true }).click();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 5. 「停止」は入力中のメッセージを送信せずに生成を停止する。
  await box.fill("送信しない下書き");
  await stopButton.click();
  await expect(stopButton).toHaveCount(0);
  await expect(box).toHaveValue("送信しない下書き");
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();

  // 予約を消化してもう一度生成中にして、即時送信と Enter / Shift+Enter を確認
  await panel.getByRole("button", { name: "再開" }).click();
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*メニューから予約/,
    { timeout: 15_000 },
  );
  await expect(stopButton).toHaveCount(0);

  if (await addBtn.isVisible().catch(() => false)) {
    await addBtn.click();
  }
  await box.fill("止めるまでもう一度数えて");
  await box.press("Enter");
  await expect(stopButton).toBeVisible();

  // Shift+Enter で改行、Enter で予約
  await box.fill("1行目");
  await box.press("Shift+Enter");
  await box.type("2行目");
  await expect(box).toHaveValue("1行目\n2行目");
  await box.press("Enter");
  await expect(panel).toContainText("1行目");

  // メニューから「今の回答を止めてすぐに送る」を選ぶと中断してすぐ送られ、予約はそのあとに送られる
  await box.fill("急ぎの質問");
  await menuButton.click();
  await menu
    .getByRole("menuitem", { name: /今の回答を止めてすぐに送る/ })
    .click();
  await expect(main.getByText(/了解: 1行目/)).toBeVisible({
    timeout: 15_000,
  });
  const mainText = (await main.textContent()) ?? "";
  expect(mainText.indexOf("了解: 急ぎの質問")).toBeGreaterThan(-1);
  expect(mainText.indexOf("了解: 急ぎの質問")).toBeLessThan(
    mainText.indexOf("了解: 1行目"),
  );
});
