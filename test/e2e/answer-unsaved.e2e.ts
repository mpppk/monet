import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};
const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const mainComposer = (page: Page) =>
  main(page).getByRole("textbox", { name: "メッセージ", exact: true });
const sideComposer = (page: Page) =>
  side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" });

const LIVE =
  "回答を保存できませんでした。画面を読み直したり予約を再開したりすると回答は消えるので";
const SAVED = "この質問への回答は、保存できなかったため残っていません";

/** 保存できない回答の間に予約し、理由の表示・予約の停止・再開を確かめる。 */
const expectUnsaved = async (region: Locator, composer: Locator) => {
  await composer.fill("保存できない回答をゆっくり");
  // 入力が反映される前の Enter は無視されるので、送れるようになるまで待つ
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await composer.press("Enter");
  await expect(region.getByRole("button", { name: "停止" })).toBeVisible();
  await composer.fill("予約した質問");
  await composer.press("Enter");
  const queue = region.getByRole("region", { name: "予約したメッセージ" });
  await expect(queue).toContainText("予約した質問");

  await expect(region.getByRole("alert").filter({ hasText: LIVE })).toBeVisible(
    { timeout: 20_000 },
  );
  await expect(queue).toContainText("一時停止中");
  await expect(queue).toContainText("回答の保存の失敗");
  await expect(
    region.locator("[data-answer-text]").filter({ hasText: "予約した質問" }),
  ).toHaveCount(0);
};
const resume = async (region: Locator) => {
  await region
    .getByRole("region", { name: "予約したメッセージ" })
    .getByRole("button", { name: "再開" })
    .click();
  // 予約した質問に答え終わる
  await expect(
    region.locator("[data-answer-text]").filter({ hasText: "予約した質問" }),
  ).toHaveCount(1);
  // 次の質問に進んでも、どの回答が欠けているかは残る
  await expect(region.getByText(SAVED)).toHaveCount(1);
};

test("メインのチャットで、保存できなかったことを読み直したあとも示し、予約を止める", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${id}#token=e2e-token`);
  await expectUnsaved(main(page), mainComposer(page));
  await page.screenshot({ path: testInfo.outputPath("main-live.png") });
  await page.reload();
  await expect(
    main(page).getByRole("alert").filter({ hasText: SAVED }),
  ).toContainText("SQLITE_BUSY");
  await expect(main(page).getByText(LIVE)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("main-reloaded.png") });
  await resume(main(page));
});

test("サイドチャットと別ウィンドウでも同じように示す", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1600, height: 950 });
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${id}#token=e2e-token`);
  await mainComposer(page).fill("別窓の親");
  await mainComposer(page).press("Enter");
  const answer = main(page).getByText("了解: 別窓の親", { exact: true });
  await expect(answer).toBeVisible();
  await expect(
    main(page).getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const toolbar = main(page).getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  await expectUnsaved(side(page), sideComposer(page));
  await page.screenshot({ path: testInfo.outputPath("side.png") });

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
  // 切り離しても、まだ画面にだけ残っている回答と理由を引き継ぐ
  await expect(
    side(popup).getByRole("alert").filter({ hasText: LIVE }),
  ).toBeVisible();
  await popup.screenshot({ path: testInfo.outputPath("popup.png") });
  await resume(side(popup));
  await returnPopupToOpener(popup);
});

for (const place of [
  "メインのチャット",
  "サイドチャット",
  "ノートについての会話",
] as const)
  test(`${place}で、生成中に取った予約の状態が遅れて届いても、保存できなかった回答を画面に残す（#1339）`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1600, height: 950 });
    if (place === "ノートについての会話") {
      const task = await rpc(page, "tasks/create", { name: place });
      const note = await rpc(page, "wiki/create", {
        taskId: task.id,
        title: `遅い応答の${place}`,
        aliases: [],
        body: "資料の本文",
      });
      await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
      await page
        .getByRole("button", { name: "このノートについて質問" })
        .click();
      await page
        .getByRole("menuitem", { name: "新しいチャットで質問" })
        .click();
    } else {
      const { id } = await rpc(page, "chats/create", { taskId: null });
      await page.goto(`/c/${id}#token=e2e-token`);
    }
    let region = main(page);
    let composer = mainComposer(page);
    if (place === "サイドチャット") {
      await composer.fill("遅い応答の親");
      await composer.press("Enter");
      await expect(
        region.getByText("了解: 遅い応答の親", { exact: true }),
      ).toBeVisible();
      await composer.fill("サイドへの質問");
      await region.getByRole("button", { name: "送信のメニュー" }).click();
      await region
        .getByRole("menuitem", { name: /現在地を維持して送信/ })
        .click();
      region = side(page);
      composer = sideComposer(page);
      await expect(
        region.getByText("了解: サイドへの質問", { exact: true }),
      ).toBeVisible();
    } else if (place === "ノートについての会話") {
      region = side(page);
      composer = sideComposer(page);
    }

    // 生成中の応答を 1 つだけ、回答が終わって警告が出るまで届けない
    const release = Promise.withResolvers<void>();
    const delivered = Promise.withResolvers<void>();
    let holding = false;
    await page.route("**/orpc/queue/list", async (route) => {
      const response = await route.fetch();
      const { json } = await response.json();
      if (holding || !json.active || json.items.length === 0)
        return route.fulfill({ response });
      holding = true;
      await release.promise;
      await route.fulfill({ response });
      delivered.resolve();
    });
    try {
      await expectUnsaved(region, composer);
      expect(holding).toBe(true);
      release.resolve();
      await delivered.promise;
      // 届いた応答と、そのあとの取り直しを画面が処理し終えるまで待つ
      for (let i = 0; i < 2; i++)
        await page.waitForResponse("**/orpc/queue/list");
      await expect(
        region.getByRole("alert").filter({ hasText: LIVE }),
      ).toBeVisible();
      // コピーするよう案内している回答の本文も残る
      await expect(
        region.locator("[data-answer-text]").filter({ hasText: "40" }),
      ).toBeVisible();
      await expect(region.getByText(SAVED)).toHaveCount(0);
    } finally {
      release.resolve();
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
    await resume(region);
  });

for (const from of ["ノート単体の画面", "チャット内のノートペイン"] as const)
  test(`${from}から質問した会話でも同じように示す`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1600, height: 950 });
    const title = `保存失敗の${from}`;
    const task = await rpc(page, "tasks/create", { name: title });
    const note = await rpc(page, "wiki/create", {
      taskId: task.id,
      title,
      aliases: [],
      body: "資料の本文",
    });
    let scope: Page | Locator = page;
    if (from === "ノート単体の画面") {
      await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
    } else {
      const { id } = await rpc(page, "chats/create", { taskId: task.id });
      await page.goto(`/c/${id}#token=e2e-token`);
      await mainComposer(page).fill(`${title}を参照する`);
      await mainComposer(page).press("Enter");
      await main(page)
        .locator("button[data-wiki-term]", { hasText: title })
        .click();
      scope = page.getByRole("complementary", { name: "ノート" });
    }
    await scope.getByRole("button", { name: "このノートについて質問" }).click();
    await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
    await expectUnsaved(side(page), sideComposer(page));
    await page.screenshot({ path: testInfo.outputPath("note.png") });
    await resume(side(page));
  });

test("CoS の回答を保存できなければ、登録した開始を理由付きで確認待ちに戻す", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.goto("/#token=e2e-token");
  const name = `保存失敗${crypto.randomUUID().slice(0, 6)}`;
  await rpc(page, "environments/create", {
    name,
    directories: ["/tmp"],
    cosSettings: {
      limit: 1,
      worktree: false,
      start: "requested",
      events: false,
    },
  });
  await page.reload();
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト。確認なしで始めてください。保存できない回答");
  await box.press("Enter");
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  await expect(panel).toContainText(
    "登録した回答を保存できなかったため、CoS が登録した開始を確認待ちに戻しました。",
    { timeout: 20_000 },
  );
  await expect(page.locator("[data-thread-note]")).toContainText(
    "登録した回答を保存できなかったため",
  );
  await expect(panel.locator("[data-cos-action] > a")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("cos.png") });
});
