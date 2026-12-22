import { expect, test } from "./fixtures.ts";

test("Ctrl+N で未所属の新しいスレッドを開き、競合条件では発火しない（#656）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });

  // 1. 画面上で Ctrl+N を押すと、未所属の新しいスレッドが開き入力欄にフォーカスしてそのまま入力できる
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(/\/c\/.+/);
  const firstBlankUrl = page.url();
  await expect(composer).toBeFocused();
  await page.keyboard.type("そのまま入力できる");
  await expect(composer).toHaveValue("そのまま入力できる");

  // 2. タスクを作成してタスク概要とタスク所属スレッドを開き、そこから Ctrl+N を押すと
  //    既存の未送信の未所属スレッドが開いて入力欄にフォーカスする
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await dialog.getByLabel("名前").fill("CtrlN確認タスク");
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(/\/t\/.+/);
  const taskOverviewUrl = page.url();

  // タスク概要から Ctrl+N（まだ送信していない未所属スレッドを再利用）
  await page.getByRole("heading", { name: "CtrlN確認タスク" }).click();
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(firstBlankUrl);
  await expect(composer).toBeFocused();

  // 未所属スレッドで1件送信すると、次は新しい未所属スレッドが作られるようになる
  await composer.fill("未所属の相談");
  await composer.press("Enter");
  await expect(
    main.getByText("了解: 未所属の相談", { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  const unassignedThreads = tree.locator("li[data-unassigned] ul li");
  const unassignedCountBefore = await unassignedThreads.count();

  // タスク所属スレッドを開く
  const taskRowGroup = tree
    .locator("li[data-task-id]")
    .filter({ hasText: "CtrlN確認タスク" })
    .locator(":scope > div.group");
  await taskRowGroup.hover();
  await taskRowGroup
    .getByRole("button", { name: "「CtrlN確認タスク」に新しいスレッド" })
    .click();
  await expect(page).not.toHaveURL(firstBlankUrl);
  await expect(page).toHaveURL(/\/c\/.+/);
  const taskChatUrl = page.url();

  // テキスト入力中（composer にフォーカス中）は Ctrl+N が発火しない
  await expect(composer).toBeFocused();
  await composer.fill("入力中のテキスト");
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(taskChatUrl);
  await expect(composer).toHaveValue("入力中のテキスト");

  // フォーカスを外した状態で、他の修飾キー併用・IME変換中は発火しない
  await composer.blur();
  await page.keyboard.press("Control+Shift+n");
  await page.keyboard.press("Control+Alt+n");
  await page.evaluate(() => {
    window.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  await expect(page).toHaveURL(taskChatUrl);

  // タスク所属スレッドでフォーカスを外して Ctrl+N を押すと、新しい未所属スレッドが開く
  await page.keyboard.press("Control+n");
  await expect(page).not.toHaveURL(taskChatUrl);
  await expect(page).not.toHaveURL(firstBlankUrl);
  await expect(page).toHaveURL(/\/c\/.+/);
  const secondBlankUrl = page.url();
  await expect(composer).toBeFocused();
  // 新しく開いたスレッドは未所属配下に増えている
  await expect(unassignedThreads).toHaveCount(unassignedCountBefore + 1);

  // タスク概要へ戻ったあとでも Ctrl+N は未所属の未送信スレッドへ移る
  await page.goto(taskOverviewUrl);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.getByRole("heading", { name: "CtrlN確認タスク" }).click();
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(secondBlankUrl);
  await expect(composer).toBeFocused();
});

test("macOS のコマンドパレット表示中は Ctrl+N で候補が下に移動し、新しいスレッドは作られない（#656・#396）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", {
      value: "MacIntel",
      configurable: true,
    });
  });

  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const initialUrl = page.url();

  // macOS では ⌘K でコマンドパレットを開く
  await page.keyboard.press("Meta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await expect(palette).toBeVisible();

  const selected = palette.locator('[role="option"][aria-selected="true"]');
  const firstId = await selected.getAttribute("data-command-id");
  expect(firstId).toBeTruthy();

  // Ctrl+N で候補が下に移動し、パレットが開いたまま新しいスレッドは作られない
  await page.keyboard.press("Control+n");
  await expect(palette).toBeVisible();
  const secondId = await selected.getAttribute("data-command-id");
  expect(secondId).toBeTruthy();
  expect(secondId).not.toBe(firstId);
  await expect(page).toHaveURL(initialUrl);
});

test("ダイアログを開いている間は Ctrl+N で新しいスレッドが作られない", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });

  // スレッドを 1 件作成して送信する
  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(/\/c\/.+/);
  const chatUrl = page.url();
  await composer.fill("ダイアログ中の確認");
  await composer.press("Enter");
  await expect(
    main.getByText("了解: ダイアログ中の確認", { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);

  const unassignedThreads = tree.locator("li[data-unassigned] ul li");
  const threadCountBefore = await unassignedThreads.count();

  // 「新しいタスク」ダイアログを開き、ボタンにフォーカスした状態でも Ctrl+N は発火しない
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  const taskDialog = page.getByRole("dialog", { name: "新しいタスク" });
  await expect(taskDialog).toBeVisible();
  await taskDialog.getByRole("button", { name: "キャンセル" }).focus();
  await page.keyboard.press("Control+n");
  await expect(taskDialog).toBeVisible();
  await expect(page).toHaveURL(chatUrl);

  // ダイアログを閉じても未所属スレッドは増えておらず、その後の Ctrl+N で新しい未所属スレッドが開く
  await page.keyboard.press("Escape");
  await expect(taskDialog).toBeHidden();
  await expect(unassignedThreads).toHaveCount(threadCountBefore);
  await composer.blur();
  await page.keyboard.press("Control+n");
  await expect(page).not.toHaveURL(chatUrl);
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(unassignedThreads).toHaveCount(threadCountBefore + 1);
  await expect(composer).toBeFocused();
});
