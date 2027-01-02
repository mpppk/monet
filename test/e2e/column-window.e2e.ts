import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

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
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByRole("button", { name: "切り離しの確認", exact: true })
    .click();
  await expect(page).toHaveURL(original);
  await expect(composer).toHaveValue("別ウィンドウ側で編集");
});

test("実クリック後の自己閉鎖は成功、クリック前の閉鎖は失敗として扱う（#1087）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await newThread(page);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("復帰確認の下書き");
  const open = async () => {
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      openChatWindowFromPalette(page, "メインのチャット"),
    ]);
    await expect(
      popup.getByRole("textbox", { name: "メッセージ", exact: true }),
    ).toHaveValue("復帰確認の下書き");
    return popup;
  };
  const popup = await open();
  let actionClosedWhileClicking = false;
  // 1回目の実クリックが window を閉じたあとも Playwright のアクションが続くようにして
  // 通常は競合するだけのタイミングを制御する。ほかのテストは単クリックのまま。
  await returnPopupToOpener(popup, async (button) => {
    try {
      await button.click({ clickCount: 2, delay: 250 });
    } catch (error) {
      actionClosedWhileClicking = true;
      throw error;
    }
  });
  expect(actionClosedWhileClicking).toBe(true);
  await expect(composer).toHaveValue("復帰確認の下書き");
  await expect(
    page.getByText("別ウィンドウで表示中", { exact: true }),
  ).toHaveCount(0);

  const unexpected = await open();
  // close の待ち受けとマーカー登録後、実クリックを送る前に別の原因で閉じた場合。
  // 親が復元されても、意図したボタンのクリックが発火していないので失敗扱いする。
  await expect(
    returnPopupToOpener(unexpected, async (button) => {
      await unexpected.close();
      await button.click();
    }),
  ).rejects.toThrow(
    "元に戻すボタンの実クリックより前にポップアウトが閉じました",
  );
  await expect(composer).toHaveValue("復帰確認の下書き");
  await expect(
    page.getByText("別ウィンドウで表示中", { exact: true }),
  ).toHaveCount(0);
  expect(
    await page
      .locator("html")
      .evaluate(
        (element) =>
          [...element.attributes].filter((attribute) =>
            attribute.name.startsWith("data-e2e-popup-return-"),
          ).length,
      ),
  ).toBe(0);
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
  // 図の全画面表示は、操作した別ウィンドウの中に開く
  await sideComposer.fill("可視化の確認: 関係図");
  await sideComposer.press("Enter");
  await sideWindow
    .getByRole("figure", { name: "サービス構成図" })
    .getByRole("button", { name: "全画面で表示" })
    .click();
  const dialog = sideWindow.getByRole("dialog", { name: "サービス構成図" });
  await dialog.locator(".react-flow__node").first().click();
  const details = dialog.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await expect(details).toBeVisible();
  // 選択しても、図のノードは隠れない
  for (const node of await dialog.locator(".react-flow__node").all())
    await expect(node).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "サービス構成図" }),
  ).toHaveCount(0);
  await sideWindow.screenshot({
    path: testInfo.outputPath("side-popout-fullscreen.png"),
  });
  await sideWindow.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(dialog).toBeVisible();
  await sideWindow.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await sideWindow.close();
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "可視化の後の説明です。",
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
  await returnPopupToOpener(viewPopup);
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
  await returnPopupToOpener(popup);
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
  await toolbar.getByRole("menuitem", { name: "Wikiに作成" }).click();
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
  await toolbar.getByRole("menuitem", { name: "Wikiに作成" }).click();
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

test("ポップアウトしたメインノートから新しい質問を開く（#1036）", async ({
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
  const task = await post("tasks/create", { name: "別窓質問" });
  const note = await post("wiki/create", {
    taskId: task.id,
    title: "質問の参照元",
    aliases: [],
    body: "ノートの参照内容",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await expect(
    page.getByRole("heading", { name: "質問の参照元" }),
  ).toBeVisible();
  await page.evaluate(() => {
    const originalFocus = window.focus.bind(window);
    window.focus = () => {
      document.body.dataset.ownerFocusRequested = "true";
      originalFocus();
    };
  });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    noteOpenButton(page).click(),
  ]);
  // ノートのポップアウトを残して元ウィンドウを別の会話へ移動する。
  await newThread(page);
  await popup.getByRole("button", { name: "このノートについて質問" }).click();
  await popup.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki/${note.id}$`));
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await expect(page.locator("body")).toHaveAttribute(
    "data-owner-focus-requested",
    "true",
  );
  await expect(
    popup.getByText("ノートの参照内容", { exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("note-question-owner.png"),
  });
  await input.fill("参照元について質問");
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "参照元について質問",
  );
  await expect(side).toHaveCount(1);
  const conversations = await post("wiki/chats", {
    taskId: task.id,
    pageId: note.id,
  });
  expect(conversations).toHaveLength(1);
  expect(conversations[0].wikiPageId).toBe(note.id);
  await expect(
    popup.getByText("ノートの参照内容", { exact: true }),
  ).toBeVisible();
  await popup.close();
});

test("ポップアウトしたサイドノートから質問し、前の会話に続けられる（#1036）", async ({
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
  const task = await post("tasks/create", { name: "サイドノート別窓質問" });
  const note = await post("wiki/create", {
    taskId: task.id,
    title: "サイド質問用語",
    aliases: [],
    body: "サイドノート本文",
  });
  const chat = await post("chats/create", { taskId: task.id });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("サイド質問用語の説明");
  await composer.press("Enter");
  await main
    .locator("[data-assistant-message] button[data-wiki-term]", {
      hasText: "サイド質問用語",
    })
    .click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    pane.getByRole("button", { name: "別ウィンドウで開く" }).click(),
  ]);
  await expect(
    popup.getByText("サイドノート本文", { exact: true }),
  ).toBeVisible();
  await popup.getByRole("button", { name: "このノートについて質問" }).click();
  const menu = popup.getByRole("menu", { name: "質問先を選択" });
  await expect(menu.getByRole("menuitem").first()).toBeFocused();
  await popup.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await popup.getByRole("button", { name: "このノートについて質問" }).click();
  await menu.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(input).toBeVisible();
  await expect(input).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath("side-note-question.png"),
  });
  await input.fill("サイドノートについて質問");
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "サイドノートについて質問",
  );
  const conversations = await post("wiki/chats", {
    taskId: task.id,
    pageId: note.id,
  });
  expect(conversations).toHaveLength(1);
  expect(conversations[0].wikiPageId).toBe(note.id);
  await popup.getByRole("button", { name: "このノートについて質問" }).click();
  await menu
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(input).toBeFocused();
  await expect(side).toHaveCount(1);
  await expect(
    popup.getByText("サイドノート本文", { exact: true }),
  ).toBeVisible();
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(
    pane.getByText("サイドノート本文", { exact: true }),
  ).toBeVisible();
});
