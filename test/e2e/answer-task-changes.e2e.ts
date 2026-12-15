import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("確定したタスク・関連リンクの変更だけを該当する回答に残す（#673）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const taskName = "公開前の確認";
  const task = await api.tasks.create({ name: taskName });
  const messageOf = (text: string) => ({
    id: randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text }],
  });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: messageOf("確定したタスク変更を試す"),
  });
  await expect
    .poll(async () => (await api.chats.get({ id: chatId })).chat.status)
    .toBe("idle");
  await page.goto(`${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const changeList = main.getByRole("list", { name: "回答での変更" });
  const answer = main.getByText(
    "設計レビューを作成し、タスクを完了にしました。",
  );
  const mainChanges = main.getByRole("button", { name: "5件の変更" });
  await expect(answer).toBeVisible();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "false");
  await expect(changeList).toHaveCount(0);
  // 開いている回答でも「N件の変更」ボタンがコピーボタンなどと同じ行に並ぶ（#785）
  const copyButton = main.getByRole("button", { name: "回答をコピー" });
  const copyBox = await copyButton.boundingBox();
  const changesBox = await mainChanges.boundingBox();
  expect(copyBox).not.toBeNull();
  expect(changesBox).not.toBeNull();
  if (copyBox && changesBox) {
    expect(Math.abs(copyBox.y - changesBox.y)).toBeLessThan(8);
  }
  await mainChanges.click();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "true");
  const listBox = await changeList.boundingBox();
  expect(listBox).not.toBeNull();
  if (changesBox && listBox) {
    expect(listBox.y).toBeGreaterThanOrEqual(
      changesBox.y + changesBox.height - 2,
    );
  }
  await expect(changeList.getByRole("listitem")).toHaveText([
    "タスク「設計レビュー」を作成",
    "このタスクの状態を「未着手」から「完了」に変更",
    "このタスクの関連リンク「旧仕様」を追加",
    "このタスクの関連リンク「API 仕様」を更新",
    "このタスクから関連リンク「API 仕様」を削除",
  ]);
  await expect(
    changeList.getByRole("link", { name: "設計レビュー" }),
  ).toHaveAttribute("href", /^\/t\//);
  await expect(
    changeList.getByRole("link", { name: "このタスク" }),
  ).toHaveCount(0);
  await expect(
    changeList
      .getByRole("listitem")
      .last()
      .getByRole("link", { name: "API 仕様" }),
  ).toHaveCount(0);

  await mainChanges.click();
  await expect(changeList).toHaveCount(0);
  await expect(answer).toBeVisible();
  await mainChanges.click();
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "false");
  await mainChanges.click();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "true");
  await expect(changeList.getByRole("listitem")).toHaveText([
    "タスク「設計レビュー」を作成",
    "このタスクの状態を「未着手」から「完了」に変更",
    "このタスクの関連リンク「旧仕様」を追加",
    "このタスクの関連リンク「API 仕様」を更新",
    "このタスクから関連リンク「API 仕様」を削除",
  ]);
  await expect(answer).toBeHidden();
  await mainChanges.click();
  await expect(changeList).toBeHidden();
  await main.getByRole("button", { name: /^回答を開く/ }).click();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "true");
  await expect(changeList.getByRole("listitem")).toHaveCount(5);

  // 開き直しても同じ回答に表示される。回答からサイドチャットを開いて別の関連リンクを保存する。
  await page.reload();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "false");
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await mainChanges.click();
  await expect(changeList.getByRole("listitem")).toHaveCount(5);
  await expect(answer).toBeHidden();
  await main.getByRole("button", { name: /^回答を開く/ }).click();
  await expect(mainChanges).toHaveAttribute("aria-expanded", "false");
  await mainChanges.click();
  await expect(changeList.getByRole("listitem")).toHaveCount(5);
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
  const box = side.getByRole("textbox", { name: "サイドチャットのメッセージ" });
  await box.fill("移行ガイドをサイドで保存");
  await box.press("Enter");
  await expect(side.getByText("移行ガイドを保存しました。")).toBeVisible();
  const sideChanges = side.getByRole("list", { name: "回答での変更" }).last();
  await expect(side.getByRole("button", { name: "1件の変更" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(sideChanges).toHaveText(
    "このタスクの関連リンク「移行ガイド」を追加",
  );
  await expect(
    sideChanges.getByRole("link", { name: "移行ガイド" }),
  ).toHaveAttribute("href", "https://example.com/migrate");
  await side
    .getByRole("button", { name: "回答を閉じる", exact: true })
    .last()
    .click();
  const sideChangesToggle = side.getByRole("button", { name: "1件の変更" });
  await expect(sideChangesToggle).toHaveAttribute("aria-expanded", "false");
  await sideChangesToggle.click();
  await expect(sideChanges).toHaveText(
    "このタスクの関連リンク「移行ガイド」を追加",
  );
  await expect(side.getByText("移行ガイドを保存しました。")).toBeHidden();
  const branches = (await api.chats.list()).filter(
    (chat) => chat.parentId === chatId,
  );
  expect(branches).toHaveLength(1);
  const branch = branches[0];
  if (branch === undefined) throw new Error("サイドチャットがありません");
  await page.goto(pathForChat(branch.id));
  await expect(
    main.getByRole("list", { name: "回答での変更" }).last(),
  ).toHaveText("このタスクの関連リンク「移行ガイド」を追加");

  // スレッドを未所属に移すと、タスクのタイトルとリンクが表示される（#792）
  await api.chats.setTask({ id: chatId, taskId: null });
  await page.goto(pathForChat(chatId));
  await mainChanges.click();
  await expect(changeList.getByRole("listitem")).toHaveText([
    "タスク「設計レビュー」を作成",
    `タスク「${taskName}」の状態を「未着手」から「完了」に変更`,
    `タスク「${taskName}」の関連リンク「旧仕様」を追加`,
    `タスク「${taskName}」の関連リンク「API 仕様」を更新`,
    `タスク「${taskName}」から関連リンク「API 仕様」を削除`,
  ]);
  await expect(
    changeList.getByRole("link", { name: taskName }).first(),
  ).toHaveAttribute("href", `/t/${task.id}`);

  const noChanges = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: messageOf("変更なしの操作を試す"),
  });
  await page.goto(pathForChat(noChanges.chatId));
  await expect(
    main.getByText("保存済みの内容を変更する必要はありませんでした。"),
  ).toBeVisible();
  await expect(main.getByRole("list", { name: "回答での変更" })).toHaveCount(0);
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await expect(main.getByRole("button", { name: /件の変更$/ })).toHaveCount(0);

  const deleted = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: messageOf("履歴の確認用タスクを削除"),
  });
  await page.goto(pathForChat(deleted.chatId));
  await expect(
    main.getByText("不要になったタスクを整理しました。"),
  ).toBeVisible();
  const deleteChanges = main.getByRole("list", { name: "回答での変更" });
  await expect(deleteChanges).toHaveText(`タスク「${taskName}」を削除`);
  await expect(deleteChanges.getByRole("link")).toHaveCount(0);
});

test("生成中に変更が増えても開いた一覧を維持する（#694）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "生成中の変更を確認" });
  const chat = await api.chats.create({ taskId: task.id });
  await page.goto(`${pathForChat(chat.id)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = main.getByTestId("open-composer");
  await opener.or(input).first().waitFor();
  if (!(await input.isVisible())) await opener.click();
  await input.fill("確定したタスク変更を試す 生成中の開閉を確認");
  await input.press("Enter");
  await expect(main.getByRole("button", { name: "1件の変更" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(main.getByRole("button", { name: "5件の変更" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(
    main.getByRole("list", { name: "回答での変更" }).getByRole("listitem"),
  ).toHaveCount(5);
});

test("変更した項目とスヌーズの終了日時を回答に残す（#680）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "公開手順の確認" });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "タスクの変更項目を記録する" }],
    },
  });
  await page.goto(`${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const lists = main.getByRole("list", { name: "回答での変更" });
  const name = "公開手順の最終確認";
  const updates = lists.first();
  const expectUpdates = async () => {
    for (const change of [
      `このタスクの名前を「公開手順の確認」から「${name}」に変更`,
      "このタスクの状態を「未着手」から「進行中」に変更",
      "このタスクの説明を更新",
      "このタスクの進捗メモを更新",
      "このタスクの完了期限を「2099-01-02」に変更",
    ]) {
      await expect(updates).toContainText(change);
    }
  };
  await expectUpdates();
  await page.reload();
  await expectUpdates();

  const until = "2099-01-02T09:30:00+09:00";
  const formatted = await page.evaluate(
    (value) => new Date(value).toLocaleString("ja-JP"),
    until,
  );
  await main
    .getByRole("button", { name: "メッセージを追加", exact: true })
    .last()
    .click();
  const composer = main.getByRole("textbox", { name: "メッセージ" });
  await composer.fill(`ツールでスヌーズ: ${until}|needs_review`);
  await composer.press("Enter");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  const snooze = lists.last();
  await expect(snooze.getByRole("listitem")).toHaveText([
    "このタスクの状態を「進行中」から「保留」に変更",
    `このタスクを ${formatted} までスヌーズ（終了後の状態は「要確認」）`,
  ]);
  await page.reload();
  await expect(snooze).toContainText(`${formatted} までスヌーズ`);
});

test("Cosense のページと Slack の下書き・送信も回答の変更に残す", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "議事録の共有" });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "Cosense と Slack に書いて" }],
    },
  });
  await page.goto(`${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("議事録を書いて共有しました。")).toBeVisible();
  const changeList = main.getByRole("list", { name: "回答での変更" });
  await expect(changeList.getByRole("listitem")).toHaveText([
    "Cosense（e2e-notes）のページ「議事録」を作成",
    "Slack の #dev-team に下書きを作成",
    "Slack の #dev-team にメッセージを送信",
  ]);
  await expect(
    changeList.getByRole("link", { name: "議事録" }),
  ).toHaveAttribute("href", "https://scrapbox.io/e2e-notes/議事録");
  await expect(
    changeList.getByRole("link", { name: "メッセージ" }),
  ).toHaveAttribute("href", "https://example.slack.com/archives/C1/p1");

  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await main.getByRole("button", { name: "3件の変更" }).click();
  await expect(changeList.getByRole("listitem")).toHaveCount(3);
});

test("Chrome のタブを回答を閉じた後も変更から開ける", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "資料の確認" });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "Chrome で資料を開いて" }],
    },
  });
  let canFocusChromeTab = false;
  await page.route("**/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.canFocusChromeTab = canFocusChromeTab;
    await route.fulfill({ response, json: body });
  });
  await page.goto(`${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("資料を開きました。")).toBeVisible();
  const changeList = main.getByRole("list", { name: "回答での変更" });

  const link = changeList.getByRole("link", { name: "開発ガイド" });
  await expect(changeList.getByRole("listitem").first()).toHaveText(
    "Chrome で「開発ガイド」を開く",
  );
  await expect(link).toHaveAttribute("href", "https://example.com/docs");
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  await main.getByRole("button", { name: "1件の変更" }).click();
  await expect(link).toBeVisible();
  await page
    .context()
    .route("https://example.com/docs", (route) =>
      route.fulfill({ body: "Docs" }),
    );
  const popup = page.waitForEvent("popup");
  await link.click();
  await expect(await popup).toHaveURL("https://example.com/docs");

  await (await popup).close();
  // OS の操作は行わず、サーバがタブを見つけられなかった場合と操作失敗時の表示を確かめる。
  canFocusChromeTab = true;
  let expectedId = 42;
  let focusStatus: "focused" | "missing" | "failed" = "missing";
  let focusCalls = 0;
  await page.route("**/chrome/focusTab", async (route) => {
    focusCalls += 1;
    expect(route.request().postDataJSON().json.tabId).toBe(expectedId);
    await route.fulfill({ json: { json: focusStatus } });
  });
  await page.reload();
  await expect(link).toBeVisible();
  await link.click({ modifiers: ["Meta"] });
  expect(focusCalls).toBe(0);
  await link.click();
  expect(focusCalls).toBe(1);
  await expect(changeList.getByRole("status")).toContainText(
    "タブはもう閉じられています",
  );
  await expect(
    changeList.getByRole("link", { name: "新しいタブで開く" }),
  ).toHaveAttribute("href", "https://example.com/docs");

  const reopen = changeList.getByRole("link", { name: "新しいタブで開く" });
  await page.route("**/chrome/openTab", async (route) => {
    expect(route.request().postDataJSON().json.url).toBe(
      "https://example.com/docs",
    );
    await route.fulfill({ json: { json: 73 } });
  });
  await reopen.click();
  await expect(reopen).toBeHidden();
  expectedId = 73;
  focusStatus = "focused";
  await page.reload();
  await link.click();
  await expect.poll(() => focusCalls).toBe(2);
  focusStatus = "missing";
  await link.click();
  await expect(reopen).toBeVisible();
  expectedId = 42;
  focusStatus = "failed";
  await link.click();
  await expect.poll(() => focusCalls).toBe(4);
  await expect(changeList.getByRole("status")).toContainText(
    "Chrome を操作できませんでした",
  );
  const fallback = page.waitForEvent("popup");
  await reopen.click();
  await expect(await fallback).toHaveURL("https://example.com/docs");
  await expect(reopen).toBeHidden();
});
