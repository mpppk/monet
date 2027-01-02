import {
  call,
  openHistory,
  openProposals,
  openSideProposals,
  popOutSide,
  rowOf,
  started,
  starts,
} from "./cos-start-menu.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const listOf = (pane: Locator) =>
  pane.getByRole("region", { name: "CoSの推奨アクション" });
const rowsOf = (pane: Locator) => listOf(pane).locator("[data-cos-action]");

/** CoS に頼んで、認証調査の提案を CI調査 にまとめて取り下げさせる（モックの Claude と一時 DB）。 */
const withdraw = async (pane: Locator, side: boolean) => {
  const box = pane.getByRole("textbox", {
    name: side ? "サイドチャットのメッセージ" : "メッセージ",
    exact: true,
  });
  await expect(rowsOf(pane)).toHaveCount(2, { timeout: 15_000 });
  await expect(
    pane.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0, { timeout: 15_000 });
  if (!(await box.isVisible()))
    await pane.getByRole("button", { name: "メッセージを追加" }).last().click();
  await box.fill("CoSの提案の変更テスト「認証も調べる」まとめる");
  await box.press("Enter");
  await expect(rowsOf(pane)).toHaveCount(1, { timeout: 15_000 });
};

const setTask = (page: Page, id: string, status: string) =>
  call(page, "tasks/updateProgress", { id, status });

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  test(`${place}のCoSで、完了した依頼と取り下げた提案を履歴で見分け、一覧が空でも開いて元に戻せる`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1500, height: 900 });
    const { main } = await openProposals(page);
    let [view, pane] = [page, main];
    if (place !== "メイン") pane = await openSideProposals(page, main);
    await withdraw(pane, place !== "メイン");
    if (place === "別ウィンドウ") {
      const out = await popOutSide(page);
      [view, pane] = [out.popup, out.pane];
    }
    const list = listOf(pane);
    // 折りたたみ欄は出さない
    await expect(list.locator("details")).toHaveCount(0);
    await expect(list.getByText("CI調査に統合したため")).toHaveCount(0);
    const row = rowOf(pane, "CI調査");
    await starts(pane).click();
    await expect(started(pane)).toHaveCount(1);
    const chatId =
      (await started(pane).getAttribute("href"))?.split("/c/")[1] ?? "";
    const { chat } = await call<{ chat: { taskId: string } }>(
      page,
      "chats/get",
      { id: chatId },
    );

    // 回答が終わっただけの依頼は一覧に残り、完了には入らない
    await expect(
      row.getByRole("img", { name: "回答終了", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
    let history = await openHistory(pane);
    const done = history.getByRole("region", { name: /^完了/ });
    const withdrawn = history.getByRole("region", { name: /^取り下げ/ });
    await expect(done).toContainText("完了（0件）");
    await expect(done).toContainText("完了したアクションはありません。");
    await expect(withdrawn).toContainText("取り下げ（1件）");
    await expect(withdrawn.getByRole("listitem")).toContainText(
      /認証調査.*理由: .*CI調査に統合したため/,
    );
    await view.keyboard.press("Escape");
    await expect(history).toHaveCount(0);
    await expect(
      list.getByRole("button", { name: "推奨アクション全体の操作" }),
    ).toBeFocused();

    // タスクが完了したら、チェックを見せてから一覧を外れて履歴に入る
    await setTask(page, chat.taskId, "done");
    await expect(
      row.getByRole("img", { name: "タスク完了", exact: true }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(rowsOf(pane)).toHaveCount(0, { timeout: 15_000 });
    await expect(list).toContainText("今のアクションはありません。");
    history = await openHistory(pane);
    await expect(done).toContainText("完了（1件）");
    await expect(
      done.getByRole("link", { name: "CI調査", exact: true }),
    ).toHaveAttribute("href", `/c/${chatId}`);
    await expect(done).not.toContainText("認証調査");
    await expect(withdrawn).toContainText("取り下げ（1件）");
    await expect(withdrawn).not.toContainText("CI調査を");
    await view.screenshot({ path: testInfo.outputPath("history.png") });

    // 完了から戻すと、一覧へ戻って履歴からは外れる
    await setTask(page, chat.taskId, "in_progress");
    await expect(done).toContainText("完了（0件）", { timeout: 10_000 });
    await expect(rowsOf(pane)).toHaveCount(1);
    await setTask(page, chat.taskId, "done");
    await expect(done).toContainText("完了（1件）", { timeout: 15_000 });

    // 取り下げを元に戻すと、始める前の提案として一覧に出る
    await withdrawn.getByRole("button", { name: "認証調査を元に戻す" }).click();
    await expect(withdrawn).toContainText("取り下げ（0件）");
    await expect(history).toBeVisible();
    await view.keyboard.press("Escape");
    await expect(rowsOf(pane)).toHaveCount(1);
    await expect(rowOf(pane, "認証調査")).toBeVisible();
    await expect(started(pane)).toHaveCount(0);
  });

test("一覧が空でも、開き直したあとやタスクのアーカイブ後に、畳んだ見出しから履歴を開いて担当の会話へ進める", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { main } = await openProposals(page);
  await withdraw(main, false);
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  const chatId =
    (await started(main).getAttribute("href"))?.split("/c/")[1] ?? "";
  const { chat } = await call<{ chat: { taskId: string } }>(page, "chats/get", {
    id: chatId,
  });
  await setTask(page, chat.taskId, "done");
  await expect(rowsOf(main)).toHaveCount(0, { timeout: 20_000 });
  await page.reload();
  const list = listOf(main);
  await expect(list).toContainText("今のアクションはありません。");
  await page.screenshot({ path: testInfo.outputPath("empty.png") });
  await call(page, "tasks/setArchived", { id: chat.taskId, archived: true });
  await list
    .getByRole("button", { name: "推奨アクション", exact: true })
    .press("Enter");
  await expect(list.getByText("今のアクションはありません。")).toBeHidden();
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await page.setViewportSize({ width: 375, height: 700 });
  const history = await openHistory(main);
  await expect(history).toContainText("（アーカイブ済み）", {
    timeout: 10_000,
  });
  await expect(history).toContainText("取り下げ（1件）");
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
  expect(
    await history.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0);

  // 元に戻せなかった理由は、ダイアログの中に出す
  await page.route("**/orpc/cos/restore", (route) =>
    route.fulfill({ json: { json: false } }),
  );
  await history.getByRole("button", { name: "認証調査を元に戻す" }).click();
  await expect(history.getByRole("alert")).toContainText("元に戻せません");
  await expect(history).toContainText("取り下げ（1件）");
  await page.unrouteAll({ behavior: "wait" });

  await history
    .getByRole("button", { name: "CI調査をサイドチャットで開く" })
    .click();
  await expect(history).toHaveCount(0);
  await expect(
    page
      .getByRole("complementary", { name: "サイドチャット" })
      .getByText(/完了条件/)
      .first(),
  ).toBeVisible();
});

test("別の会話で達成済みとして外した提案は、理由・達成した会話・完了条件ごとの根拠を履歴で確かめて戻せる（#1347）", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { main } = await openProposals(page);
  const requestId = crypto.randomUUID();
  // 外すまでの処理は cos-achieved.test.ts で確かめる。ここでは、残った記録の表示を確かめる
  await page.route("**/orpc/cos/withdrawn", (route) =>
    route.fulfill({
      json: {
        json: [
          {
            id: requestId,
            title: "図タブの PR を準備",
            taskName: "図タブ",
            reason: "リリース作業で公開済み",
            at: Date.now(),
            autoReleased: false,
            achieved: {
              chatId: "release",
              questionId: "q",
              noticeId: "n",
              purpose: "図を一覧できるようにしました",
              conditions: [
                {
                  condition: "図をタブで一覧できること",
                  quotes: ["図を一覧できるようにしました"],
                },
                {
                  condition: "PR を作成すること",
                  quotes: ["PR #1346 を作成してマージしました".repeat(8)],
                },
              ],
            },
            achievedChat: { id: "release", title: "v0.79.0 のリリース" },
          },
        ],
      },
    }),
  );
  await expect(rowsOf(main)).toHaveCount(2, { timeout: 15_000 });
  const restored: string[] = [];
  await page.route("**/orpc/cos/restore", (route) => {
    restored.push(route.request().postData() ?? "");
    return route.fulfill({ json: { json: true } });
  });
  await page.reload();
  const history = await openHistory(main);
  const item = history
    .getByRole("region", { name: /^取り下げ/ })
    .getByRole("listitem");
  await expect(item).toContainText("理由: リリース作業で公開済み");
  await expect(
    item.getByRole("link", { name: "v0.79.0 のリリース" }),
  ).toHaveAttribute("href", "/c/release");
  const evidence = item.getByText("「図を一覧できるようにしました」").first();
  await expect(evidence).toBeHidden();
  await item.getByText("達成の根拠").click();
  await expect(evidence).toBeVisible();
  await expect(item.getByText("PR を作成すること")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("achieved.png") });
  await page.setViewportSize({ width: 375, height: 700 });
  expect(
    await history.evaluate((node) => node.scrollWidth - node.clientWidth),
  ).toBeLessThanOrEqual(0);
  await item.getByRole("button", { name: /元に戻す$/ }).click();
  await expect.poll(() => restored.length).toBe(1);
  expect(restored[0]).toContain(requestId);
  await page.unrouteAll({ behavior: "wait" });
});
