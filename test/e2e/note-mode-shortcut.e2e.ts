import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const TOKEN = "e2e-token";
const shortcut = "ControlOrMeta+Shift+E";
const create = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};
const mode = (scope: Page | Locator, label: "閲覧" | "編集") =>
  scope.getByRole("button", { name: label, exact: true });
const expectMode = (scope: Page | Locator, label: "閲覧" | "編集") =>
  expect(mode(scope, label)).toHaveAttribute("aria-pressed", "true");
const blockedKey = (
  locator: Locator,
  override: { isComposing?: boolean; repeat?: boolean; consumed?: boolean },
) =>
  locator.evaluate((element, options) => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const event = new KeyboardEvent("keydown", {
      key: "E",
      metaKey: mac,
      ctrlKey: !mac,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
      ...options,
    });
    if (options.consumed) event.preventDefault();
    element.dispatchEvent(event);
  }, override);

test.use({ noteEditorMode: null });

test("ノートの直接ショートカットは見たまま・Markdownを切り替え、自動保存と既存書式・IME・モーダルを尊重する（#1076）", async ({
  page,
}, testInfo) => {
  const task = await create<{ id: string }>(page, "tasks/create", {
    name: "直接キー操作",
  });
  const note = await create<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "キーボードで編集",
    aliases: [],
    body: "コードにする語",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=${TOKEN}`);
  await expect(
    page.getByRole("heading", { name: "キーボードで編集" }),
  ).toBeVisible();
  await expect(mode(page, "編集")).toHaveAttribute(
    "title",
    /Ctrl\+Shift\+E|⌘⇧E/,
  );
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ノートを編集");
  const command = palette.getByRole("option", {
    name: /ノートを編集モードに切り替える/,
  });
  await expect(command.locator("kbd")).toHaveText(/Ctrl\+Shift\+E|⌘⇧E/);
  await page.screenshot({
    path: testInfo.outputPath("note-shortcut-palette.png"),
  });
  await page.keyboard.press("Escape");
  await page.keyboard.press(shortcut);
  const visual = page.getByRole("textbox", { name: "本文", exact: true });
  await expect(visual).toBeFocused();
  await expectMode(page, "編集");

  // Mod+E は既存のインラインコード。直接切替は別キーを使う。
  await visual.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.querySelector("p") ?? element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page.keyboard.press("ControlOrMeta+e");
  await expect(visual.locator("code")).toContainText("コードにする語");
  await expectMode(page, "編集");
  await page.keyboard.press(shortcut);
  await expectMode(page, "閲覧");
  await expect(page.locator("[data-wiki-page-body] code")).toContainText(
    "コードにする語",
  );

  await page.keyboard.press(shortcut);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const markdown = page.getByRole("textbox", { name: "本文（Markdown）" });
  await markdown.fill("入力直後も保存する本文");
  await blockedKey(markdown, { isComposing: true });
  await blockedKey(markdown, { repeat: true });
  await blockedKey(markdown, { consumed: true });
  await expectMode(page, "編集");
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press(shortcut);
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expectMode(page, "編集");
  await page.keyboard.press(shortcut);
  await expectMode(page, "閲覧");
  await expect(page.locator("[data-wiki-page-body]")).toContainText(
    "入力直後も保存する本文",
  );
  await page.reload();
  await expect(page.locator("[data-wiki-page-body]")).toContainText(
    "入力直後も保存する本文",
  );
  await page.keyboard.press(shortcut);
  await expect(markdown).toBeFocused();
  await page.screenshot({
    path: testInfo.outputPath("note-shortcut-main.png"),
  });
  // 保存エラーでは編集を終了せず、修正してから同じキーで閲覧へ戻れる。
  const title = page.getByRole("textbox", { name: "ノートのタイトル" });
  await title.fill("");
  await page.keyboard.press(shortcut);
  await expect(page.getByRole("alert")).toContainText(
    "タイトルを入力してください",
  );
  await expectMode(page, "編集");
  await title.fill("キーボードで編集");
  await page.keyboard.press(shortcut);
  await expectMode(page, "閲覧");
});

test("クリックしたサイドノートだけを切り替え、別ウィンドウとチャット入力には干渉しない（#1076）", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1600, height: 850 });
  const task = await create<{ id: string }>(page, "tasks/create", {
    name: "複数ノートキー",
  });
  for (const [title, body] of [
    ["直接A", "直接B を確認"],
    ["直接B", "Bの本文"],
  ] as const) {
    await create(page, "wiki/create", {
      taskId: task.id,
      title,
      aliases: [],
      body,
    });
  }
  const chat = await create<{ id: string }>(page, "chats/create", {
    taskId: task.id,
  });
  await page.goto(`/c/${chat.id}#token=${TOKEN}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("直接A について");
  await input.press("Enter");
  await main
    .locator("[data-assistant-message] button[data-wiki-term]")
    .first()
    .click();
  const panes = page.getByRole("complementary", { name: "ノート" });
  await panes.first().locator("button[data-wiki-term]").first().click();
  const first = panes.filter({
    has: page.getByRole("heading", { name: "直接A" }),
  });
  const second = panes.filter({
    has: page.getByRole("heading", { name: "直接B" }),
  });
  await expect(second).toBeVisible();
  await first.getByRole("heading", { name: "直接A" }).click();
  await page.keyboard.press(shortcut);
  await expectMode(first, "編集");
  await expectMode(second, "閲覧");
  await page.keyboard.press(shortcut);
  await expectMode(first, "閲覧");

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    second
      .getByRole("button", { name: "別ウィンドウで開く", exact: true })
      .click(),
  ]);
  await expect(popup.getByRole("heading", { name: "直接B" })).toBeVisible();
  await first.getByRole("heading", { name: "直接A" }).click();
  await page.keyboard.press(shortcut);
  await expectMode(first, "編集");
  await expectMode(popup, "閲覧");
  await popup.getByRole("heading", { name: "直接B" }).click();
  await popup.keyboard.press(shortcut);
  await expectMode(popup, "編集");
  await expectMode(first, "編集");
  await popup.getByRole("button", { name: "Markdown", exact: true }).click();
  const markdown = popup.getByRole("textbox", { name: "本文（Markdown）" });
  await markdown.fill("別窓で保存した本文");
  await popup.keyboard.press(shortcut);
  await expectMode(popup, "閲覧");
  await expect(popup.locator("[data-wiki-page-body]")).toContainText(
    "別窓で保存した本文",
  );
  await popup.screenshot({
    path: testInfo.outputPath("note-shortcut-popout.png"),
  });
  await page.bringToFront();
  await input.fill("チャットの下書き");
  await input.press(shortcut);
  await expectMode(first, "編集");
  await expect(input).toHaveValue("チャットの下書き");

  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(second).toBeVisible();
  await second.getByRole("heading", { name: "直接B" }).click();
  await page.keyboard.press(shortcut);
  await expectMode(second, "編集");

  // 経路を閉じたノートは対象外。最後のノートも閉じたらキーを消費しない。
  await page.keyboard.press(shortcut);
  await expectMode(second, "閲覧");
  await second.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(second).toHaveCount(0);
  await expectMode(first, "編集");
  // 閉じるとチャットにフォーカスが戻るため、入力欄を離れる。
  // 直近操作したノートが非表示でも、残っている表示中のノートだけが対象になる。
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press(shortcut);
  await expectMode(first, "閲覧");
  await first.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(panes).toHaveCount(0);
  const consumed = await page.evaluate(() => {
    const mac = /Mac|iPhone|iPad/.test(navigator.platform);
    const event = new KeyboardEvent("keydown", {
      key: "E",
      ctrlKey: !mac,
      metaKey: mac,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(consumed).toBe(false);
});
