import { expect, type Locator, type Page } from "@playwright/test";

/** 推奨アクションの「開始」の右隣の ⌄。 */
export const startMenus = (scope: Locator) =>
  scope.getByRole("button", { name: /の開始方法$/ });

/** 前提が未完了でない最初の提案を、⌄ のメニューから自動委任に登録する。 */
export const startWhenReady = async (scope: Locator) => {
  await startMenus(scope).first().click();
  await scope.getByRole("menuitem", { name: "条件がそろったら開始" }).click();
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
export const openProposals = async (page: Page) => {
  const name = `推奨アクション${crypto.randomUUID().slice(0, 6)}`;
  const env = await call<{ id: string }>(page, "environments/create", {
    name,
    directories: [process.cwd()],
  });
  const design = await call<{ id: string }>(page, "tasks/create", {
    name: "設計",
    environmentId: env.id,
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト 前提付き");
  await box.press("Enter");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }).first(),
  ).toBeVisible({ timeout: 15000 });
  return { design, main };
};

/** メインの回答からサイドチャットを開き、同じ 2 件の作業を提案させる。 */
export const openSideProposals = async (page: Page, main: Locator) => {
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
    .fill("CoSの委任テスト 前提付き");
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
