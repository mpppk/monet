import { expect, type Locator, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const selectTextIn = async (container: Locator, text: string) => {
  await container.evaluate((el, needle) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null = walker.nextNode();
    while (node !== null) {
      const idx = node.textContent?.indexOf(needle) ?? -1;
      if (idx >= 0) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const sel = window.getSelection();
        sel?.removeAllRanges();
        sel?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return;
      }
      node = walker.nextNode();
    }
    throw new Error(`Text not found: ${needle}`);
  }, text);
};

const hoverAndClick = async (row: Locator, button: Locator) => {
  await expect(async () => {
    await row.hover();
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
};

test("タスク限定ノートとスレッド限定ノートをサイドパネルで編集・自動保存できる（#648）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  // 1. タスク限定ノートを作成してタスク概要から開く
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("限定ノート編集");
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await page.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);
  const taskUrl = page.url();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const taskRow = tree
    .locator("li[data-task-id]")
    .filter({ has: page.getByText("限定ノート編集", { exact: true }) })
    .locator(":scope > div.group")
    .first();
  await hoverAndClick(
    taskRow,
    taskRow.getByRole("button", { name: /に新しいスレッド$/ }),
  );
  await expect(page).toHaveURL(/\/c\/.+/);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill(
    "タスク限定ノートに書く: 確認メモ|初期のタスク限定本文です。",
  );
  await composer.press("Enter");
  await expect(
    main.getByText("タスク限定ノートの「確認メモ」に書きました。"),
  ).toBeVisible({ timeout: 15_000 });

  // タスク概要へ移動してタスク限定ノートをサイドパネルで開く
  await page.goto(taskUrl);
  const taskNotes = page.getByRole("list", { name: "このタスクのノート" });
  await expect(taskNotes).toBeVisible({ timeout: 10_000 });
  await taskNotes.getByRole("button", { name: /確認メモ/ }).click();

  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane).toContainText("タスク限定ノート");
  await expect(pane).toContainText("初期のタスク限定本文です。");

  // ノートのポップアウトは、質問と表示モードと同じ操作列から起動する（#1000）。
  const popout = pane.getByRole("button", { name: "別ウィンドウで開く" });
  const actions = popout.locator("..");
  await expect(
    actions.getByRole("group", { name: "ノートの表示モード" }),
  ).toBeVisible();
  await expect(
    actions.getByRole("button", { name: "このノートについて質問" }),
  ).toBeVisible();
  const [noteWindow] = await Promise.all([
    page.waitForEvent("popup"),
    popout.click(),
  ]);
  await expect(
    noteWindow.getByText("初期のタスク限定本文です。"),
  ).toBeVisible();
  await returnPopupToOpener(noteWindow);
  await expect.poll(() => noteWindow.isClosed()).toBe(true);

  // 閲覧に戻る前に自動保存される
  await pane.getByRole("button", { name: "編集", exact: true }).click();
  await expect(
    actions.getByRole("group", { name: "ノートの表示モード" }),
  ).toBeVisible();
  const bodyEditor = pane.getByRole("textbox", { name: "本文（Markdown）" });
  await expect(bodyEditor).toHaveValue("初期のタスク限定本文です。");
  // 更新を保留して応答速度に依存せず保存中の表示を確認する（#973）。
  const gate = Promise.withResolvers<void>();
  await page.route(
    "**/orpc/wiki/update",
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  const status = pane.locator(
    'fieldset[aria-label="ノートの表示モード"] + [role="status"]',
  );
  await bodyEditor.fill("自動保存された本文");
  try {
    await expect(status).toHaveAccessibleName("保存中…");
    await expect(status.locator("svg.animate-spin")).toBeVisible();
  } finally {
    gate.resolve();
  }
  await expect(status).toHaveAccessibleName("保存済み");
  await expect(status.locator("svg.lucide-check")).toBeVisible();
  await expect(status).toHaveText("");
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(pane).toContainText("自動保存された本文");

  // 保存に失敗した場合は入力を残し、再試行して保存できる
  await pane.getByRole("button", { name: "編集", exact: true }).click();
  const nextTaskBody = "更新後のタスク限定本文です。\n\n- 確認項目1";
  await bodyEditor.fill(nextTaskBody);
  let failOnce = true;
  await page.route("**/orpc/wiki/update", async (route) => {
    if (failOnce) {
      failOnce = false;
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ message: "temporary error" }),
      });
      return;
    }
    await route.continue();
  });
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(pane.getByRole("alert")).toContainText("保存できませんでした");
  await expect(status).toHaveCount(0);
  await expect(bodyEditor).toHaveValue(nextTaskBody);

  // 再試行で保存成功し、同じパネルに更新後の本文と公開範囲が表示される
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await page.unroute("**/orpc/wiki/update");
  await expect(pane).toContainText("タスク限定ノート");
  await expect(pane).toContainText("更新後のタスク限定本文です。");
  await expect(pane).toContainText("確認項目1");

  // ノートを開き直しても更新後の本文が保持されている
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await taskNotes.getByRole("button", { name: /確認メモ/ }).click();
  await expect(pane).toContainText("タスク限定ノート");
  await expect(pane).toContainText("更新後のタスク限定本文です。");
  await expect(pane).toContainText("確認項目1");

  // 2. スレッド限定ノートをスレッド内で作成して編集・自動保存できる
  const unassignedRow = tree.locator("li[data-unassigned] > div.group");
  await hoverAndClick(
    unassignedRow,
    unassignedRow.getByRole("button", { name: "未所属に新しいスレッド" }),
  );
  await expect(page).toHaveURL(/\/c\/.+/);

  await composer.fill("スレッド限定の分散ロックについて");
  await composer.press("Enter");
  await expect(
    main.getByText("了解: スレッド限定の分散ロックについて"),
  ).toBeVisible();

  const answer = main.locator("[data-assistant-message]").last();
  await selectTextIn(answer, "分散ロック");
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "ノートを作成" }).click();
  await popup
    .getByRole("menu", { name: "ノートの作成先" })
    .getByRole("menuitem", { name: "このスレッドだけに作成" })
    .click();

  const term = main.locator("button[data-wiki-term]", {
    hasText: "分散ロック",
  });
  await expect(term).toBeVisible();
  await term.click();

  await expect(pane).toContainText("スレッド限定ノート");
  await expect(pane).toContainText("分散ロック は回答に出てきた語。");

  // 閲覧に戻る前に自動保存される
  await pane.getByRole("button", { name: "編集", exact: true }).click();
  await expect(bodyEditor).toHaveValue(/分散ロック は回答に出てきた語。/);
  await bodyEditor.fill("変更したスレッドノート本文");
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(pane).toContainText("変更したスレッドノート本文");

  // 編集して保存し、直後と開き直し後の両方で更新されている
  await pane.getByRole("button", { name: "編集", exact: true }).click();
  await bodyEditor.fill("スレッド限定で編集した本文です。\n\n- メモA");
  await pane.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(pane).toContainText("スレッド限定ノート");
  await expect(pane).toContainText("スレッド限定で編集した本文です。");
  await expect(pane).toContainText("メモA");

  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await term.click();
  await expect(pane).toContainText("スレッド限定ノート");
  await expect(pane).toContainText("スレッド限定で編集した本文です。");
  await expect(pane).toContainText("メモA");
});
