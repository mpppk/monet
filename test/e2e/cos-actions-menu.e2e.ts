import {
  call,
  chosenAfter,
  openDetail,
  openProposals,
  openSideProposals,
  popOutSide,
  rowOf,
  started,
  startsAfter,
} from "./cos-start-menu.ts";
import { expect, type Locator, test } from "./fixtures.ts";

const partsOf = (pane: Locator) => {
  const panel = pane.getByRole("region", { name: "CoSの推奨アクション" });
  return {
    panel,
    trigger: panel.getByRole("button", { name: "推奨アクション全体の操作" }),
    menu: panel.getByRole("menu", { name: "推奨アクション全体の操作" }),
    stop: panel.getByRole("menuitem", { name: "自動委任を全停止" }),
    waiting: panel.getByRole("button", { name: /」は開始待ち$/ }),
  };
};

/** 2 件とも、未完了の「設計」を前提にして自動委任に登録する。 */
const registerAll = async (pane: Locator, designId: string) => {
  const { panel, trigger, waiting } = partsOf(pane);
  for (const title of ["認証調査", "CI調査"]) {
    const card = rowOf(panel, title);
    const detail = await openDetail(card);
    // 認証調査には、CoS が前提を付けている
    if (title === "CI調査")
      await detail
        .getByRole("combobox", { name: "前提タスク" })
        .selectOption(designId);
    await expect(chosenAfter(card)).toHaveText(/設計/);
    await startsAfter(card).click();
    await expect(card.getByText(/^自動委任 · 設計/)).toBeVisible();
    await trigger.page().keyboard.press("Escape");
  }
  await expect(waiting).toHaveCount(2);
};

/** メニューをキーボードで開き、待機中の提案をすべて止める。 */
const stopAll = async (pane: Locator) => {
  const { panel, trigger, menu, stop, waiting } = partsOf(pane);
  const history = menu.getByRole("menuitem", { name: "完了・取り下げ履歴" });
  const view = trigger.page();
  // 行の「…」とは別に、全体に 1 つだけ置く
  await expect(trigger).toHaveCount(1);
  await expect(panel.getByText("自動委任を全停止")).toHaveCount(0);
  await trigger.focus();
  await view.keyboard.press("Enter");
  await expect(history).toBeFocused();
  await view.keyboard.press("ArrowDown");
  await expect(stop).toBeFocused();
  await expect(stop).not.toHaveAttribute("aria-disabled", "true");
  await expect(menu).toBeInViewport({ ratio: 1 });
  // 閉じただけでは止まらない
  await view.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(waiting).toHaveCount(2);
  await view.keyboard.press("ArrowDown");
  await expect(history).toBeFocused();
  await view.keyboard.press("ArrowDown");
  await expect(stop).toBeFocused();
  await view.keyboard.press("Enter");
  await expect(waiting).toHaveCount(0);
  await expect(startsAfter(panel).first()).toBeVisible();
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
    "自動で開始・再開する予定の依頼はありません",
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
  await expect(started(main)).toHaveCount(0);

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
  const side = await openSideProposals(page, main);
  await expect(partsOf(side).trigger).toBeVisible({ timeout: 15000 });
  await registerAll(side, design.id);
  await stopAll(side);

  const { pane: detached } = await popOutSide(page);
  await registerAll(detached, design.id);
  await stopAll(detached);
});
