import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, type Page, test } from "./fixtures.ts";

const SUMMARY_START = /^回答を開く: 再送が発生/;
const SUMMARY_END = "最後に照合手順を確認します。";

const open = async (page: Page) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
};

const popout = async (
  page: Page,
  label: "メインのチャット" | "サイドチャット",
) => {
  const pending = page.waitForEvent("popup");
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  await palette
    .getByRole("option", { name: new RegExp(`${label}を別ウィンドウで開く`) })
    .click();
  return await pending;
};

test("閉じた回答の全文ツールチップはポップアウトしたメインのチャット内に表示する", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 720, height: 820 });
  await open(page);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("要約が長くなる質問");
  await composer.press("Enter");
  await expect(page.getByText("了解: 要約が長くなる質問")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "回答を閉じる", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await expect(page.getByRole("button", { name: SUMMARY_START })).toBeVisible();
  const popup = await popout(page, "メインのチャット");
  await popup.setViewportSize({ width: 420, height: 760 });
  const summary = popup.getByRole("button", { name: SUMMARY_START });
  await summary.hover();
  await expect(popup.getByRole("tooltip")).toContainText(SUMMARY_END);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await popup.screenshot({
    path: testInfo.outputPath("main-summary-popup.png"),
  });
  await popup.keyboard.press("Escape");
  await expect(popup.getByRole("tooltip")).toHaveCount(0);
  await summary.click();
  await expect(popup.getByText("了解: 要約が長くなる質問")).toBeVisible();
});

test("サイドチャットで要約を全文表示し、別ウィンドウでもリサイズで省略判定を更新する", async ({
  page,
}, testInfo) => {
  await open(page);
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
  const sideComposer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideComposer.fill("最初の補足");
  await sideComposer.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "最初の補足",
  );
  await sideComposer.fill("要約が長くなる質問");
  await sideComposer.press("Enter");
  await expect(side.getByText("了解: 要約が長くなる質問")).toBeVisible();
  await side.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  const summary = side.getByRole("button", { name: SUMMARY_START });
  await expect(summary).toBeVisible();
  await page.setViewportSize({ width: 900, height: 820 });
  await summary.hover();
  await expect(page.getByRole("tooltip")).toContainText(SUMMARY_END);
  await page.screenshot({ path: testInfo.outputPath("side-summary.png") });
  await page.keyboard.press("Escape");
  const popup = await popout(page, "サイドチャット");
  const popupSummary = popup.getByRole("button", { name: SUMMARY_START });
  await popup.setViewportSize({ width: 1200, height: 760 });
  await popupSummary.hover();
  await expect(popup.getByRole("tooltip")).toHaveCount(0);
  await popup.setViewportSize({ width: 420, height: 760 });
  await popupSummary.hover();
  await expect(popup.getByRole("tooltip")).toContainText(SUMMARY_END);
  await expect(popupSummary).toHaveAttribute("aria-expanded", "false");
  await popup.screenshot({
    path: testInfo.outputPath("side-summary-popup.png"),
  });
  await popupSummary.click();
  await expect(popup.getByText("了解: 要約が長くなる質問")).toBeVisible();
});

test("3カラムの幅に合わせて閉じた回答の要約の省略を更新する", async ({
  page,
  baseURL,
}, testInfo) => {
  if (!baseURL) throw new Error("E2E URL がありません");
  await page.setViewportSize({ width: 1456, height: 900 });
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "要約の複数カラム確認" });
  await api.wiki.create({
    taskId: task.id,
    title: "カラム資料甲",
    aliases: [],
    body: "サイドチャットの確認用ノートです。",
  });
  const chat = await api.chats.create({
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("要約が長くなる質問");
  await composer.press("Enter");
  await expect(main.getByText("了解: 要約が長くなる質問")).toBeVisible();
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  const summary = main.getByRole("button", { name: SUMMARY_START });
  await summary.hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await composer.fill("カラム資料甲 を確認");
  await composer.press("Enter");
  const source = main
    .locator("[data-assistant-message] p")
    .filter({ hasText: "カラム資料甲" })
    .first();
  await expect(source).toContainText("カラム資料甲");
  await source.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const toolbar = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("カラム資料甲 とは");
  await sideInput.press("Enter");
  const term = side
    .locator("[data-assistant-message] button[data-wiki-term]")
    .filter({ hasText: "カラム資料甲" })
    .last();
  await expect(term).toBeVisible();
  await term.click();
  await expect(
    page.getByRole("complementary", { name: "ノート" }),
  ).toContainText("サイドチャットの確認用ノートです。");
  await expect(page.locator("[data-column-stack] > [data-column]")).toHaveCount(
    3,
  );
  await summary.hover();
  await expect(page.getByRole("tooltip")).toContainText(SUMMARY_END);
  await expect(summary).toHaveAttribute("aria-expanded", "false");
  await page.screenshot({
    path: testInfo.outputPath("three-column-summary.png"),
  });
});
