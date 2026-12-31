import {
  call,
  choose,
  counts,
  openProposals,
  openSideProposals,
  popOutSide,
  rowMenu,
  rowOf,
  started,
  starts,
  startsAfter,
} from "./cos-start-menu.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const LONG =
  "認証調査のとても長い名前を一行に収めて、狭い幅でも印とバッジとメニューを残したまま省略できるかを確かめるための作業";

const listOf = (pane: Locator) =>
  pane.getByRole("region", { name: "CoSの推奨アクション" });
const rowsOf = (pane: Locator) => listOf(pane).locator("[data-cos-action]");

type Row = {
  id: string;
  chatId: string | null;
  proposal: { title: string };
  changes: { label: string; before: string; after: string }[];
  report: Record<string, unknown> | null;
};
type Waiting = {
  id: string;
  reason: string | null;
  prerequisites: never[];
  creating: boolean;
  pausedChatId: string | null;
  after: string[];
  worktree: boolean;
};

/** 一覧の応答だけを書き換える（DB は変えない）。 */
const rewrite = async (
  page: Page,
  rows: (rows: Row[]) => void,
  waiting: (rows: Waiting[]) => Waiting[] = (rows) => rows,
) => {
  await page.unroute("**/orpc/cos/list");
  await page.unroute("**/orpc/cos/automatic");
  await page.route("**/orpc/cos/list", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    rows(body.json);
    await route.fulfill({ response, json: body });
  });
  await page.route("**/orpc/cos/automatic", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.json) body.json.waiting = waiting(body.json.waiting);
    await route.fulfill({ response, json: body });
  });
};

/** 定期の読み直し（3 秒ごと）を待たずに、一覧を読み直す。 */
const reread = (page: Page) =>
  page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });

/** 各行が 1 行に収まり、印と「…」が縦にそろい、枠からはみ出していないか。 */
const expectAligned = async (pane: Locator, count: number) => {
  const rows = rowsOf(pane);
  await expect(rows).toHaveCount(count);
  const boxes = await rows.evaluateAll((items) =>
    items.map((item) => {
      const rect = (node: Element | null | undefined) => {
        if (!node) throw new Error("ありません");
        const { left, right, top, height } = node.getBoundingClientRect();
        return { left, right, top, height };
      };
      return {
        row: rect(item),
        lead: rect(item.firstElementChild),
        menu: rect(item.querySelector('[aria-haspopup="menu"]')),
      };
    }),
  );
  const [first] = boxes;
  for (const { row, lead, menu } of boxes) {
    expect(row.height).toBeLessThan(40);
    expect(lead.left).toBeCloseTo(first?.lead.left ?? 0, 0);
    expect(menu.right).toBeCloseTo(first?.menu.right ?? 0, 0);
    expect(menu.right).toBeLessThanOrEqual(row.right);
    expect(Math.abs(lead.top - menu.top)).toBeLessThan(2);
  }
};

test("始める前と開始済みのアクションを一つの一覧に1件1行で並べ、長い名前や狭い幅でも印とメニューを残す", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { main } = await openProposals(page);
  await expect(starts(main)).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("proposals.png") });
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  await expect(started(main)).toHaveText("CI調査");
  await expect(startsAfter(main)).toHaveCount(1);
  await expectAligned(main, 2);
  await expect(
    page.getByRole("region", { name: "開始済みアクション" }),
  ).toHaveCount(0);

  // 開始済みの行に、始める前だけの操作を出さない
  const done = rowOf(main, "CI調査");
  await rowMenu(done).click();
  await expect(done.getByRole("menuitem")).toHaveText(["詳細"]);
  await page.keyboard.press("Escape");
  const waiting = rowOf(main, "認証調査");
  await rowMenu(waiting).click();
  await expect(waiting.getByRole("menuitem")).toHaveText([
    "条件がそろったら開始",
    "完了を待たずに今すぐ開始",
    "詳細",
    "履歴",
    "削除",
  ]);
  await expect(
    waiting.getByRole("menuitem", { name: "削除" }).locator("svg"),
  ).toHaveCount(0);
  await expect(waiting.getByRole("menuitem", { name: "履歴" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.screenshot({ path: testInfo.outputPath("menu.png") });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /を非表示$/ })).toHaveCount(0);

  // 長い名前だけを省略する。委任先の予約が止まっている行はバッジも残す
  const resumed = { value: false };
  await rewrite(
    page,
    (rows) => {
      for (const row of rows)
        if (row.proposal.title === "認証調査") row.proposal.title = LONG;
    },
    () => [],
  );
  let ids: Row[] = [];
  page.on("response", async (response) => {
    if (response.url().endsWith("/orpc/cos/list"))
      ids = (await response.json().catch(() => ({ json: ids }))).json;
  });
  await expect(rowOf(main, LONG)).toBeVisible({ timeout: 8000 });
  await expect.poll(() => ids.length).toBe(2);
  const id = ids.find((row) => !row.chatId)?.id ?? "";
  await rewrite(
    page,
    (rows) => {
      for (const row of rows) {
        if (!row.chatId) row.proposal.title = LONG;
        // 書き換えの有無は、バッジの条件に影響しない
        row.changes = row.chatId
          ? []
          : [{ label: "依頼内容", before: "変更前の文", after: "変更後の文" }];
      }
    },
    () =>
      resumed.value
        ? [wait(id, "作業場所が重なるため待機中", null)]
        : [wait(id, "委任先の予約が一時停止中", crypto.randomUUID())],
  );
  const long = rowOf(main, LONG);
  const badge = main.getByText("要再開", { exact: true });
  await expect(badge).toBeVisible({ timeout: 8000 });
  await expect(main.getByText(/CoS が書き換えました/)).toHaveCount(0);
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expectAligned(main, 2);
  // 上に記録が増えると縦に隠れるので、横に収まるかだけを確かめる
  await badge.scrollIntoViewIfNeeded();
  await expect(badge).toBeInViewport({ ratio: 1 });
  const clipped = await long
    .getByRole("button", { name: LONG, exact: true })
    .evaluate((node) => node.scrollWidth > node.clientWidth);
  expect(clipped).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
  // メニューは画面からはみ出さない
  await rowMenu(long).click();
  await expect(long.getByRole("menu")).toBeInViewport({ ratio: 1 });
  await expect(long.getByRole("menuitem")).toHaveText([
    "自動委任を解除",
    "予約を確認",
    "詳細",
    "履歴",
    "削除",
  ]);
  await long.getByRole("menuitem", { name: "履歴" }).click();
  const history = long.getByRole("dialog", { name: /の履歴$/ });
  await expect(history).toContainText("変更前の文");
  await expect(history).toContainText("変更後の文");
  await expect(history).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("history.png") });
  await page.keyboard.press("Escape");
  await expect(history).toHaveCount(0);
  await expect(rowMenu(long)).toBeFocused();

  // 自動で進む待機に変わったら、同じ位置の印が入れ替わり、バッジは消える
  const mark = long.getByRole("button", { name: /」は/ });
  const before = await mark.boundingBox();
  await expect(mark.locator("svg.lucide-circle-pause")).toBeVisible();
  resumed.value = true;
  await expect(badge).toHaveCount(0, { timeout: 8000 });
  await expect(mark.locator("svg.lucide-hourglass")).toBeVisible();
  expect(await mark.boundingBox()).toEqual(before);
  await page.unrouteAll({ behavior: "wait" });
});

const wait = (
  id: string,
  reason: string,
  pausedChatId: string | null,
): Waiting => ({
  id,
  reason,
  pausedChatId,
  prerequisites: [],
  creating: false,
  after: [],
  worktree: false,
});

/** 名前のホバー・フォーカス・押下で詳細を読め、見るだけでは何も始まらない。 */
const expectDetails = async (page: Page, pane: Locator) => {
  const view = pane.page();
  const sent: string[] = [];
  page.on("request", (request) => {
    if (/\/orpc\/cos\/(act|configure|resumeQueue)$/.test(request.url()))
      sent.push(request.url());
  });
  const auth = rowOf(listOf(pane), "認証調査");
  const name = auth.getByRole("button", { name: "認証調査", exact: true });
  const tooltip = view.getByRole("tooltip");
  await expect(name).toBeVisible({ timeout: 15_000 });
  await name.hover();
  for (const text of ["認証調査", "前提の完了待ち", "前提の理由", "新規タスク"])
    await expect(tooltip).toContainText(text);
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await view.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);

  await startsAfter(auth).focus();
  await view.keyboard.press("Tab");
  await expect(name).toBeFocused();
  await expect(tooltip).toContainText("前提の完了待ち");
  await view.keyboard.press("Enter");
  const detail = auth.getByRole("dialog", { name: "「認証調査」の詳細" });
  await expect(detail).toBeFocused();
  await expect(tooltip).toHaveCount(0);
  await expect(
    detail.getByRole("combobox", { name: "前提タスク" }),
  ).toBeVisible();
  await expect(
    detail.getByRole("checkbox", { name: "別の Git worktree で実装" }),
  ).toBeVisible();
  await expect(detail).toBeInViewport({ ratio: 1 });
  await view.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  await expect(name).toBeFocused();
  // 閉じた直後に、同じ内容を続けて出さない
  await expect(tooltip).toHaveCount(0);
  // 外側を押しても閉じる
  await name.click();
  await expect(detail).toBeVisible();
  await listOf(pane).click({ position: { x: 4, y: 4 } });
  await expect(detail).toHaveCount(0);
  expect(sent).toEqual([]);
};

test("名前のホバー・フォーカス・押下で詳細を確かめられ、見るだけでは始まらない", async ({
  page,
}, testInfo) => {
  const { main } = await openProposals(page);
  await expectDetails(page, main);
  await rowOf(main, "認証調査")
    .getByRole("button", { name: "認証調査", exact: true })
    .hover();
  await page.screenshot({ path: testInfo.outputPath("preview.png") });
  await page.mouse.move(0, 0);
  await choose(rowOf(main, "認証調査"), "詳細");
  await page.screenshot({ path: testInfo.outputPath("detail.png") });
});

test("固定表示の基準が会話の欄になるブラウザでも、詳細とメニューを行の近くに出す", async ({
  page,
}) => {
  const { main } = await openProposals(page);
  await page.addStyleTag({
    content: '[class*="container-type"] { contain: layout !important; }',
  });
  const auth = rowOf(main, "認証調査");
  const near = async (target: Locator) => {
    await expect(target).toBeInViewport({ ratio: 1 });
    const [row, box] = [await auth.boundingBox(), await target.boundingBox()];
    if (!row || !box) throw new Error("表示されていません");
    const below = Math.abs(box.y - (row.y + row.height));
    const above = Math.abs(box.y + box.height - row.y);
    expect(Math.min(below, above)).toBeLessThan(12);
  };
  await rowMenu(auth).click();
  await near(auth.getByRole("menu"));
  await auth.getByRole("menuitem", { name: "詳細" }).click();
  await near(auth.getByRole("dialog"));
});

test("サイドチャットと別ウィンドウのCoSでも、同じ一覧で詳細を開き、選んだ行だけを削除する", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 900 });
  const { main } = await openProposals(page);
  const side = await openSideProposals(page, main);
  await expectDetails(page, side);
  await expectAligned(side, 2);
  await page.screenshot({ path: testInfo.outputPath("side.png") });
  const { popup, pane } = await popOutSide(page);
  await expectDetails(page, pane);
  await expectAligned(pane, 2);
  await popup.screenshot({ path: testInfo.outputPath("popup.png") });
  await choose(rowOf(listOf(pane), "CI調査"), "削除");
  await expect(rowsOf(pane)).toHaveCount(1);
  await expect(
    pane.getByRole("button", { name: "認証調査", exact: true }),
  ).toBeVisible();
  // 別の会話の同じ名前の提案は消えない
  await expect(rowsOf(main)).toHaveCount(2);
});

test("開始済みの行は状態ごとに印の形が変わり、動きを減らす設定では止まり、担当の予約が止まれば「要再開」を出す", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const { main } = await openProposals(page);
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  const row = rowOf(main, "CI調査");
  const mark = row.getByRole("img");
  const report = { state: "生成中", queued: false, paused: false };
  await rewrite(page, (rows) => {
    for (const item of rows)
      if (item.report) Object.assign(item.report, report, { summary: "要約" });
  });
  const shapes = new Set<string>();
  for (const state of [
    "生成中",
    "承認待ち",
    "入力待ち",
    "予約中",
    "中断",
    "エラー",
    "回答終了",
  ]) {
    report.state = state;
    await reread(page);
    const icon = mark.and(page.getByRole("img", { name: state, exact: true }));
    await expect(icon.first()).toBeVisible({ timeout: 8000 });
    const svg = row.locator('[role="img"] svg').first();
    shapes.add(
      (await svg.getAttribute("class"))?.match(/lucide-\S+/)?.[0] ?? "",
    );
    await expect(svg).toHaveCSS("animation-name", "none");
    await expect(row).toContainText(`会話の状態: ${state}`);
    await expect(row).toContainText("タスクの状態: 進行中");
    await expect(mark.first()).toHaveAttribute(
      "title",
      `会話の状態: ${state}、タスクの状態: 進行中`,
    );
  }
  expect(shapes.size).toBe(7);
  // 回答が終わっただけの行に、完了と読めるチェックを出さない
  expect([...shapes].filter((name) => name.includes("check"))).toEqual([]);
  await expect(main.getByText("要再開", { exact: true })).toHaveCount(0);
  Object.assign(report, { state: "中断", queued: true, paused: true });
  await expect(main.getByText("要再開", { exact: true })).toBeVisible({
    timeout: 8000,
  });
  await expectAligned(main, 2);
  await choose(row, "詳細");
  const detail = row.getByRole("dialog");
  await expect(detail).toContainText("再開するまで送られません");
  await page.screenshot({ path: testInfo.outputPath("paused.png") });
  report.paused = false;
  await expect(main.getByText("要再開", { exact: true })).toHaveCount(0, {
    timeout: 8000,
  });
  // 開いたままの詳細も更新される
  await expect(detail).toContainText("会話の状態: 中断・予約あり");
  await page.keyboard.press("Escape");

  // 待機中の印も止まる
  await startsAfter(main).click();
  await expect(
    main.getByRole("button", { name: /」は開始待ち$/ }).locator("svg"),
  ).toHaveCSS("animation-name", "none");
  await page.unrouteAll({ behavior: "wait" });
});

/** 担当に、しばらく続く回答を始めさせる。 */
const askSlowly = (page: Page, chatId: string | undefined) =>
  call(page, "queue/add", {
    chatId,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "じっくり数えて" }],
    },
  });
const taskOf = async (page: Page, chatId: string | undefined) =>
  (await call<{ chat: { taskId: string } }>(page, "chats/get", { id: chatId }))
    .chat.taskId;

/** 同じ担当の実際の状態が変わるのに合わせて、行の印が変わるか。 */
const expectTransitions = async (
  page: Page,
  pane: Locator,
  shot: (name: string) => string,
) => {
  await starts(pane).click();
  await expect(started(pane)).toHaveCount(1);
  const row = rowOf(pane, "CI調査");
  const mark = (name: string) => row.getByRole("img", { name, exact: true });
  const capture = (name: string) =>
    listOf(pane).screenshot({ path: shot(`${name}.png`) });
  await expect(mark("回答終了")).toBeVisible({ timeout: 15_000 });
  await expect(row).toContainText("（タスクは完了していません）");
  await capture("answered");
  const chatId = (await started(pane).getAttribute("href"))?.split("/c/")[1];
  await askSlowly(page, chatId);
  await expect(mark("生成中").first()).toBeVisible({ timeout: 10_000 });
  await expect(row.locator("svg.animate-spin")).not.toHaveCSS(
    "animation-name",
    "none",
  );
  await capture("running");
  await call(page, "chat/stop", { chatId });
  await expect(mark("中断")).toBeVisible({ timeout: 10_000 });
  await expect(row.locator("svg.animate-spin")).toHaveCount(0);
  await expect(row).toContainText("タスクの状態: 進行中");
  await capture("interrupted");
  // 中断したままタスクを完了にすると、チェックを出してから一覧から外れる
  const taskId = await taskOf(page, chatId);
  await call(page, "tasks/updateProgress", { id: taskId, status: "done" });
  await expect(mark("タスク完了")).toBeVisible({ timeout: 10_000 });
  await expect(row).toContainText("会話の状態: 中断");
  await expect(row).toContainText("タスクの状態: 完了");
  await expect(listOf(pane).locator("[data-cos-finished]")).toHaveText(
    "「CI調査」のタスクが完了しました。",
  );
  await expectAligned(pane, 2);
  await capture("done");
  await expect(started(pane)).toHaveCount(0, { timeout: 10_000 });
  // 戻せば、中断のまま出る
  await call(page, "tasks/updateProgress", {
    id: taskId,
    status: "in_progress",
  });
  await expect(mark("中断")).toBeVisible({ timeout: 10_000 });
};

test("メインのCoSで、担当の実行・中断とタスクの完了に合わせて印が変わる", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { main } = await openProposals(page);
  await expectTransitions(page, main, (name) => testInfo.outputPath(name));
});

test("前提待ちの印でもタスクの状態が分かり、待ったままタスクが完了したらチェックを優先する", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { main } = await openProposals(page);
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  const row = rowOf(main, "CI調査");
  const mark = (name: string) => row.getByRole("img", { name, exact: true });
  await expect(mark("回答終了")).toBeVisible({ timeout: 15_000 });
  const id = await row.getAttribute("data-cos-action");
  await page.route("**/orpc/cos/automatic", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.json)
      body.json.resumes = [
        {
          id,
          waitId: "wait",
          after: ["other"],
          prerequisites: [],
          reason: null,
          failed: false,
          note: null,
        },
      ];
    await route.fulfill({ response, json: body });
  });
  await reread(page);
  const label = "前提の完了待ち（完了後に自動で再開）";
  await expect(mark(label)).toHaveAttribute(
    "title",
    `会話の状態: ${label}、タスクの状態: 進行中`,
    { timeout: 8000 },
  );
  const href = await started(main).getAttribute("href");
  await call(page, "tasks/updateProgress", {
    id: await taskOf(page, href?.split("/c/")[1]),
    status: "done",
  });
  await reread(page);
  await expect(mark("タスク完了")).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});

test("続けて完了しても行ごとに外れ、開き直すと完了した依頼は出ない", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { main } = await openProposals(page);
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  await choose(rowOf(main, "認証調査"), "完了を待たずに今すぐ開始");
  await expect(started(main)).toHaveCount(2);
  const finish = async (title: string) => {
    const row = rowOf(main, title);
    const href = await row.locator("> a").getAttribute("href");
    const id = await taskOf(page, href?.split("/c/")[1]);
    await call(page, "tasks/updateProgress", { id, status: "done" });
    await reread(page);
    const mark = row.getByRole("img", { name: "タスク完了", exact: true });
    await expect(mark).toBeVisible();
    return mark;
  };
  const first = await finish("CI調査");
  await page.waitForTimeout(2500);
  const second = await finish("認証調査");
  await expect(first).toHaveCount(0);
  await expect(second).toBeVisible();
  await expect(rowsOf(main)).toHaveCount(0, { timeout: 10_000 });
  const listed = page.waitForResponse("**/orpc/cos/list");
  await page.reload();
  await listed;
  await expect(
    main.getByRole("button", { name: "回答をコピー" }).first(),
  ).toBeVisible();
  await expect(rowsOf(main)).toHaveCount(0);
});

test("サイドチャットと別ウィンドウのCoSでも、担当の実行・中断とタスクの完了に合わせて印が変わる", async ({
  page,
}, testInfo) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1500, height: 900 });
  const { main } = await openProposals(page);
  const side = await openSideProposals(page, main);
  await expectTransitions(page, side, (name) =>
    testInfo.outputPath(`side-${name}`),
  );
  const { popup, pane } = await popOutSide(page);
  const row = rowOf(pane, "CI調査");
  const mark = (name: string) => row.getByRole("img", { name, exact: true });
  await expect(mark("中断")).toBeVisible({ timeout: 10_000 });
  const chatId = (await started(pane).getAttribute("href"))?.split("/c/")[1];
  await askSlowly(page, chatId);
  await expect(mark("生成中").first()).toBeVisible({ timeout: 10_000 });
  await call(page, "chat/stop", { chatId });
  await expect(mark("中断")).toBeVisible({ timeout: 10_000 });
  const taskId = await taskOf(page, chatId);
  await call(page, "tasks/updateProgress", { id: taskId, status: "done" });
  await expect(mark("タスク完了")).toBeVisible({ timeout: 10_000 });
  await popup.screenshot({ path: testInfo.outputPath("popup-done.png") });
  await expect(started(pane)).toHaveCount(0, { timeout: 10_000 });
});

test("担当の予約を止めると、開始済みの行に「要再開」を出し、担当の会話で再開すると消える", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const { main } = await openProposals(page);
  await starts(main).click();
  await expect(started(main)).toHaveCount(1);
  const row = rowOf(main, "CI調査");
  await expect(
    row.getByRole("img", { name: "回答終了", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const chatId = (await started(main).getAttribute("href"))?.split("/c/")[1];
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user",
    parts: [{ type: "text", text }],
  });
  await call(page, "queue/add", { chatId, message: message("じっくり数えて") });
  await expect
    .poll(
      async () =>
        (await call<{ active: boolean }>(page, "queue/list", { chatId }))
          .active,
    )
    .toBe(true);
  await call(page, "queue/add", { chatId, message: message("続きの予約") });
  await call(page, "chat/stop", { chatId });
  await expect(row.getByText("要再開", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await row
    .getByRole("button", { name: "CI調査をサイドチャットで開く" })
    .click();
  await page
    .getByRole("complementary", { name: "サイドチャット" })
    .getByRole("button", { name: /再開/ })
    .first()
    .click();
  await expect(row.getByText("要再開", { exact: true })).toHaveCount(0, {
    timeout: 15_000,
  });
});

/** 自動の開始と全停止の説明が本文に無く、「？」からマウスでもキーボードでも全部読めるか。 */
const expectHelp = async (view: Page, pane: Locator, path: string) => {
  const list = listOf(pane);
  const text =
    /選んだ提案のみ自動で開始します。\s*全停止すると、開始した会話の前提待ちも取り消します。実行中の作業は続きます。/;
  const help = list.getByRole("button", {
    name: "推奨アクションの説明",
    exact: true,
  });
  const tip = view.getByRole("tooltip");
  await expect(help).toHaveCount(1);
  await expect(
    list.getByText(/選んだ提案のみ自動で開始/).filter({ visible: true }),
  ).toHaveCount(0);
  const readable = async () => {
    await expect(tip).toHaveText(text);
    await expect(tip).toContainText("再生のアイコンを押すと、すぐに始めます。");
    await expect(help).toHaveAccessibleDescription(text);
    // スクロールしなくても最後まで見える
    expect(
      await tip.evaluate((node) => node.scrollHeight - node.clientHeight),
    ).toBeLessThanOrEqual(1);
    await expect(tip).toBeInViewport({ ratio: 1 });
  };
  await help.hover();
  await readable();
  await view.screenshot({ path });
  await view.mouse.move(0, 0);
  await expect(tip).toHaveCount(0);
  // 「？」の次の操作から Shift+Tab で戻って開き、Esc で閉じる
  await list.getByRole("button", { name: "推奨アクション全体の操作" }).focus();
  for (let i = 0; i < 3; i++) {
    await view.keyboard.press("Shift+Tab");
    if (
      await help.evaluate((node) => node === node.ownerDocument.activeElement)
    )
      break;
  }
  await expect(help).toBeFocused();
  await readable();
  await view.keyboard.press("Escape");
  await expect(tip).toHaveCount(0);
};

test("自動の開始と全停止の説明は本文に出さず、「？」からマウスとキーボードで読める", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { main } = await openProposals(page);
  await expectHelp(page, main, testInfo.outputPath("help.png"));
  await page.setViewportSize({ width: 1500, height: 900 });
  const side = await openSideProposals(page, main);
  await expect(rowsOf(side)).toHaveCount(2, { timeout: 15_000 });
  await expectHelp(page, side, testInfo.outputPath("help-side.png"));
  const { popup, pane } = await popOutSide(page);
  await expect(rowsOf(pane)).toHaveCount(2, { timeout: 15_000 });
  await expectHelp(popup, pane, testInfo.outputPath("help-popup.png"));
});

/** 開始済みの行の「…」に担当を開く項目が無く、隣の「>」からマウスとキーボードで開けるか。 */
const expectOpensWorker = async (view: Page, pane: Locator, path: string) => {
  const row = rowOf(pane, "CI調査");
  const open = row.getByRole("button", {
    name: "CI調査をサイドチャットで開く",
    exact: true,
  });
  await expect(open).toHaveCount(1);
  const href = await started(pane).getAttribute("href");
  const workerId = href?.split("/c/")[1] ?? "";
  // 「>」の次が「…」。キーボードで開いて詳細を選び、Esc で「…」に戻る
  await open.focus();
  await view.keyboard.press("Tab");
  await expect(rowMenu(row)).toBeFocused();
  await view.keyboard.press("Enter");
  await expect(row.getByRole("menuitem")).toHaveText(["詳細"]);
  await view.screenshot({ path });
  await expect(row.getByRole("menuitem", { name: "詳細" })).toBeFocused();
  await view.keyboard.press("Enter");
  const detail = row.getByRole("dialog", { name: "「CI調査」の詳細" });
  await expect(detail).toContainText("会話の状態");
  await view.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  /** 開いた会話に送った文が、この行の担当の会話に届くか。 */
  const expectOpened = async (page: Page, mainPath: string) => {
    const side = page
      .getByRole("complementary", { name: "サイドチャット" })
      .last();
    await expect(side.getByText(/完了条件/).first()).toBeVisible();
    await side.getByRole("button", { name: "メッセージを追加" }).last().click();
    const text = `確認${crypto.randomUUID().slice(0, 6)}`;
    await side
      .getByRole("textbox", { name: "サイドチャットのメッセージ" })
      .fill(text);
    await side.getByRole("button", { name: "送信", exact: true }).click();
    await expect
      .poll(async () =>
        JSON.stringify(await call(page, "chats/get", { id: workerId })),
      )
      .toContain(text);
    expect(new URL(page.url()).pathname).toBe(mainPath);
  };
  return { open, expectOpened };
};

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  for (const key of [false, true])
    test(`${place}の開始済みの行は「…」に「サイドチャットで開く」を重ねず、隣の「>」から${key ? "キーボード" : "マウス"}で担当の会話を開く`, async ({
      page,
    }, testInfo) => {
      test.setTimeout(90_000);
      await page.setViewportSize({ width: 1500, height: 900 });
      const { main } = await openProposals(page);
      let [view, pane] = [page, main];
      if (place !== "メイン") pane = await openSideProposals(page, main);
      if (place === "別ウィンドウ") {
        const out = await popOutSide(page);
        [view, pane] = [out.popup, out.pane];
      }
      await starts(pane).click({ timeout: 15_000 });
      await expect(started(pane)).toHaveCount(1);
      const path = new URL(page.url()).pathname;
      const { open, expectOpened } = await expectOpensWorker(
        view,
        pane,
        testInfo.outputPath("menu.png"),
      );
      if (key) {
        await open.focus();
        await view.keyboard.press("Enter");
      } else await open.click();
      // 別ウィンドウから開いた担当は、元の画面の右側に出る
      await expectOpened(page, path);
      await page.screenshot({ path: testInfo.outputPath("opened.png") });
    });

/** 見出しの開閉ボタン。 */
const foldOf = (pane: Locator) =>
  listOf(pane).getByRole("button", { name: "推奨アクション", exact: true });

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  test(`${place}の推奨アクションの一覧を見出しから開閉でき、折りたたみ中も開始と実行が進み、開くと最新になる`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1500, height: 900 });
    const { main, design } = await openProposals(page);
    let [view, pane] = [page, main];
    if (place !== "メイン") pane = await openSideProposals(page, main);
    if (place === "別ウィンドウ") {
      const out = await popOutSide(page);
      [view, pane] = [out.popup, out.pane];
    }
    const fold = foldOf(pane);
    const list = listOf(pane);
    await expect(rowsOf(pane)).toHaveCount(2, { timeout: 15_000 });
    // 初めは開いている
    await expect(fold).toHaveAttribute("aria-expanded", "true");
    await expect(rowsOf(pane).first()).toBeVisible();
    const tall = (await list.boundingBox())?.height ?? 0;

    // 読み取り以外の要求（開始・登録・取り消しなど）を数える
    const writes: string[] = [];
    view.on("request", (request) => {
      const path = new URL(request.url()).pathname;
      if (
        /\/orpc\/(cos|queue)\/(?!list|automatic|withdrawn|finished|preview)/.test(
          path,
        )
      )
        writes.push(path);
    });
    // マウスと、Enter・Space
    const toggles = [
      () => fold.click(),
      () => fold.press("Enter"),
      () => fold.press("Space"),
    ];
    for (const toggle of toggles) {
      await toggle();
      await expect(fold).toHaveAttribute("aria-expanded", "false");
      await expect(rowsOf(pane).first()).toBeHidden();
      expect((await list.boundingBox())?.height ?? 0).toBeLessThan(tall - 60);
      await toggle();
      await expect(fold).toHaveAttribute("aria-expanded", "true");
      await expect(rowsOf(pane).first()).toBeVisible();
    }
    // 行の説明を出したままキーボードで折りたたんでも、説明だけが残らない
    await starts(pane).hover();
    await expect(view.getByRole("tooltip")).toBeVisible();
    await fold.press("Enter");
    await expect(view.getByRole("tooltip")).toHaveCount(0);
    await fold.press("Enter");
    await view.mouse.move(0, 0);
    // 固定して開いた詳細は、折りたたむと閉じて、開いても戻らない
    await choose(rowOf(pane, "CI調査"), "詳細");
    await expect(list.getByRole("dialog")).toBeVisible();
    await fold.press("Enter");
    await expect(list.getByRole("dialog")).toHaveCount(0);
    await fold.press("Enter");
    await expect(rowsOf(pane).first()).toBeVisible();
    await expect(list.getByRole("dialog")).toHaveCount(0);
    expect(writes).toEqual([]);

    // 開いたまま片方を前提の完了後に始まるよう登録し、折りたたむ
    await startsAfter(pane).click();
    await expect(startsAfter(pane)).toHaveCount(0);
    await fold.click();
    await expect(view.getByRole("tooltip")).toHaveCount(0);
    // ヘルプとメニューは残り、押しても開閉しない
    const help = list.getByRole("button", { name: /推奨アクションの/ });
    await help.click();
    await expect(view.getByRole("tooltip")).toBeVisible();
    await view.keyboard.press("Escape");
    await view.mouse.move(0, 0);
    await expect(view.getByRole("tooltip")).toHaveCount(0);
    const menu = list.getByRole("button", {
      name: "推奨アクション全体の操作",
    });
    await menu.click();
    await expect(
      list.getByRole("menuitem", { name: "自動委任を全停止" }),
    ).toBeEnabled();
    await view.keyboard.press("Escape");
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await view.mouse.move(0, 0);
    await view.screenshot({ path: testInfo.outputPath("closed.png") });

    // 折りたたんだまま前提タスクを完了すると、登録した依頼が始まる
    await call(page, "tasks/updateProgress", { id: design.id, status: "done" });
    await expect(started(pane)).toHaveCount(1, { timeout: 30_000 });
    await expect(fold).toHaveAttribute("aria-expanded", "false");
    await expect(rowsOf(pane).first()).toBeHidden();
    await expect(counts(pane)).toContainText("件");
    await fold.click();
    await expect(started(pane)).toBeVisible();
    await expect(starts(pane)).toBeVisible();
    // 印の向きも開いた状態になる
    await expect(fold.locator("svg").first()).toHaveCSS("rotate", "90deg");
    await view.waitForTimeout(300);
    await view.screenshot({ path: testInfo.outputPath("opened.png") });
  });

test("折りたたんだ見出しの「まとめて開始」は開閉せずに始め、開始済みも含めて畳み、完了した行は開いたときに残らない", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { main, design } = await openProposals(page);
  await call(page, "tasks/updateProgress", { id: design.id, status: "done" });
  const fold = foldOf(main);
  const all = listOf(main).getByRole("button", { name: /まとめて開始（2件）/ });
  await expect(all).toBeEnabled({ timeout: 15_000 });
  await fold.click();
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  for (const width of [375, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.screenshot({ path: testInfo.outputPath(`narrow-${width}.png`) });
    expect(
      await listOf(main).evaluate(
        (node) => node.scrollWidth - node.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);
  }
  await all.click();
  await expect(started(main)).toHaveCount(2, { timeout: 15_000 });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(started(main).first()).toBeHidden();
  const href = await rowOf(main, "CI調査").locator("> a").getAttribute("href");
  const id = await taskOf(page, href?.split("/c/")[1]);
  await call(page, "tasks/updateProgress", { id, status: "done" });
  await expect(rowOf(main, "CI調査")).toHaveCount(0, { timeout: 20_000 });
  await fold.click();
  await expect(started(main)).toHaveCount(1);
  await expect(started(main)).toBeVisible();
});

test.describe("タッチ", () => {
  test.use({ hasTouch: true });
  test("名前を押すか「…」の「詳細」から、始めずに詳細を開ける", async ({
    page,
  }) => {
    const { main } = await openProposals(page);
    const auth = rowOf(main, "認証調査");
    await auth.getByRole("button", { name: "認証調査", exact: true }).tap();
    await expect(auth.getByRole("dialog")).toBeVisible();
    await auth
      .getByRole("dialog")
      .getByRole("button", { name: "閉じる" })
      .tap();
    await expect(auth.getByRole("dialog")).toHaveCount(0);
    await starts(main).tap();
    await expect(started(main)).toHaveCount(1);
    const done = rowOf(main, "CI調査");
    await rowMenu(done).tap();
    await done.getByRole("menuitem", { name: "詳細" }).tap();
    await expect(done.getByRole("dialog")).toContainText("状態");
    await expect(startsAfter(main)).toHaveCount(1);
  });
});

test("長い説明は、上下に入らなければ横に、横にも入らなければスクロールで、印を覆わずに全文を読める", async ({
  page,
}, testInfo) => {
  const { main } = await openProposals(page);
  const help = listOf(main).getByRole("button", { name: /推奨アクションの/ });
  const tooltip = page.getByRole("tooltip");
  /** 印を覆わずに画面内へ出ているか。スクロールしないと見えない高さを返す。 */
  const hiddenHeight = async (path: string) => {
    await help.click();
    await expect(tooltip).toBeInViewport({ ratio: 1 });
    const icon = await help.boundingBox();
    const panel = await tooltip.boundingBox();
    if (!icon || !panel) throw new Error("説明の位置を取れません");
    expect(
      panel.y + panel.height <= icon.y ||
        panel.y >= icon.y + icon.height ||
        panel.x + panel.width <= icon.x ||
        panel.x >= icon.x + icon.width,
    ).toBe(true);
    await page.screenshot({ path });
    return tooltip.evaluate((node) => node.scrollHeight - node.clientHeight);
  };
  await page.setViewportSize({ width: 1280, height: 640 });
  expect(await hiddenHeight(testInfo.outputPath("beside.png"))).toBe(0);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  // フォーカスが残っていても、乗せ直せば出て、離せば消える
  await expect(help).toBeFocused();
  await page.mouse.move(0, 0);
  await help.hover();
  await expect(tooltip).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  // 消したあとも、押せばもう一度出す
  await page.keyboard.press("Enter");
  await expect(tooltip).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await page.setViewportSize({ width: 375, height: 640 });
  expect(
    await hiddenHeight(testInfo.outputPath("narrow-help.png")),
  ).toBeGreaterThan(0);
  await tooltip.hover();
  await page.mouse.wheel(0, 1000);
  await expect
    .poll(() =>
      tooltip.evaluate(
        (node) => node.scrollHeight - node.clientHeight - node.scrollTop,
      ),
    )
    .toBeLessThan(2);
});
