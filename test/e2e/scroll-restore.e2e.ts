import { expect, type Locator, type Page, test } from "./fixtures.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).json;
};

const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "スレッド一覧" });
const back = (page: Page) =>
  page.getByRole("button", { name: "戻る", exact: true });
const forward = (page: Page) =>
  page.getByRole("button", { name: "進む", exact: true });
const openThread = async (page: Page, title: string) =>
  sidebar(page)
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();

/** サイドバーを使わずに、履歴を足してアプリ内の別の画面を開く。 */
const openPath = (page: Page, path: string) =>
  page.evaluate((next) => {
    history.pushState(null, "", next);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);

const paragraphs = (title: string, count = 50) =>
  Array.from({ length: count }, (_, i) => `${title}の段落 ${i + 1}`).join(
    "\n\n",
  );

/** 画面を通さずに送り、回答（モックは同じ文を返す）が終わるまで待つ。 */
const ask = async (page: Page, chatId: string, text: string) => {
  const id = crypto.randomUUID();
  await rpc(page, "queue/add", {
    chatId,
    message: { id, role: "user", parts: [{ type: "text", text }] },
  });
  await expect
    .poll(
      async () => {
        const { chat, messages } = await rpc(page, "chats/get", { id: chatId });
        return (
          chat.status === "idle" &&
          messages.at(-1)?.role === "assistant" &&
          messages.some((message: { id: string }) => message.id === id)
        );
      },
      { timeout: 15_000 },
    )
    .toBe(true);
};
const createLong = async (
  page: Page,
  title: string,
  taskId: string | null = null,
) => {
  const { id } = await rpc(page, "chats/create", { taskId });
  for (const n of [1, 2, 3]) await ask(page, id, paragraphs(`${title}-${n}`));
  await rpc(page, "chats/rename", { id, title });
  return id as string;
};

/** 中の要素から、それを囲むスクロール領域の位置を読む。 */
const scrollerOf = (inside: Locator) =>
  inside.evaluateHandle((element) => {
    let at: Element | null = element;
    while (
      at !== null &&
      !(
        /auto|scroll/.test(getComputedStyle(at).overflowY) &&
        at.scrollHeight > at.clientHeight + 100
      )
    )
      at = at.parentElement;
    if (at === null) throw new Error("スクロール領域がありません");
    return at;
  });
const position = async (inside: Locator) =>
  (await scrollerOf(inside)).evaluate((pane) => ({
    top: pane.scrollTop,
    rest: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
  }));
const messageIn = (region: Locator) =>
  region.locator("[data-message-id]").first();

/** ホイールで動かす（利用者の操作として扱われる）。 */
const wheelTo = async (page: Page, inside: Locator, top: number) => {
  await expect(async () => void (await scrollerOf(inside))).toPass({
    timeout: 10_000,
  });
  const pane = await scrollerOf(inside);
  const box = await pane.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2 };
  });
  await page.mouse.move(box.x, box.y);
  // 読み込みの途中で高さが変わると届かないことがあるので、届くまで動かす
  await expect(async () => {
    await page.mouse.wheel(0, top - (await position(inside)).top);
    await page.waitForTimeout(150);
    expect(Math.abs((await position(inside)).top - top)).toBeLessThan(2);
  }).toPass({ timeout: 10_000 });
};
const expectTop = async (page: Page, inside: Locator, top: number) => {
  await expect
    .poll(async () => {
      try {
        return Math.abs((await position(inside)).top - top);
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    })
    .toBeLessThan(2);
  // 遅れて動くものに上書きされない
  await page.waitForTimeout(300);
  expect(Math.abs((await position(inside)).top - top)).toBeLessThan(2);
};
const expectBottom = async (inside: Locator) =>
  expect
    .poll(async () => {
      try {
        return (await position(inside)).rest;
      } catch {
        return Number.POSITIVE_INFINITY;
      }
    })
    .toBeLessThan(3);

test("同じ会話を別々の位置で離れても、戻る・進むでそれぞれの位置に戻る", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const key = crypto.randomUUID().slice(0, 6);
  const [a, b] = [`位置A${key}`, `位置B${key}`];
  const idA = await createLong(page, a);
  const idB = await createLong(page, b);
  const inA = messageIn(main(page));
  await page.goto(`/c/${idA}#token=e2e-token`);

  // A(300) → B(500) → A(900) → B(一番下) と移る。新しく開いたときは一番下
  await expectBottom(inA);
  await wheelTo(page, inA, 300);
  await openThread(page, b);
  await expect(page).toHaveURL(new RegExp(idB));
  await expect(main(page)).toContainText(`${b}-3の段落 50`);
  await expectBottom(inA);
  await wheelTo(page, inA, 500);
  await openThread(page, a);
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectBottom(inA);
  await wheelTo(page, inA, 900);
  await openThread(page, b);
  await expect(main(page)).toContainText(`${b}-3の段落 50`);
  await expectBottom(inA);

  await back(page).click();
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectTop(page, inA, 900);
  await back(page).click();
  await expect(main(page)).toContainText(`${b}-3の段落 50`);
  await expectTop(page, inA, 500);
  await back(page).click();
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectTop(page, inA, 300);
  // 戻った先で読み進めた位置も、進む・戻るで覚えている
  await wheelTo(page, inA, 400);
  await forward(page).click();
  await expect(main(page)).toContainText(`${b}-3の段落 50`);
  await expectTop(page, inA, 500);
  await page.goBack();
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectTop(page, inA, 400);

  // 連打で途中の画面を読み込み終える前に離れても、覚えた位置を失わない
  for (let i = 0; i < 3; i++) await page.evaluate(() => history.forward());
  await expect(main(page)).toContainText(`${b}-3の段落 50`);
  for (let i = 0; i < 3; i++) await page.evaluate(() => history.back());
  await expect(page).toHaveURL(new RegExp(idA));
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectTop(page, inA, 400);

  // ページを読み込み直す移動から戻っても同じ。読み直しは一番下
  await page.goto(`/c/${idB}`);
  await expectBottom(inA);
  await page.goBack();
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectTop(page, inA, 400);
  await page.reload();
  await expect(main(page)).toContainText(`${a}-3の段落 50`);
  await expectBottom(inA);
});

test("離れている間に回答が増えても、開いていた回答の読んでいた箇所に戻る", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const key = crypto.randomUUID().slice(0, 6);
  const title = `読みかけ${key}`;
  const other = `別の会話${key}`;
  const id = await createLong(page, title);
  await createLong(page, other);
  await page.goto(`/c/${id}#token=e2e-token`);
  const inside = messageIn(main(page));
  await expectBottom(inside);

  // 閉じている 1 問目の回答を開いて、その途中まで読む
  await main(page)
    .locator('button[aria-expanded="false"][aria-controls^="answer-"]')
    .first()
    .click();
  const reading = main(page)
    .locator("[data-assistant-message]")
    .first()
    .getByText(`${title}-1の段落 30`, { exact: true });
  await expect(reading).toBeVisible();
  const lineTop = () =>
    reading.evaluate((line) => line.getBoundingClientRect().top);
  await wheelTo(
    page,
    inside,
    (await position(inside)).top + (await lineTop()) - 300,
  );
  const before = await lineTop();

  await openThread(page, other);
  await expect(main(page)).toContainText(`${other}-3の段落 50`);
  await ask(page, id, paragraphs(`${title}-4`));
  await back(page).click();
  await expect(main(page)).toContainText(`${title}-4の段落 50`);
  await expect(reading).toBeVisible();
  await expect
    .poll(async () => Math.abs((await lineTop()) - before))
    .toBeLessThan(2);

  // 開いた直後に、上の発言の高さが遅れて変わっても、同じ箇所を保つ
  const grow = () =>
    inside.evaluate((message) => {
      const late = document.createElement("div");
      late.style.height = "300px";
      late.style.flexShrink = "0";
      message.closest(".overflow-y-auto > div")?.prepend(late);
    });
  await grow();
  await page.waitForTimeout(300);
  expect(Math.abs((await lineTop()) - before)).toBeLessThan(2);

  // 操作したあとは動かさない（続けて読める）
  await wheelTo(page, inside, 100);
  await main(page)
    .locator("[data-message-id]")
    .last()
    .evaluate((message) => {
      message.style.paddingBottom = "300px";
    });
  await expectTop(page, inside, 100);
});

test("タスク概要・タスク一覧・ノートと、横に開いたサイドチャットも離れた位置に戻る", async ({
  page,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1400, height: 420 });
  const key = crypto.randomUUID().slice(0, 6);
  const task = await rpc(page, "tasks/create", { name: `位置のタスク${key}` });
  for (let i = 0; i < 12; i++)
    await rpc(page, "tasks/create", { name: `ほか${i}-${key}` });
  const note = async (n: number) =>
    rpc(page, "wiki/create", {
      taskId: task.id,
      title: `長いノート${n}-${key}`,
      aliases: [],
      body: paragraphs(`ノート${n}`, 60),
    });
  const [first, second] = [await note(1), await note(2)];
  const chatTitle = `タスクの会話${key}`;
  const chatId = await createLong(page, chatTitle, task.id);
  const article = page.getByRole("article");
  const overview = page.getByRole("heading", { name: task.name, level: 1 });

  // ノート同士は同じ画面のまま中身だけが変わる
  await page.goto(`/t/${task.id}/wiki/${first.id}#token=e2e-token`);
  const line1 = article.getByText("ノート1の段落 1", { exact: true });
  const line2 = article.getByText("ノート2の段落 1", { exact: true });
  await line1.waitFor();
  expect((await position(line1)).top).toBe(0);
  const openList = page.getByRole("button", { name: "ノート一覧を開く" });
  if (await openList.isVisible()) await openList.click();
  await wheelTo(page, line1, 700);
  await page
    .locator("#wiki-note-list")
    .getByRole("button", { name: second.title })
    .click();
  await line2.waitFor();
  await wheelTo(page, line2, 250);
  await back(page).click();
  await line1.waitFor();
  await expectTop(page, line1, 700);

  // 会話 → タスク概要 → タスク一覧と移って、順に戻る
  await openPath(page, `/c/${chatId}`);
  const message = messageIn(main(page));
  await expectBottom(message);
  await wheelTo(page, message, 600);
  await page
    .getByRole("button", { name: `「${task.name}」のタスク概要を開く` })
    .click();
  await overview.waitFor();
  await expect(async () => {
    expect((await position(overview)).rest).toBeGreaterThan(200);
  }).toPass({ timeout: 10_000 });
  await wheelTo(page, overview, 150);
  await openPath(page, "/tasks");
  const list = page.getByRole("heading", { name: "タスク", exact: false });
  const card = page
    .locator("main")
    .getByRole("button", { name: `ほか0-${key}` })
    .first();
  await expect(card.or(list).first()).toBeVisible();
  await wheelTo(page, card, 120);
  await page.goBack();
  await overview.waitFor();
  await expectTop(page, overview, 150);
  await page.goForward();
  await expectTop(page, card, 120);
  await page.goBack();
  await overview.waitFor();
  await back(page).click();
  await expect(main(page)).toContainText(`${chatTitle}-3の段落 50`);
  await expectTop(page, message, 600);

  // 選択範囲からサイドチャットを開き、メインと別々の位置で離れる
  await main(page)
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .last()
    .evaluate(async (paragraph) => {
      paragraph.scrollIntoView({ block: "center" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      getSelection()?.selectAllChildren(paragraph);
    });
  const toolbar = main(page).getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page
    .getByRole("complementary", { name: "サイドチャット" })
    .first();
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill(paragraphs("横の質問"));
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "横の質問の段落 50",
  );
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  const inSide = side.locator("[data-message-id]").last();
  await wheelTo(page, message, 640);
  await wheelTo(page, inSide, 350);
  await page
    .getByRole("button", { name: `「${task.name}」のタスク概要を開く` })
    .click();
  await overview.waitFor();
  await back(page).click();
  await expectTop(page, message, 640);
  await expectTop(page, inSide, 350);
});

test("戻って復元した位置を、そのあと新しく開いたノートに使わない", async ({
  page,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  await page.setViewportSize({ width: 1400, height: 420 });
  const key = crypto.randomUUID().slice(0, 6);
  const task = await rpc(page, "tasks/create", { name: `復元後${key}` });
  const create = async (title: string, body: string) =>
    rpc(page, "wiki/create", { taskId: task.id, title, aliases: [], body });
  const first = await create(`長い1${key}`, paragraphs("ノート1", 60));
  const short = await create(`短い${key}`, "短い本文");
  const third = await create(`長い3${key}`, paragraphs("ノート3", 60));
  const article = page.getByRole("article");
  const line1 = article.getByText("ノート1の段落 1", { exact: true });
  const line3 = article.getByText("ノート3の段落 1", { exact: true });

  await page.goto(`/t/${task.id}/wiki/${first.id}#token=e2e-token`);
  await line1.waitFor();
  await wheelTo(page, line1, 700);
  await openPath(page, "/tasks");
  await line1.waitFor({ state: "detached" });
  await back(page).click();
  await line1.waitFor();
  await expectTop(page, line1, 700);
  // 本文に触れずに、短いノートを挟んで長いノートを開く
  await openPath(page, `/t/${task.id}/wiki/${short.id}`);
  await article.getByText("短い本文", { exact: true }).waitFor();
  await openPath(page, `/t/${task.id}/wiki/${third.id}`);
  await line3.waitFor();
  await expectTop(page, line3, 0);
});

test("戻って復元したノートのペインを、閉じて開き直すと先頭から表示する", async ({
  page,
}) => {
  test.setTimeout(60_000);
  page.setDefaultTimeout(10_000);
  const key = crypto.randomUUID().slice(0, 6);
  const task = await rpc(page, "tasks/create", { name: `開き直す${key}` });
  const title = `用語${key}`;
  await rpc(page, "wiki/create", {
    taskId: task.id,
    title,
    aliases: [],
    body: paragraphs("ノート", 60),
  });
  const { id } = await rpc(page, "chats/create", { taskId: task.id });
  await ask(page, id, `${title} を説明して`);
  await page.goto(`/c/${id}#token=e2e-token`);
  const pane = page.getByRole("complementary", { name: "ノート", exact: true });
  const inPane = pane.getByText("ノートの段落 1", { exact: true });
  const term = main(page)
    .locator("button[data-wiki-term]")
    .filter({ hasText: title })
    .last();
  await term.click();
  await inPane.waitFor();
  await expectTop(page, inPane, 0);
  await wheelTo(page, inPane, 500);
  await openPath(page, "/tasks");
  await inPane.waitFor({ state: "detached" });
  await back(page).click();
  await inPane.waitFor();
  await expectTop(page, inPane, 500);
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await inPane.waitFor({ state: "detached" });
  await term.click();
  await inPane.waitFor();
  await expectTop(page, inPane, 0);
});
