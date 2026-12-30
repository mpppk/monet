import {
  call,
  choose,
  chosenAfter,
  closeDetail,
  counts,
  openDetail,
  openProposals,
  openSideProposals,
  popOutSide,
  removeAfter,
  rowMenu,
  rowOf,
  startable,
  started,
  starts,
  startsAfter,
} from "./cos-start-menu.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const partsOf = (pane: Locator, title: string) => {
  const card = rowOf(
    pane.getByRole("region", { name: "CoSの推奨アクション" }),
    title,
  );
  return {
    card,
    start: starts(card),
    afterDone: startsAfter(card),
    more: rowMenu(card),
    whenReady: card.getByRole("menuitem", { name: "条件がそろったら開始" }),
    now: card.getByRole("menuitem", { name: "完了を待たずに今すぐ開始" }),
    waiting: card.getByRole("button", { name: /」は開始待ち$/ }),
    after: card.getByRole("combobox", { name: "前提タスク" }),
  };
};

/** 開始（act）と登録（configure）の送信を数える。 */
const watchRequests = (page: Page) => {
  const sent = { act: 0, configure: 0 };
  page.on("request", (request) => {
    if (request.url().endsWith("/orpc/cos/act")) sent.act++;
    if (request.url().endsWith("/orpc/cos/configure")) sent.configure++;
  });
  return sent;
};

const polls = async (page: Page) => {
  for (let i = 0; i < 2; i++)
    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
};

const startedIn = (pane: Locator) => counts(pane);

test("通常は「開始」ですぐに始め、⌄ のメニューから条件がそろったら始まるように登録する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { main } = await openProposals(page);
  const sent = watchRequests(page);
  const ci = partsOf(main, "CI調査");
  await expect(main.getByText("この提案を自動委任")).toHaveCount(0);
  await expect(ci.start).toBeEnabled();

  // キーボードでメニューを開ける。閉じただけでは登録も開始もしない
  await ci.start.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(ci.more).toBeFocused();
  await expect(ci.more).toHaveAccessibleName("「CI調査」のメニュー");
  await page.keyboard.press("ArrowDown");
  await expect(ci.whenReady).toBeFocused();
  await expect(ci.whenReady).toBeInViewport({ ratio: 1 });
  await expect(ci.now).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(ci.more).toBeFocused();
  expect(sent).toEqual({ act: 0, configure: 0 });

  // 条件がそろっていれば、登録したあと自動で始まる。画面からは開始を送らない
  await page.keyboard.press("Enter");
  await expect(ci.whenReady).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(startedIn(main)).toContainText("1件", { timeout: 15000 });
  expect(sent).toEqual({ act: 0, configure: 1 });

  // 前提を「なし」にすると「開始」に戻る。続けて押しても 1 回だけ、登録せずに始める
  const auth = partsOf(main, "認証調査");
  await expect(auth.afterDone).toBeVisible();
  await openDetail(auth.card);
  await removeAfter(auth.card, "設計");
  await closeDetail(auth.card);
  await expect(auth.afterDone).toHaveCount(0);
  await auth.start.dblclick();
  await expect(startable(main)).toHaveCount(0, { timeout: 15000 });
  await expect(started(main)).toHaveCount(2);
  expect(sent).toEqual({ act: 1, configure: 1 });
});

/** 前提が未完了の提案を登録・取消し、もう一度登録して、前提の完了後に始まるまで。 */
const expectAfterDone = async (page: Page, pane: Locator, designId: string) => {
  const view = pane.page();
  // 別ウィンドウの操作も、通信は元のページから送る
  const sent = watchRequests(page);
  const auth = partsOf(pane, "認証調査");
  await expect(auth.afterDone).toBeEnabled({ timeout: 15000 });
  await expect(auth.start).toHaveCount(0);
  await expect(auth.afterDone).toHaveAccessibleDescription(
    /前提が未完了 · 設計 の完了待ち$/,
  );
  // 表示しているだけでは登録しない
  await polls(page);
  await expect(auth.waiting).toHaveCount(0);
  expect(sent).toEqual({ act: 0, configure: 0 });

  // 続けて押しても 1 回だけ登録する
  await auth.afterDone.dblclick();
  await expect(auth.waiting).toBeVisible();
  await expect(auth.start).toHaveCount(0);
  await expect(auth.waiting).toBeDisabled();
  await expect(auth.card).toContainText("自動委任 · 設計 の完了待ち");
  expect(sent).toEqual({ act: 0, configure: 1 });

  // 「…」のメニューから、キーボードで取り消す
  await auth.more.focus();
  await view.keyboard.press("Enter");
  await expect(
    auth.card.getByRole("menuitem", { name: "自動委任を解除" }),
  ).toBeFocused();
  await expect(auth.whenReady).toHaveCount(0);
  await view.keyboard.press("Enter");
  await expect(auth.waiting).toHaveCount(0);
  await openDetail(auth.card);
  await expect(chosenAfter(auth.card)).toHaveText(/設計/);
  await closeDetail(auth.card);

  // キーボードだけでも登録できる
  await auth.afterDone.focus();
  await view.keyboard.press("Enter");
  await expect(auth.waiting).toBeVisible();
  expect(sent).toEqual({ act: 0, configure: 3 });
  await expect(started(pane)).toHaveCount(0);

  await call(page, "tasks/updateProgress", { id: designId, status: "done" });
  await expect(startedIn(pane)).toContainText("1件", { timeout: 15000 });
  // ほかの提案は始まらない
  await expect(partsOf(pane, "CI調査").start).toBeEnabled();
  expect(sent).toEqual({ act: 0, configure: 3 });
};

test("前提が未完了なら「完了後に開始」で登録だけを行い、取り消せて、前提の完了後に始まる", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { design, main } = await openProposals(page);
  await expectAfterDone(page, main, design.id);
});

test("登録を取り消したら、前提が完了しても始まらず「開始」に戻る", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { design, main } = await openProposals(page);
  const auth = partsOf(main, "認証調査");
  await auth.afterDone.click();
  await choose(auth.card, "自動委任を解除");
  await expect(auth.afterDone).toBeEnabled();
  await call(page, "tasks/updateProgress", { id: design.id, status: "done" });
  await expect(auth.start).toBeEnabled({ timeout: 8000 });
  await expect(auth.afterDone).toHaveCount(0);
  await polls(page);
  await expect(started(main)).toHaveCount(0);
});

test("前提が未完了でも、⌄ のメニューからは待たずに始められる", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { design, main } = await openProposals(page);
  const sent = watchRequests(page);
  const auth = partsOf(main, "認証調査");
  // 狭い幅でもメニューは欄からはみ出さない
  await page.setViewportSize({ width: 640, height: 720 });
  await auth.more.focus();
  await page.keyboard.press("Enter");
  await expect(auth.whenReady).toBeFocused();
  await expect(auth.now).toBeInViewport({ ratio: 1 });

  // 開いている間に前提が完了しても、選んでいる項目の意味は変わらない
  await call(page, "tasks/updateProgress", { id: design.id, status: "done" });
  await expect(auth.now).toHaveCount(0, { timeout: 8000 });
  await expect(auth.whenReady).toBeFocused();
  await call(page, "tasks/updateProgress", {
    id: design.id,
    status: "in_progress",
  });
  await expect(auth.now).toBeVisible({ timeout: 8000 });
  await expect(auth.whenReady).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(auth.now).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(startedIn(main)).toContainText("1件", { timeout: 15000 });
  expect(sent).toEqual({ act: 1, configure: 0 });
});

test("サイドチャットのCoSでも、前提の完了後に始まるように登録する", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { design, main } = await openProposals(page);
  const side = await openSideProposals(page, main);
  await expectAfterDone(page, side, design.id);
});

test("別ウィンドウのCoSでも、前提の完了後に始まるように登録する", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { design, main } = await openProposals(page);
  const side = await openSideProposals(page, main);
  await expect(partsOf(side, "認証調査").afterDone).toBeVisible({
    timeout: 15000,
  });
  const { popup, pane } = await popOutSide(page);
  const ci = partsOf(pane, "CI調査");
  await ci.more.focus();
  await popup.keyboard.press("Enter");
  await expect(ci.whenReady).toBeFocused();
  await popup.keyboard.press("Escape");
  await expect(ci.more).toBeFocused();
  await expectAfterDone(page, pane, design.id);
});
