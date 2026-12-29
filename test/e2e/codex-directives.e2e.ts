import {
  CODEX_DIRECTIVES_ANSWER,
  CODEX_DIRECTIVES_COMMENTARY,
  CODEX_DIRECTIVES_FIXTURE_MODEL,
} from "../helpers/codex-directives-fixture.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const directive = (region: Locator, name: string) =>
  region.locator(`[data-codex-directive="${name}"]`);

/** 書きかけの記法が、一瞬でも本文に出たら記録する。 */
const watchRawDirective = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { rawDirectives: string[] }).rawDirectives = seen;
    new MutationObserver(() => {
      for (const answer of document.querySelectorAll("[data-answer-text]")) {
        const text = answer.textContent ?? "";
        if (/^::(?:b|$)/.test(text)) seen.push(text);
      }
    }).observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
  });

/** 送信して、生成中と完了後の表示を確かめる。 */
const askAndCheck = async (
  region: Locator,
  input: Locator,
  question: string,
) => {
  await input.fill(question);
  await region.getByRole("button", { name: "送信", exact: true }).click();
  const answer = region.locator("[data-assistant-message]").last();
  // 生成中: 途中のコメントは畳まれず、完成した記法がすぐに見える
  const completed = directive(answer, "browser-complete");
  await expect(completed).toBeVisible();
  await expect(completed).toHaveText("Checked monet queue access");
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await checkSettled(answer);
};

const checkSettled = async (answer: Locator) => {
  const work = answer.locator("[data-work-process] > button");
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await work.click();
  const completed = directive(answer, "browser-complete");
  await expect(completed).toHaveCount(1);
  await expect(completed).toHaveText("Checked monet queue access");
  await expect(
    completed.getByRole("img", { name: "ブラウザ操作", exact: true }),
  ).toBeVisible();
  // 数式の中の記法は変えず、内部の目印も出さない
  await expect(answer.locator(".katex")).toBeVisible();
  await expect(answer).not.toContainText("codexdirective");
  // 小さな 1 行で、アイコンとタイトルが横に並ぶ
  const box = await completed.boundingBox();
  expect(box?.height).toBeLessThanOrEqual(20);
  await expect(directive(answer, "inbox-item")).toContainText(
    "会議準備を記録午後の相談と面接を確認",
  );
  await expect(answer.getByText("資料", { exact: true })).toBeVisible();
  for (const example of [
    '::browser-complete{title="コードの例"}',
    '::browser-complete{title="引用の例"}',
    '::unknown-directive{title="未知の例"}',
  ])
    await expect(answer).toContainText(example);
};

const savedAnswerTexts = async (page: Page, id: string) =>
  (await rpc(page, "chats/get", { id })).messages
    .findLast((message: { role: string }) => message.role === "assistant")
    .parts.flatMap((part: { type: string; text?: string }) =>
      part.type === "text" ? [part.text] : [],
    );

test("Codex の制御用記法をメイン・サイド・別ウィンドウで読みやすく表示する", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1550, height: 900 });
  const chat = await rpc(page, "chats/create", {
    agent: "codex",
    model: CODEX_DIRECTIVES_FIXTURE_MODEL,
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(
    main.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
  await watchRawDirective(page);
  const question = '::browser-complete{title="利用者の発言"}';
  await askAndCheck(
    main,
    main.getByRole("textbox", { name: "メッセージ", exact: true }),
    question,
  );
  expect(
    await page.evaluate(
      () => (window as unknown as { rawDirectives: string[] }).rawDirectives,
    ),
  ).toEqual([]);
  // 利用者の発言は変えない
  await expect(main.locator("[data-user-message]")).toContainText(question);
  await page.screenshot({ path: testInfo.outputPath("main.png") });
  // 保存した本文は変えない
  expect(await savedAnswerTexts(page, chat.id)).toEqual([
    CODEX_DIRECTIVES_COMMENTARY,
    CODEX_DIRECTIVES_ANSWER,
  ]);

  // 再表示
  await page.reload();
  await checkSettled(main.locator("[data-assistant-message]").last());

  // サイドチャット
  await main
    .locator("[data-assistant-message] p")
    .filter({ hasText: "確認しました" })
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  await askAndCheck(
    side(page),
    side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" }),
    "サイドの確認",
  );
  await page.screenshot({ path: testInfo.outputPath("side.png") });

  // 別ウィンドウ
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  await expect(directive(side(popup), "inbox-item").last()).toBeVisible();
  await askAndCheck(
    side(popup),
    side(popup).getByRole("textbox", { name: "サイドチャットのメッセージ" }),
    "別ウィンドウの確認",
  );
  await popup.screenshot({ path: testInfo.outputPath("popup.png") });
});

test("Codex の制御用記法が狭い幅で横にはみ出さない", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 320, height: 700 });
  const chat = await rpc(page, "chats/create", {
    agent: "codex",
    model: CODEX_DIRECTIVES_FIXTURE_MODEL,
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await expect(input).toBeVisible();
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await askAndCheck(main, input, "狭い幅の確認");
  for (const item of await main.locator("[data-codex-directive]").all()) {
    const size = await item.evaluate((element) => ({
      overflow: element.scrollWidth - element.clientWidth,
      right: element.getBoundingClientRect().right,
    }));
    expect(size.overflow).toBeLessThanOrEqual(0);
    expect(size.right).toBeLessThanOrEqual(320);
  }
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
});

test("ノートについての会話でも Codex の制御用記法を読みやすく表示する", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1550, height: 900 });
  const task = await rpc(page, "tasks/create", { name: "記法のノート" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "記法の確認資料",
    aliases: [],
    body: "資料の本文",
  });
  // モデルの一覧に無いモックのモデルは画面から選べないので、最初の質問の送信で差し替える
  await page.route("**/orpc/wiki/ask", async (route) => {
    const { json, ...rest } = route.request().postDataJSON();
    await route.continue({
      postData: JSON.stringify({
        ...rest,
        json: {
          ...json,
          agent: "codex",
          model: CODEX_DIRECTIVES_FIXTURE_MODEL,
        },
      }),
    });
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await askAndCheck(
    side(page),
    side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" }),
    "ノートの確認",
  );
  await page.screenshot({ path: testInfo.outputPath("note.png") });
});
