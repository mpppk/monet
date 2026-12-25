import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const post = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};

const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const composer = (page: Page) =>
  side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" });

test("独立ノートから質問したサイドチャットをコマンドパレットで別ウィンドウに開ける (#1110)", async ({
  page,
}, testInfo) => {
  test.setTimeout(60000);
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const task = await post(page, "tasks/create", { name: "ノートの別窓" });
  const note = await post(page, "wiki/create", {
    taskId: task.id,
    title: "切り離すノート",
    aliases: [],
    body: "資料本文\n\n```mermaid\nflowchart TD\nA[受付] --> B[集計]\n```",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page
    .getByRole("heading", { name: "切り離すノート", exact: true })
    .waitFor();
  await page.locator("[data-wiki-page-body] .node").first().click();
  await page
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByText("質問", { exact: true })
    .click();
  await expect(side(page).locator("blockquote")).toContainText(
    "図のノード『受付』",
  );
  await composer(page).fill("ノートへの最初の質問");
  await composer(page).press("Enter");
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("ノートへの最初の質問");
  await expect(
    side(page).getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const input = palette.getByRole("combobox");
  await input.fill("ポップアウト");
  const option = palette.getByRole("option", {
    name: /サイドチャットを別ウィンドウで開く/,
  });
  await expect(option).toBeVisible();
  // JSON に由来する引用符が含まれる、本番と同じ動的な識別子でテストする。
  expect(await option.getAttribute("data-command-id")).toContain('"');
  await expect(option).toHaveAttribute("aria-selected", "true");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    option.click(),
  ]);
  await expect(
    side(popup).locator("[data-assistant-message]").last(),
  ).toContainText("ノートへの最初の質問");
  await composer(popup).fill("別ウィンドウで質問");
  await composer(popup).press("Enter");
  await expect(
    side(popup).locator("[data-assistant-message]").last(),
  ).toContainText("別ウィンドウで質問");
  await composer(popup).fill("フロー図の確認");
  await composer(popup).press("Enter");
  await side(popup)
    .locator("svg.flowchart .node")
    .first()
    .scrollIntoViewIfNeeded();
  await side(popup).locator("svg.flowchart .node").first().click();
  const tools = side(popup).getByRole("toolbar", { name: "選択範囲の操作" });
  await expect(tools).toBeVisible();
  await popup.keyboard.press("Escape");
  await expect(tools).toBeHidden();
  await popup.screenshot({ path: testInfo.outputPath("note-side-popout.png") });
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("処理の流れ");
  expect(errors).toEqual([]);
});
