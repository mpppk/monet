import path from "node:path";
import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const post = async (page: Page, method: string, json: object) => {
  const res = await page.request.post(`/orpc/${method}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()).json;
};
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const input = (page: Page) =>
  side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" });
const images = (page: Page) =>
  side(page).getByRole("list", { name: "添付する画像" });
const ask = async (page: Page) => {
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
};

test("同じ環境Wikiノートからタスク別に画像付き下書きを保持し、別窓へ移しても混ぜない (#1102)", async ({
  page,
}, testInfo) => {
  const env = await post(page, "environments/create", {
    name: "共有Wiki",
    directories: [path.resolve(".")],
  });
  const a = await post(page, "tasks/create", {
    name: "タスクA",
    environmentId: env.id,
  });
  const b = await post(page, "tasks/create", {
    name: "タスクB",
    environmentId: env.id,
  });
  const note = await post(page, "wiki/create", {
    taskId: a.id,
    title: "共有メモ",
    body: "引用にする文章。",
    aliases: [],
  });
  const url = (id: string) => `/t/${id}/wiki/${note.id}#token=e2e-token`;
  await page.goto(url(a.id));
  await expect(
    page.getByRole("heading", { name: "共有メモ", exact: true }),
  ).toBeVisible();
  await ask(page);
  await input(page).fill("Aの質問");
  await side(page)
    .getByTestId("image-input")
    .setInputFiles(
      path.join(import.meta.dirname, "..", "fixtures", "images", "red-7.png"),
    );
  await expect(images(page).getByRole("img")).toHaveCount(1);
  await side(page)
    .getByRole("button", { name: "サイドチャットを閉じる" })
    .click();
  await page.goto(url(b.id));
  await expect(
    page.getByRole("heading", { name: "共有メモ", exact: true }),
  ).toBeVisible();
  await ask(page);
  await expect(input(page)).toHaveValue("");
  await expect(images(page)).toHaveCount(0);
  await input(page).fill("Bの質問");
  await page.goto(url(a.id));
  await ask(page);
  await expect(input(page)).toHaveValue("Aの質問");
  await expect(images(page).getByRole("img")).toHaveCount(1);
  await input(page).press("Enter");
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("Aの質問");
  await expect(
    side(page).getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await input(page).fill("別窓に移す質問");
  await side(page)
    .getByTestId("image-input")
    .setInputFiles(
      path.join(import.meta.dirname, "..", "fixtures", "images", "red-7.png"),
    );
  await expect(images(page).getByRole("img")).toHaveCount(1);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  await expect(input(popup)).toHaveValue("別窓に移す質問");
  await expect(images(popup).getByRole("img")).toHaveCount(1);
  await popup.screenshot({ path: testInfo.outputPath("draft-popout.png") });
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await expect(input(page)).toHaveValue("別窓に移す質問");
  await expect(images(page).getByRole("img")).toHaveCount(1);
  await page.goto(url(b.id));
  await ask(page);
  await expect(input(page)).toHaveValue("Bの質問");
  await expect(images(page)).toHaveCount(0);
});
