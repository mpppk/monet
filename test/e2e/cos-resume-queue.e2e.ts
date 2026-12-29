import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Locator, Page } from "@playwright/test";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text", text }],
});

const send = async (pane: Locator, text: string) => {
  const add = pane.getByRole("button", { name: "メッセージを追加" });
  const box = pane.getByRole("textbox", { name: /メッセージ$/ });
  await expect(add.or(box).first()).toBeVisible();
  if (!(await box.isVisible())) await add.click();
  await box.fill(text);
  await pane.getByRole("button", { name: "送信", exact: true }).click();
};

/** CoS の会話を開いた場所。サイドチャットは CoS の回答から分岐した会話。 */
const openPane = async (page: Page, place: string) => {
  const main = page.getByRole("region", { name: "メインのチャット" });
  if (place === "メイン") return main;
  await send(main, "届いた背景記録を教えて");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }),
  ).toBeVisible();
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
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  if (place === "サイドチャット") return side;
  await send(side, "届いた背景記録を教えて");
  await expect(
    side.getByRole("button", { name: "回答をコピー" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .getByRole("dialog", { name: "コマンドパレット" })
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  return popup.getByRole("complementary", { name: "サイドチャット" });
};

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  test(`委任先の予約が一時停止中なら、${place}のカードで担当と予約を確かめて再開でき、後続が始まる`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const api: RouterClient<Router> = createORPCClient(
      new RPCLink({
        url: `${baseURL}/orpc`,
        headers: { authorization: "Bearer e2e-token" },
      }),
    );
    const name = `予約の再開${crypto.randomUUID().slice(0, 6)}`;
    const env = await api.environments.create({
      name,
      directories: [process.cwd()],
      cosSettings: { limit: 1, worktree: false, events: false },
    });
    const task = await api.tasks.create({
      name: "認証",
      environmentId: env.id,
    });
    // 担当の回答を止めて、予約が一時停止した状態にする
    const { chatId } = await api.chats.start({
      taskId: task.id,
      chatId: crypto.randomUUID(),
      message: message("じっくり数えて"),
    });
    await api.queue.add({ chatId, message: message("予約の一つ目") });
    await api.queue.add({ chatId, message: message("予約の二つ目") });
    await api.chat.stop({ chatId });
    await expect
      .poll(async () => {
        const { active, paused } = await api.queue.list({ chatId });
        return !active && paused;
      })
      .toBe(true);

    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const pane = await openPane(page, place);
    await send(pane, `CoSの既存担当テスト chat_id: ${chatId}`);
    const panel = pane.getByRole("region", { name: "CoSの推奨アクション" });
    await panel.getByRole("button", { name: "この提案を自動委任" }).click();
    await expect(
      panel.getByText("自動委任 · 委任先の予約が一時停止中"),
    ).toBeVisible();

    const toggle = panel.getByRole("button", { name: "予約を確認" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const details = panel.getByRole("region", { name: /の一時停止中の予約$/ });
    await expect(details.getByRole("listitem")).toHaveText([
      "予約の一つ目",
      "予約の二つ目",
    ]);
    await expect(details.getByRole("link")).toHaveAttribute(
      "href",
      `/c/${chatId}`,
    );

    // 表示したあとに担当の会話で予約が変わったら、古い内容のまま再開しない
    const resume = details.getByRole("button", { name: "2 件の予約を再開" });
    await expect(resume).toBeEnabled();
    await expect(resume).toBeInViewport({ ratio: 1 });
    const held = Promise.withResolvers<void>();
    await page.context().route("**/orpc/queue/list", async (route) => {
      await held.promise;
      await route.continue();
    });
    const { items } = await api.queue.list({ chatId });
    await api.queue.update({ id: items[1]?.id ?? "", text: "書き換えた予約" });
    await resume.click();
    await expect(
      pane.getByRole("alert").filter({ hasText: "予約の内容が変わった" }),
    ).toBeVisible();
    expect((await api.queue.list({ chatId })).paused).toBe(true);
    held.resolve();
    await expect(details.getByRole("listitem").last()).toHaveText(
      "書き換えた予約",
    );

    // 連打しても、予約と後続は一度ずつ送る
    await resume.dblclick();
    await expect(details).toHaveCount(0);
    await expect(
      pane.getByRole("region", { name: "開始済みアクション" }),
    ).toContainText("回答終了 1件", { timeout: 20_000 });
    const { messages } = await api.chats.get({ id: chatId });
    expect(
      messages
        .filter((m) => m.role === "user")
        .map((m) => (m.parts as { text?: string }[])[0]?.text?.split("\n")[0]),
    ).toEqual([
      "じっくり数えて",
      "予約の一つ目",
      "書き換えた予約",
      "後続の作業をする",
    ]);
  });
