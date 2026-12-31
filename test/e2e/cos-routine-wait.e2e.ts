import {
  call,
  counts,
  openDetail,
  openProposals,
  openSideProposals,
  popOutSide,
  rowMenu,
  rowOf,
  started,
  starts,
} from "./cos-start-menu.ts";
import { expect, type Page, test } from "./fixtures.ts";

const ASK = "CoSの委任テスト 前提付き 条件待ち";
const WAITING = "開始待ち（条件を定期的に確認中）";

type RoutineDto = { id: string; targetChatId: string | null };

/** 担当に、しばらく続く回答を始めさせる。 */
const askSlowly = (page: Page, chatId: string) =>
  call(page, "queue/add", {
    chatId,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "じっくり数えて" }],
    },
  });

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  test(`${place}のCoSで、担当がルーティンで条件を確認している間は「開始待ち」を出し、作業の開始と確認の停止で外す`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1500, height: 900 });
    const { main } = await openProposals(page, ASK);
    let [view, pane] = [page, main];
    if (place !== "メイン") pane = await openSideProposals(page, main, ASK);
    if (place === "別ウィンドウ") {
      const out = await popOutSide(page);
      [view, pane] = [out.popup, out.pane];
    }
    await starts(pane).click({ timeout: 15_000 });
    await expect(started(pane)).toHaveCount(1);
    const row = rowOf(pane, "CI調査");
    const mark = (name: string) => row.getByRole("img", { name, exact: true });
    await expect(mark(WAITING)).toBeVisible({ timeout: 15_000 });
    await expect(counts(pane)).toHaveText("開始待ち 1件");
    const chatId =
      (await started(pane).getAttribute("href"))?.split("/c/")[1] ?? "";
    const routine = (await call<RoutineDto[]>(page, "routines/list", {})).find(
      (item) => item.targetChatId === chatId,
    );
    const id = routine?.id;

    // 条件の確認が終わっても、開始待ちのまま
    const asked = async () =>
      JSON.stringify(await call(page, "chats/get", { id: chatId })).split(
        "そろったか確かめる",
      ).length;
    for (let i = 0; i < 2; i++) {
      const before = await asked();
      await call(page, "routines/runNow", { id });
      await expect.poll(asked).toBeGreaterThan(before);
      await expect
        .poll(
          async () =>
            (
              await call<{ chat: { status: string } }>(page, "chats/get", {
                id: chatId,
              })
            ).chat.status,
        )
        .toBe("idle");
      // 確認の終わったあとの一覧を受け取る。別ウィンドウの分も、元の画面が取得する
      await page.waitForResponse(
        async (response) =>
          response.url().endsWith("/orpc/cos/list") &&
          (await response.text()).includes(chatId),
      );
      await expect(mark(WAITING)).toBeVisible({ timeout: 10_000 });
    }

    // 表示だけで、開始・再試行・取り消しの操作は増やさない
    await expect(row.getByRole("button", { name: /開始|再試行/ })).toHaveCount(
      0,
    );
    await rowMenu(row).click();
    await expect(row.getByRole("menuitem", { name: "詳細" })).toBeVisible();
    await expect(
      row.getByRole("menuitem", { name: /取り消|開始|再開|再試行/ }),
    ).toHaveCount(0);
    await view.keyboard.press("Escape");
    const detail = await openDetail(row);
    await expect(detail).toContainText(`担当の状態: ${WAITING}`);
    await expect(detail).toContainText("タスクの状態: 進行中");
    await expect(detail).toContainText(
      "ルーティン「開始条件の確認」で実行条件を確認しています。次の確認:",
    );
    await view.screenshot({ path: testInfo.outputPath("waiting.png") });
    await view.keyboard.press("Escape");

    // 作業が動いている間は実行中を示し、確認以外の回答が終われば回答終了にする
    await askSlowly(page, chatId);
    await expect(mark("生成中")).toBeVisible({ timeout: 10_000 });
    await expect(mark("回答終了")).toBeVisible({ timeout: 30_000 });
    await expect(counts(pane)).toHaveText("回答終了 1件");

    // 次の確認で戻り、確認を止めると外れる
    await call(page, "routines/runNow", { id });
    await expect(mark(WAITING)).toBeVisible({ timeout: 15_000 });
    await call(page, "routines/setEnabled", { id, enabled: false });
    await expect(mark("回答終了")).toBeVisible({ timeout: 10_000 });
    await expect(mark(WAITING)).toHaveCount(0);
  });
