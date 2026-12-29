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

/** 質問させて答え、回答結果の表示を返す。 */
const askAndAnswer = async (
  region: Locator,
  composer: Locator,
  { prompt = "選択肢で質問して", other = "通知" } = {},
) => {
  await composer.fill(prompt);
  // 入力が反映される前の Enter は無視されるので、送れるようになるまで待つ
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await composer.press("Enter");
  const form = region
    .getByRole("region", { name: "Claude からの質問" })
    .filter({ has: region.page().getByRole("button", { name: "回答する" }) });
  await form.getByRole("radio", { name: /TypeScript/ }).check();
  await form.getByRole("checkbox", { name: /その他/ }).check();
  await form.getByRole("textbox", { name: /の答え（その他）/ }).fill(other);
  await form.getByRole("button", { name: "回答する" }).click();
  const result = region
    .getByRole("region", { name: "Claude からの質問" })
    .filter({ hasText: "→ TypeScript" })
    .last();
  await expect(result).toBeVisible();
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  return result;
};

/** 質問ごとに、アイコン・質問・答えの 1 行目の位置と、行数・はみ出しを測る。 */
const measure = (result: Locator) =>
  result.locator("p").evaluateAll((rows) =>
    rows.map((row) => {
      const icon = row.querySelector("svg")?.getBoundingClientRect();
      const walker = row.ownerDocument.createTreeWalker(
        row,
        NodeFilter.SHOW_TEXT,
      );
      const rects: DOMRect[] = [];
      while (walker.nextNode()) {
        const range = row.ownerDocument.createRange();
        range.selectNodeContents(walker.currentNode);
        rects.push(...range.getClientRects());
      }
      const first = rects[0];
      if (icon === undefined || first === undefined) {
        throw new Error("アイコンか質問がありません");
      }
      const center = (rect: DOMRect) => rect.top + rect.height / 2;
      const bounds = row.getBoundingClientRect();
      return {
        /** アイコンと質問の 1 行目の、縦の中心のずれ。 */
        iconOffset: Math.abs(center(icon) - center(first)),
        /** アイコンの右端から質問の先頭まで。 */
        gap: first.left - icon.right,
        lines: new Set(rects.map((rect) => Math.round(rect.top))).size,
        overflow: Math.max(
          0,
          row.scrollWidth - row.clientWidth,
          ...rects.map((rect) => rect.right - bounds.right),
        ),
      };
    }),
  );

const expectLayout = async (result: Locator, lines: "single" | "wrapped") => {
  const rows = await measure(result);
  expect(rows).toHaveLength(2);
  for (const row of rows) {
    expect(row.iconOffset).toBeLessThanOrEqual(3);
    expect(row.gap).toBeGreaterThanOrEqual(0);
    expect(row.gap).toBeLessThanOrEqual(8);
    expect(row.overflow).toBeLessThanOrEqual(1);
    if (lines === "single") expect(row.lines).toBe(1);
    else expect(row.lines).toBeGreaterThan(1);
  }
};

const LONG = {
  prompt: "長文の選択肢で質問して",
  other: `運用担当者へ知らせる通知と、あとから原因を調べられる詳細な記録の両方を入れてください。${"unbroken".repeat(30)}`,
};

test("メインのチャットの回答結果は、アイコンと同じ行から質問と答えを並べ、長文は折り返す", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${id}#token=e2e-token`);
  const short = await askAndAnswer(main(page), mainComposer(page));
  await expectLayout(short, "single");
  await expect(short.locator("p")).toHaveText([
    "どの言語で書きますか？ → TypeScript",
    "どの機能を入れますか？ → 通知",
  ]);
  await main(page).screenshot({ path: testInfo.outputPath("main-short.png") });

  const long = await askAndAnswer(main(page), mainComposer(page), LONG);
  await main(page).screenshot({ path: testInfo.outputPath("main-long.png") });
  await expectLayout(long, "wrapped");
  await page.setViewportSize({ width: 320, height: 800 });
  await expectLayout(long, "wrapped");
  await long.scrollIntoViewIfNeeded();
  await page.screenshot({ path: testInfo.outputPath("main-narrow.png") });
});

test("サイドチャットと別ウィンドウの回答結果も同じ並びになる", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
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

  await expectLayout(
    await askAndAnswer(side(page), sideComposer(page)),
    "single",
  );
  await side(page).screenshot({ path: testInfo.outputPath("side-short.png") });
  await expectLayout(
    await askAndAnswer(side(page), sideComposer(page), LONG),
    "wrapped",
  );
  await side(page).screenshot({ path: testInfo.outputPath("side-long.png") });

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
  await expectLayout(
    await askAndAnswer(side(popup), sideComposer(popup)),
    "single",
  );
  await popup.screenshot({ path: testInfo.outputPath("popup-short.png") });
  await expectLayout(
    await askAndAnswer(side(popup), sideComposer(popup), LONG),
    "wrapped",
  );
  await popup.screenshot({ path: testInfo.outputPath("popup-long.png") });
  await returnPopupToOpener(popup);
});

for (const from of ["ノート単体の画面", "チャット内のノートペイン"] as const) {
  test(`${from}から質問した会話の回答結果も同じ並びになる`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 1600, height: 950 });
    const title = `回答結果の${from}`;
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
    await expectLayout(
      await askAndAnswer(side(page), sideComposer(page)),
      "single",
    );
    await expectLayout(
      await askAndAnswer(side(page), sideComposer(page), LONG),
      "wrapped",
    );
    await side(page).screenshot({ path: testInfo.outputPath("note.png") });
  });
}
