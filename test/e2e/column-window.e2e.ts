import { expect, type Page, test } from "./fixtures.ts";

const newThread = async (page: Page) => {
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(
    page.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
};

const openChatWindowFromPalette = async (
  page: Page,
  label: "メインのチャット" | "サイドチャット",
) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  await palette
    .getByRole("option", { name: new RegExp(`${label}を別ウィンドウで開く`) })
    .click();
};

const noteOpenButton = (page: Page) =>
  page.getByRole("button", { name: "別ウィンドウで開く", exact: true });

const expectInlineNoteButton = async (page: Page) => {
  await expect(noteOpenButton(page)).toHaveCount(1);
  const row = noteOpenButton(page).locator("..");
  await expect(
    row.getByRole("group", { name: "ノートの表示モード" }),
  ).toBeVisible();
  await expect(
    row.getByRole("button", { name: "このノートについて質問" }),
  ).toBeVisible();
};

test("開いた会話を切り離しても下書きを保持し、別の会話へ移動しても元に戻せる", async ({
  page,
}, testInfo) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await newThread(page);
  const original = page.url();
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("切り離しの確認");
  await composer.press("Enter");
  await expect(page.getByText("了解: 切り離しの確認")).toBeVisible();
  await composer.fill("送っていない下書き");

  await expect(noteOpenButton(page)).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("chat-without-popout-row.png"),
  });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    openChatWindowFromPalette(page, "メインのチャット"),
  ]);
  const remoteComposer = popup.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await expect(remoteComposer).toHaveValue("送っていない下書き");
  await expect(
    popup.getByRole("navigation", { name: "スレッド一覧" }),
  ).toHaveCount(0);
  await expect(
    page.getByText("別ウィンドウで表示中", { exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("original-window.png") });
  await popup.screenshot({ path: testInfo.outputPath("chat-popout.png") });

  await newThread(page);
  await expect(page).not.toHaveURL(original);
  await expect(remoteComposer).toHaveValue("送っていない下書き");
  await remoteComposer.fill("別ウィンドウ側で編集");
  await popup.getByRole("button", { name: "元のウィンドウに戻す" }).click();
  await expect.poll(() => popup.isClosed()).toBe(true);
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByRole("button", { name: "切り離しの確認", exact: true })
    .click();
  await expect(page).toHaveURL(original);
  await expect(composer).toHaveValue("別ウィンドウ側で編集");
});

test("ポップアップが拒否されたら元のカラムを残す", async ({ page }) => {
  await page.addInitScript(() => {
    window.open = () => null;
  });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await newThread(page);
  await openChatWindowFromPalette(page, "メインのチャット");
  await expect(page.getByRole("alert")).toContainText(
    "別ウィンドウを開けませんでした",
  );
  await expect(
    page.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
});

test("サイドチャットとメインを同時に開き、手動で閉じた側だけ元へ戻る", async ({
  page,
}, testInfo) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await newThread(page);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("サイドチャットの起点");
  await composer.press("Enter");
  const answer = page
    .getByRole("region", { name: "メインのチャット" })
    .getByText("了解: サイドチャットの起点", { exact: true });
  await expect(answer).toBeVisible();
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const toolbar = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(side).toBeVisible();
  await expect(noteOpenButton(page)).toHaveCount(0);
  const [sideWindow] = await Promise.all([
    page.waitForEvent("popup"),
    openChatWindowFromPalette(page, "サイドチャット"),
  ]);
  const [mainWindow] = await Promise.all([
    page.waitForEvent("popup"),
    openChatWindowFromPalette(page, "メインのチャット"),
  ]);
  const sideComposer = sideWindow.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideComposer.fill("別ウィンドウでの補足");
  await sideComposer.press("Enter");
  await expect(
    sideWindow.locator("[data-assistant-message]").last(),
  ).toContainText("別ウィンドウでの補足");
  await expect(
    mainWindow
      .locator("[data-assistant-message]")
      .getByText("了解: サイドチャットの起点", { exact: true }),
  ).toBeVisible();
  await sideWindow.screenshot({ path: testInfo.outputPath("side-popout.png") });
  await sideWindow.close();
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "別ウィンドウでの補足",
  );
  await expect(
    page.getByText("別ウィンドウで表示中", { exact: true }),
  ).toBeVisible();
  await mainWindow.close();
  await expect(answer).toBeVisible();
});

test("ノートの編集画面を切り離しても編集を続けられる", async ({
  page,
}, testInfo) => {
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("別窓ノートの検証");
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await page.getByRole("button", { name: "作成", exact: true }).click();
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const environment = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("div.group")
    .filter({
      has: page.locator(
        '[aria-label="環境「別窓ノートの検証」に新しいタスク"]',
      ),
    })
    .last();
  await environment.hover();
  await environment
    .getByRole("button", {
      name: "環境「別窓ノートの検証」の Wiki を開く",
      exact: true,
    })
    .click();
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("別窓ノート");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("切り離す前の本文");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "別窓ノート" })).toBeVisible();

  await expectInlineNoteButton(page);
  await page.screenshot({ path: testInfo.outputPath("note-inline-view.png") });
  const [viewPopup] = await Promise.all([
    page.waitForEvent("popup"),
    noteOpenButton(page).click(),
  ]);
  await expect(viewPopup.getByText("切り離す前の本文")).toBeVisible();
  await viewPopup.getByRole("button", { name: "元のウィンドウに戻す" }).click();
  await expect.poll(() => viewPopup.isClosed()).toBe(true);
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await expectInlineNoteButton(page);
  await page.screenshot({ path: testInfo.outputPath("note-inline-edit.png") });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    noteOpenButton(page).click(),
  ]);
  const editor = popup.getByRole("textbox", { name: "本文（Markdown）" });
  await expect(editor).toHaveValue("切り離す前の本文");
  await editor.fill("切り離した後の本文");
  await popup.screenshot({ path: testInfo.outputPath("note-popout.png") });
  await popup.getByRole("button", { name: "元のウィンドウに戻す" }).click();
  await expect(
    page.getByRole("textbox", { name: "本文（Markdown）" }),
  ).toHaveValue("切り離した後の本文");
});

test("ポップアウトしたノートの生成中表示と選択解除が機能する（#1006）", async ({
  page,
}, testInfo) => {
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const task = await post("tasks/create", { name: "別窓でノート作成" });
  const note = await post("wiki/create", {
    taskId: task.id,
    title: "参照元",
    aliases: [],
    body: "二重課金",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    noteOpenButton(page).click(),
  ]);
  const body = popup.locator("[data-wiki-page-body]");
  await expect(body).toHaveText("二重課金");
  const select = () =>
    body.evaluate((element) => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      const selection = element.ownerDocument.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  await select();
  const toolbar = popup.getByRole("toolbar", { name: "選択範囲の操作" });
  await page
    .context()
    .route("**/orpc/wiki/generateFromPage", (route) => route.abort(), {
      times: 1,
    });
  await toolbar.getByRole("button", { name: "ノートを作成" }).click();
  await expect
    .poll(() => popup.evaluate(() => window.getSelection()?.isCollapsed))
    .toBe(true);
  await expect(popup.getByRole("alert")).toContainText(
    "ノートを作成できませんでした",
  );
  await expect(body.locator("[data-wiki-term-pending]")).toHaveCount(0);
  await select();
  const gate = Promise.withResolvers<void>();
  await page.context().route(
    "**/orpc/wiki/generateFromPage",
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await toolbar.getByRole("button", { name: "ノートを作成" }).click();
  try {
    await expect(body.locator("[data-wiki-term-pending]")).toHaveText(
      "二重課金",
    );
    await expect
      .poll(() => popup.evaluate(() => window.getSelection()?.isCollapsed))
      .toBe(true);
    await popup.screenshot({
      path: testInfo.outputPath("note-generating.png"),
    });
  } finally {
    gate.resolve();
  }
  await expect(body.locator("button[data-wiki-term]")).toHaveText("二重課金");
  await expect(body.locator("[data-wiki-term-pending]")).toHaveCount(0);
  await expect(
    popup.getByText("「二重課金」のノートを作成しました。"),
  ).toHaveCount(0);
  await popup.close();
});
