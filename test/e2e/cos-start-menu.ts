import { expect, type Locator, type Page } from "@playwright/test";

/** 一覧の行。始める前の提案と、開始済みの依頼の両方。 */
export const rowOf = (scope: Locator, title: string) =>
  scope.locator("[data-cos-action]").filter({ hasText: title }).first();

/** 「開始」（すぐに始める）の再生アイコン。 */
export const starts = (scope: Locator) =>
  scope.getByRole("button", { name: /」を開始$/ });
/** 「前提の完了後に開始」のアイコン。 */
export const startsAfter = (scope: Locator) =>
  scope.getByRole("button", { name: /」を前提の完了後に開始$/ });
/** 始められる（まだ登録も送信もしていない）提案のアイコン。 */
export const startable = (scope: Locator) =>
  scope.getByRole("button", { name: /」を(前提の完了後に)?開始$/ });

/** 開始済みの依頼の名前（担当の会話へのリンク）。 */
export const started = (scope: Locator) =>
  scope.locator("[data-cos-action] > a");
/** 見出しに出す、担当の状態ごとの件数。 */
export const counts = (scope: Locator) => scope.locator("[data-cos-counts]");

export const rowMenu = (row: Locator) =>
  row.getByRole("button", { name: /」のメニュー$/ });
/** 行の「…」から項目を選ぶ。 */
export const choose = async (row: Locator, name: string) => {
  await rowMenu(row).click();
  await row.getByRole("menuitem", { name, exact: true }).click();
};
/** 行の詳細を固定して開く。開いていればそのまま返す。 */
export const openDetail = async (row: Locator) => {
  const dialog = row.getByRole("dialog", { name: /」の詳細$/ });
  if (!(await dialog.isVisible())) await choose(row, "詳細");
  await expect(dialog).toBeVisible();
  return dialog;
};
/** 詳細の欄で選んである前提タスク。 */
export const chosenAfter = (row: Locator) =>
  row.getByRole("list", { name: "選んだ前提タスク" }).getByRole("listitem");
/** 詳細の欄で、前提タスクを外す。 */
export const removeAfter = (row: Locator, name: string) =>
  row.getByRole("button", { name: `前提タスク「${name}」を外す` }).click();
export const closeDetail = async (row: Locator) => {
  await row.getByRole("dialog").getByRole("button", { name: "閉じる" }).click();
  await expect(row.getByRole("dialog")).toHaveCount(0);
};

/** 前提が未完了でない最初の提案を、「…」のメニューから自動委任に登録する。 */
export const startWhenReady = async (scope: Locator) => {
  const row = startable(scope).first().locator("xpath=ancestor::li[1]");
  const id = await row.getAttribute("data-cos-action");
  await choose(
    scope.page().locator(`[data-cos-action="${id}"]`).first(),
    "条件がそろったら開始",
  );
};

export const call = async <T>(page: Page, path: string, json: object) => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).json as T;
};

/** 前提タスク「設計」がある環境で CoS を開き、2 件の作業を提案させる。 */
export const openProposals = async (
  page: Page,
  ask = "CoSの委任テスト 前提付き",
) => {
  const name = `推奨アクション${crypto.randomUUID().slice(0, 6)}`;
  const env = await call<{ id: string }>(page, "environments/create", {
    name,
    directories: [process.cwd()],
  });
  const design = await call<{ id: string }>(page, "tasks/create", {
    name: "設計",
    environmentId: env.id,
  });
  const cos = await call<{ id: string }>(page, "environments/openCos", {
    id: env.id,
  });
  await page.goto(`/c/${cos.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill(ask);
  await box.press("Enter");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }).first(),
  ).toBeVisible({ timeout: 15000 });
  return { design, main };
};

/** メインの回答からサイドチャットを開き、同じ 2 件の作業を提案させる。 */
export const openSideProposals = async (
  page: Page,
  main: Locator,
  ask = "CoSの委任テスト 前提付き",
) => {
  const answer = main.locator("[data-assistant-message]").last().locator("p");
  await answer.first().evaluate((paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await side
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill(ask);
  await side.getByRole("button", { name: "送信", exact: true }).click();
  return side;
};

/** 開いているサイドチャットを別ウィンドウへ切り離す。 */
export const popOutSide = async (page: Page) => {
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    (async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "コマンドパレット" });
      await palette.getByRole("combobox").fill("ポップアウト");
      await palette
        .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
        .click();
    })(),
  ]);
  return {
    popup,
    pane: popup.getByRole("complementary", { name: "サイドチャット" }),
  };
};

/** 見出しの「…」から「完了・取り下げ履歴」を開く。ダイアログは pane の外に出る。 */
export const openHistory = async (pane: Locator) => {
  await pane.getByRole("button", { name: "推奨アクション全体の操作" }).click();
  await pane.getByRole("menuitem", { name: "完了・取り下げ履歴" }).click();
  const dialog = pane
    .page()
    .getByRole("dialog", { name: "完了・取り下げ履歴" });
  await expect(dialog).toBeVisible();
  return dialog;
};
