import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const askNew = async (scope: ReturnType<Page["locator"]>) => {
  await scope.getByRole("button", { name: "このノートについて質問" }).click();
  await scope.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
};

test("チャットから開いたノートの回答は呼び出し元へ返り、独立ノートでは返らない (#1100)", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const task = await rpc(page, "tasks/create", { name: "ノートの起点確認" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "起点確認資料",
    aliases: [],
    body: "資料の本文",
  });
  const parent = await rpc(page, "chats/create", { taskId: task.id });
  await page.goto(`/c/${parent.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("起点確認資料を参照する");
  await composer.press("Enter");
  const term = main.locator("button[data-wiki-term]", {
    hasText: "起点確認資料",
  });
  await expect(term).toBeVisible();
  await term.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await askNew(pane);
  const request = page.waitForRequest((r) =>
    r.url().endsWith("/orpc/wiki/ask"),
  );
  const input = side(page).getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("ノートの別視点");
  await input.press("Enter");
  expect(
    ((await request).postDataJSON() as { json: { originChatId: string } }).json
      .originChatId,
  ).toBe(parent.id);
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("ノートの別視点");
  const cards = main.getByRole("region", { name: "サイドチャットの結果" });
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText("ノートの別視点");
  await cards
    .first()
    .getByRole("switch", { name: "AIのコンテキストに含める" })
    .click();
  await expect(
    cards.first().getByRole("switch", { name: "AIのコンテキストに含める" }),
  ).toHaveAttribute("aria-checked", "false");
  await page.screenshot({ path: info.outputPath("note-parent-result.png") });
  // ポップアウトからの続きの質問も、同じ実際の親へ結果が返る。
  await side(page).click();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  const popupInput = side(popup).getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await popupInput.fill("別窓から再確認");
  await popupInput.press("Enter");
  await expect(
    side(popup).locator("[data-assistant-message]").last(),
  ).toContainText("別窓から再確認");
  await expect(cards).toHaveCount(2);
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  // 同じノートを独立画面で開いた場合は、架空の親を作らない。
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page
    .getByRole("heading", { name: "起点確認資料", exact: true })
    .waitFor();
  await askNew(page.locator("body"));
  const independent = page.waitForRequest((r) =>
    r.url().endsWith("/orpc/wiki/ask"),
  );
  await side(page)
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill("独立の質問");
  await side(page)
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .press("Enter");
  expect(
    ((await independent).postDataJSON() as { json: { originChatId?: string } })
      .json.originChatId,
  ).toBeUndefined();
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("独立の質問");
  const parentRead = await rpc(page, "chats/get", { id: parent.id });
  expect(
    parentRead.messages.filter(
      (m: { parts: { data?: { sideChat?: string } }[] }) =>
        m.parts.some((part) => part.data?.sideChat === "completed"),
    ),
  ).toHaveLength(2);
});

test("スレッド限定ノートをサイドから開いた引用質問は、メインでなく実際の起点を分岐元にする (#1100)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const parent = await rpc(page, "chats/create", {});
  await rpc(page, "wiki/createScoped", {
    chatId: parent.id,
    title: "限定資料",
    body: "限定資料の固有の本文",
    aliases: [],
  });
  await page.goto(`/c/${parent.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("親の質問");
  await composer.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "親の質問",
  );
  await main
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  await main
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問", exact: true })
    .click();
  await main.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const branchReq = page.waitForRequest((r) =>
    r.url().endsWith("/orpc/chat/branch"),
  );
  const first = side(page)
    .first()
    .getByRole("textbox", { name: "サイドチャットのメッセージ" });
  await first.fill("限定資料について");
  await first.press("Enter");
  const branchId = (
    (await branchReq).postDataJSON() as { json: { branchId: string } }
  ).json.branchId;
  const term = side(page)
    .first()
    .locator("button[data-wiki-term]", { hasText: "限定資料" });
  await expect(term).toBeVisible();
  await term.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane).toContainText("スレッド限定ノート");
  await pane
    .locator("[data-wiki-page-body] p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  await pane
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問", exact: true })
    .click();
  await expect(side(page)).toHaveCount(2);
  const nestedReq = page.waitForRequest((r) =>
    r.url().endsWith("/orpc/chat/branch"),
  );
  const nested = side(page)
    .last()
    .getByRole("textbox", { name: "サイドチャットのメッセージ" });
  await nested.fill("実際の起点で質問");
  await nested.press("Enter");
  expect(
    ((await nestedReq).postDataJSON() as { json: { parentId: string } }).json
      .parentId,
  ).toBe(branchId);
  await expect(
    side(page).last().locator("[data-assistant-message]").last(),
  ).toContainText("実際の起点で質問");
});
