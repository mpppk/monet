import { expect, type Locator, type Page, test } from "./fixtures.ts";

const call = async <T>(page: Page, path: string, json: object) => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).json as T;
};

/** 前提タスク「設計」がある環境で CoS を開き、2 件の作業を提案させる。 */
const openProposals = async (page: Page) => {
  const name = `全停止${crypto.randomUUID().slice(0, 6)}`;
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

const partsOf = (pane: Locator) => {
  const panel = pane.getByRole("region", { name: "CoSの推奨アクション" });
  return {
    panel,
    trigger: panel.getByRole("button", { name: "推奨アクション全体の操作" }),
    menu: panel.getByRole("menu", { name: "推奨アクション全体の操作" }),
    stop: panel.getByRole("menuitem", { name: "自動委任を全停止" }),
    waiting: panel.getByText(/^自動委任 · /),
  };
};

/** 2 件とも、未完了の「設計」を前提にして自動委任に登録する。 */
const registerAll = async (pane: Locator, designId: string) => {
  const { panel, waiting } = partsOf(pane);
  for (const title of ["認証調査", "CI調査"]) {
    const card = panel
      .locator("[data-cos-action]")
      .filter({ hasText: title })
      .first();
    await card
      .getByRole("combobox", { name: "前提タスク" })
      .selectOption(designId);
    await card.getByRole("button", { name: "この提案を自動委任" }).click();
    await expect(card.getByText(/^自動委任 · 設計/)).toBeVisible();
  }
  await expect(waiting).toHaveCount(2);
};

/** メニューをキーボードで開き、待機中の提案をすべて止める。 */
const stopAll = async (pane: Locator) => {
  const { panel, trigger, menu, stop, waiting } = partsOf(pane);
  const view = trigger.page();
  // 個々のカードには増やさず、全体に 1 つだけ置く
  await expect(trigger).toHaveCount(1);
  await expect(panel.locator('[aria-haspopup="menu"]')).toHaveCount(1);
  await expect(panel.getByText("自動委任を全停止")).toHaveCount(0);
  await trigger.focus();
  await view.keyboard.press("Enter");
  await expect(stop).toBeFocused();
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
  await expect(menu).toBeInViewport({ ratio: 1 });
  // 閉じただけでは止まらない
  await view.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(waiting).toHaveCount(2);
  await view.keyboard.press("ArrowDown");
  await expect(stop).toBeFocused();
  await view.keyboard.press("Enter");
  await expect(waiting).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "この提案を自動委任" }).first(),
  ).toBeVisible();
  await expect(trigger).toBeFocused();
};

test("自動委任の全停止は常時出さず、推奨アクション全体のメニューから実行する", async ({
  page,
}) => {
  const { design, main } = await openProposals(page);
  const { trigger, menu, stop, waiting } = partsOf(main);
  // 待機中の提案が無ければ押せず、理由を読める
  const changes: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/orpc/cos/configure"))
      changes.push(request.postData() ?? "");
  });
  await trigger.click();
  await expect(stop).toHaveAttribute("aria-disabled", "true");
  await expect(stop).toHaveAttribute(
    "title",
    "自動で開始する予定の提案はありません",
  );
  await stop.click({ force: true });
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  expect(changes).toEqual([]);

  await registerAll(main, design.id);
  await stopAll(main);
  expect(changes.filter((body) => body.includes('"stop"'))).toHaveLength(1);
  // 止めたあとに前提が完了しても始まらない
  await call(page, "tasks/updateProgress", { id: design.id, status: "done" });
  for (let i = 0; i < 2; i++)
    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
  await expect(waiting).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "開始済みアクション" }),
  ).toHaveCount(0);

  // 狭い幅でも右上に残り、メニューは欄からはみ出さない
  await page.setViewportSize({ width: 640, height: 720 });
  await trigger.click();
  await expect(menu).toBeInViewport({ ratio: 1 });
});

test("サイドチャットと別ウィンドウのCoSでも、同じメニューから自動委任を全停止する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { design, main } = await openProposals(page);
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
  await expect(partsOf(side).trigger).toBeVisible({ timeout: 15000 });
  await registerAll(side, design.id);
  await stopAll(side);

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
  const detached = popup.getByRole("complementary", { name: "サイドチャット" });
  await registerAll(detached, design.id);
  await stopAll(detached);
});
