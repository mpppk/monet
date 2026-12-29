import { expect, type Locator, type Page, test } from "./fixtures.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};

const mainOf = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sideOf = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const badges = (region: Locator) =>
  region.getByRole("img", { name: "新しい回答", exact: true });
const disclosures = (region: Locator) =>
  region.getByRole("button", { name: /^回答を(開く|閉じる)/ });

const send = async (region: Locator, text: string) => {
  const input = region.getByRole("textbox", {
    name: /^(サイドチャットの)?メッセージ$/,
  });
  const opener = region.getByTestId("open-composer");
  await expect(input.or(opener).first()).toBeVisible();
  if (!(await input.isVisible())) await opener.click();
  await input.fill(text);
  await input.press("Enter");
};
const sendAndWait = async (region: Locator, text: string) => {
  await send(region, text);
  await expect(region.getByText(`了解: ${text}`, { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    region.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
};

/** 引用を添えた最初の質問を送る（回答には引用も含まれる）。 */
const sendQuoted = async (region: Locator, text: string) => {
  await send(region, text);
  await expect(region.locator("[data-assistant-message]").last()).toContainText(
    text,
  );
  await expect(
    region.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
};

/** 生成中に予約し、すべて送り終わるまで待つ。 */
const sendWithQueue = async (region: Locator, queued: string[]) => {
  await send(region, "ゆっくり数えて");
  await expect(
    region.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  for (const text of queued) await send(region, text);
  await expect(region.locator("[data-user-message]").last()).toContainText(
    queued.at(-1) ?? "",
    { timeout: 20_000 },
  );
  await expect(region.locator("[data-assistant-message]").last()).toContainText(
    queued.at(-1) ?? "",
  );
  await expect(
    region.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
};

/** 最後の 1 件を除く、予約で折りたたまれた 2 つの回答を順に確認する。 */
const checkEachAnswer = async (region: Locator, firstIndex: number) => {
  const slow = disclosures(region).nth(firstIndex);
  const queued = disclosures(region).nth(firstIndex + 1);
  await expect(badges(region)).toHaveCount(2);
  await expect(badges(slow)).toBeVisible();
  await expect(badges(queued)).toBeVisible();
  // 1 つ開くと、その回答の印だけが消える
  await slow.click();
  await expect(slow).toHaveAttribute("aria-expanded", "true");
  await expect(badges(slow)).toHaveCount(0);
  await expect(badges(queued)).toBeVisible();
  // 折りたたみ直しても未読に戻らない
  await slow.click();
  await expect(slow).toHaveAttribute("aria-expanded", "false");
  await expect(badges(slow)).toHaveCount(0);
  await expect(badges(region)).toHaveCount(1);
};

const popout = async (page: Page, label: string) => {
  const pending = page.waitForEvent("popup");
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  await palette
    .getByRole("option", { name: new RegExp(`${label}を別ウィンドウで開く`) })
    .click();
  return await pending;
};

const openChat = async (page: Page) => {
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${id}#token=e2e-token`);
  return mainOf(page);
};

const askInSide = async (page: Page, main: Locator, menuLabel: string) => {
  await main
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  const toolbar = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: menuLabel }).click();
};

test("連続した予約で折りたたまれた回答ごとに未読の印を出し、開くとその回答だけ消える", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const main = await openChat(page);
  await sendWithQueue(main, ["予約その1", "予約その2"]);
  await expect(badges(main)).toHaveCount(2);
  await page.screenshot({ path: testInfo.outputPath("main-unread.png") });
  // 開いたままの会話は、左ペインではこれまでどおり既読になる
  // （同じサーバを使うほかのテストのスレッドは対象にしない）
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator('[aria-current="page"]');
  await expect(row).toContainText("ゆっくり数えて");
  await expect(row.locator("[data-unread]")).toHaveCount(0);
  await checkEachAnswer(main, 0);

  // 読み込み直しても、回答ごとの既読・未読は変わらない
  await page.reload();
  await expect(badges(main)).toHaveCount(1);
  await expect(badges(disclosures(main).nth(1))).toBeVisible();

  // 一括で開いても既読になる
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("すべての回答を展開");
  await palette.getByRole("option", { name: /すべての回答を展開/ }).click();
  await disclosures(main).nth(1).click();
  await expect(disclosures(main).nth(1)).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(badges(main)).toHaveCount(0);
});

test("予約 1 件では直前の回答だけに印を出し、通常の送信では出さない", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const main = await openChat(page);
  await sendAndWait(main, "通常その1");
  await sendAndWait(main, "通常その2");
  await expect(disclosures(main).first()).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  await expect(badges(main)).toHaveCount(0);

  await sendWithQueue(main, ["予約だけ"]);
  await expect(badges(main)).toHaveCount(1);
  await expect(badges(disclosures(main).nth(2))).toBeVisible();
  // キーボードでも開ける
  await disclosures(main).nth(2).press("Enter");
  await expect(badges(main)).toHaveCount(0);
  // 確認後に通常の送信で折りたたまれても戻らない
  await sendAndWait(main, "通常その3");
  await expect(badges(main)).toHaveCount(0);
});

test("メインのチャットを別ウィンドウに切り離しても、同じ印を引き継いで既読にできる", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const main = await openChat(page);
  await sendAndWait(main, "切り離す前");
  const popup = await popout(page, "メインのチャット");
  await sendWithQueue(mainOf(popup), ["予約その1", "予約その2"]);
  await checkEachAnswer(mainOf(popup), 1);
});

test("サイドチャットとその別ウィンドウでも、回答ごとに未読の印を出す", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1500, height: 900 });
  const main = await openChat(page);
  await sendWithQueue(main, ["起点の回答"]);
  await expect(badges(main)).toHaveCount(1);
  await askInSide(page, main, "サイドチャットで質問");
  const side = sideOf(page);
  await sendQuoted(side, "最初の補足");
  await expect(badges(side)).toHaveCount(0);
  await sendWithQueue(side, ["予約その1", "予約その2"]);
  await checkEachAnswer(side, 1);
  // 別の会話の印には影響しない
  await expect(badges(main)).toHaveCount(1);

  const popup = await popout(page, "サイドチャット");
  await expect(badges(sideOf(popup))).toHaveCount(1);
  await disclosures(sideOf(popup)).nth(2).click();
  await expect(badges(sideOf(popup))).toHaveCount(0);
});

test("ノートについての会話でも、回答ごとに未読の印を出す", async ({ page }) => {
  test.setTimeout(60_000);
  const task = await rpc(page, "tasks/create", { name: "未読の印のノート" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "印を確かめるノート",
    aliases: [],
    body: "資料本文の段落です。",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const paragraph = page
    .locator("[data-wiki-page-body]")
    .getByText("資料本文の段落です。");
  await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  await page
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByText("質問", { exact: true })
    .click();
  const side = sideOf(page);
  await sendQuoted(side, "ノートへの質問");
  await sendWithQueue(side, ["予約その1", "予約その2"]);
  await checkEachAnswer(side, 1);

  const popup = await popout(page, "サイドチャット");
  await expect(badges(sideOf(popup))).toHaveCount(1);
  await disclosures(sideOf(popup)).nth(2).click();
  await expect(badges(sideOf(popup))).toHaveCount(0);
});
