import { expect, type Locator, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";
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
const ask = (scope: Page | Locator) =>
  scope.getByRole("button", { name: "このノートについて質問", exact: true });
const menu = (scope: Page | Locator) =>
  scope.getByRole("menu", { name: "質問先を選択" });
const historyItem = (scope: Page | Locator) =>
  menu(scope).getByRole("menuitem", { name: "質問の履歴を開く", exact: true });
const history = (scope: Page | Locator) =>
  scope.getByRole("menu", { name: "質問の履歴を開く", exact: true });
const sideChat = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" }).last();
const askNew = async (scope: Page | Locator) => {
  await ask(scope).click();
  await menu(scope)
    .getByRole("menuitem", { name: "新しいチャットで質問", exact: true })
    .click();
};
const send = async (side: Locator, text: string) => {
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(input).toBeVisible();
  await input.fill(text);
  await input.press("Enter");
  await expect(side.locator("[data-user-message]")).toContainText([text]);
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
};
const chooseHistory = async (scope: Page | Locator, label: RegExp) => {
  await ask(scope).click();
  await historyItem(scope).click();
  await history(scope).getByRole("menuitem", { name: label }).click();
};

test("閲覧・編集の質問メニューは全履歴を表示し、既存会話を開いてもノートの編集と未送信内容を保持する（#1083）", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  const task = await create<{ id: string }>(page, "tasks/create", {
    name: "質問履歴統合",
  });
  const note = await create<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "履歴の検証ノート",
    aliases: [],
    body: "最初の本文。",
  });
  const url = `/t/${task.id}/wiki/${note.id}`;
  await page.goto(`${url}#token=${TOKEN}`);
  const pane = page.locator("[data-note-pane]").first();
  await expect(
    pane.getByRole("heading", { name: "履歴の検証ノート" }),
  ).toBeVisible();
  await expect(ask(pane)).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "質問の履歴を開く", exact: true }),
  ).toHaveCount(0);
  await ask(pane).click();
  await expect(historyItem(pane)).toHaveCount(0);
  await menu(pane)
    .getByRole("menuitem", { name: "新しいチャットで質問" })
    .click();
  await send(sideChat(page), "履歴の質問A");
  // 一件ならメニューから直接開く。開くだけでは再送されない。
  await ask(pane).click();
  await historyItem(pane).click();
  await expect(sideChat(page).locator("[data-user-message]")).toHaveCount(1);
  await askNew(pane);
  await send(sideChat(page), "履歴の質問B");

  // 現在の会話を継続する選択は一件でも、履歴には二件とも出る。
  await ask(pane).click();
  await expect(
    menu(pane).getByRole("menuitem", { name: /^前の会話に続ける/ }),
  ).toHaveCount(1);
  await historyItem(pane).focus();
  await page.keyboard.press("ArrowRight");
  await expect(
    history(pane).getByRole("menuitem", { name: /履歴の質問A/ }),
  ).toBeVisible();
  await expect(
    history(pane).getByRole("menuitem", { name: /履歴の質問B.*表示中/ }),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("history-menu-view.png") });
  await page.keyboard.press("ArrowLeft");
  await expect(historyItem(pane)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  const previous = history(pane).getByRole("menuitem", { name: /履歴の質問A/ });
  await previous.focus();
  await page.keyboard.press("Enter");
  await expect(sideChat(page).locator("[data-user-message]")).toHaveText([
    "履歴の質問A",
  ]);
  const input = sideChat(page).getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(input).toBeFocused();
  await input.fill("未送信の質問A");

  // 編集中も同じ質問メニューから別の履歴を開ける。本文の編集・URL は維持する。
  await pane.getByRole("button", { name: "編集", exact: true }).click();
  const body = pane.getByRole("textbox", { name: "本文（Markdown）" });
  await body.fill("編集途中の本文。");
  await expect(ask(pane)).toHaveCount(1);
  await chooseHistory(pane, /履歴の質問B/);
  await expect(body).toHaveValue("編集途中の本文。");
  await expect(
    pane.getByRole("button", { name: "編集", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(sideChat(page).locator("[data-user-message]")).toHaveText([
    "履歴の質問B",
  ]);
  await chooseHistory(pane, /履歴の質問A/);
  await expect(input).toHaveValue("未送信の質問A");
  await expect(sideChat(page).locator("[data-user-message]")).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`${url}$`));
  await ask(pane).click();
  await historyItem(pane).click();
  await page.screenshot({ path: testInfo.outputPath("history-menu-edit.png") });
  await page.keyboard.press("Escape");
  await expect(ask(pane)).toBeFocused();
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(pane.locator("[data-wiki-page-body]")).toContainText(
    "編集途中の本文。",
  );
  await page.reload();
  await expect(pane.locator("[data-wiki-page-body]")).toContainText(
    "編集途中の本文。",
  );

  // 同じノートを会話の右ペインから開いても、旧質問履歴が全件見える。
  const chat = await create<{ id: string }>(page, "chats/create", {
    taskId: task.id,
  });
  await page.goto(`/c/${chat.id}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await mainInput.fill("履歴の検証ノート について");
  await mainInput.press("Enter");
  await main
    .locator("[data-assistant-message] button[data-wiki-term]")
    .first()
    .click();
  const sideNote = page.getByRole("complementary", { name: "ノート" });
  await expect(
    sideNote.getByRole("heading", { name: "履歴の検証ノート" }),
  ).toBeVisible();
  await chooseHistory(sideNote, /履歴の質問B/);
  await expect(sideChat(page).locator("[data-user-message]")).toHaveText([
    "履歴の質問B",
  ]);
  await chooseHistory(sideNote, /履歴の質問A/);
  await expect(sideChat(page).locator("[data-user-message]")).toHaveText([
    "履歴の質問A",
  ]);
  await sideNote.getByRole("button", { name: "編集", exact: true }).click();
  const sideBody = sideNote.getByRole("textbox", { name: "本文（Markdown）" });
  await sideBody.fill("別窓でも残す本文。");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    sideNote
      .getByRole("button", { name: "別ウィンドウで開く", exact: true })
      .click(),
  ]);
  await expect(
    popup.getByRole("textbox", { name: "本文（Markdown）" }),
  ).toHaveValue("別窓でも残す本文。");
  await chooseHistory(popup, /履歴の質問B/);
  await expect(sideChat(page).locator("[data-user-message]")).toHaveText([
    "履歴の質問B",
  ]);
  await expect(
    popup.getByRole("textbox", { name: "本文（Markdown）" }),
  ).toHaveValue("別窓でも残す本文。");
  await expect(
    popup.getByRole("button", { name: "編集", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await popup.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(popup.locator("[data-wiki-page-body]")).toContainText(
    "別窓でも残す本文。",
  );
  await ask(popup).click();
  await historyItem(popup).click();
  await popup.screenshot({
    path: testInfo.outputPath("history-menu-popup.png"),
  });
  await popup.keyboard.press("Escape");
  await expect(ask(popup)).toBeFocused();
});
