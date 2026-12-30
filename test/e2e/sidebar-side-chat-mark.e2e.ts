import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const post = async (
  page: Page,
  path: string,
  json: Record<string, unknown>,
) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};

/** 印の付いた行（スレッド・タスク）。 */
const MARK = "[data-side-chat]";
const THREAD_NOTE = "サイドチャットで開いています。";
const FILTER_NOTE =
  "フィルタの条件には合いませんが、開いている間だけ表示しています。";

const tree = (page: Page) =>
  page.getByRole("navigation", { name: "スレッド一覧" });
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
/** スレッド名のボタン。未読の印は名前に入るので、あってもよい。 */
const threadButton = (page: Page, title: string) =>
  tree(page).getByRole("button", {
    name: new RegExp(`^${title}( 新しい回答)?$`),
  });
/** スレッドの行（ハイライトを付ける要素）。 */
const threadRow = (page: Page, title: string) =>
  tree(page)
    .locator("div.group")
    .filter({ has: page.locator(`[aria-label="「${title}」を削除"]`) })
    .first();
const taskItem = (page: Page, id: string) =>
  tree(page).locator(`li[data-task-id="${id}"]`).first();
const taskRow = (page: Page, id: string) =>
  taskItem(page, id).locator(":scope > div.group");
const background = (row: Locator) =>
  row.evaluate((element) => getComputedStyle(element).backgroundColor);

/** 条件に合うスレッドが無くなる絞り込み（すべて既読なので「回答生成中」に合わない）。 */
const applyFilter = (page: Page, grouping = "environment") =>
  post(page, "preferences/setThreadFilter", {
    state: {
      current: {
        id: "root",
        combinator: "and",
        rules: [
          { id: "rule", field: "threadState", operator: "=", value: "running" },
        ],
      },
      sort: "default",
      grouping,
      saved: [],
    },
  });

/** タスク・ノート・メインのスレッドと、ノートについての別のスレッドを用意する。 */
const setup = async (page: Page, name: string) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const task = await post(page, "tasks/create", { name });
  const term = `${name}の資料`;
  const note = await post(page, "wiki/create", {
    taskId: task.id,
    title: term,
    aliases: [],
    body: "資料の本文",
  });
  const sideTitle = `${name}のノートの質問`;
  const { chatId: sideId } = await post(page, "wiki/ask", {
    taskId: task.id,
    pageId: note.id,
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: sideTitle }],
    },
  });
  const main = await post(page, "chats/create", { taskId: task.id });
  await page.goto(`/c/${main.id}#token=e2e-token`);
  const mainTitle = `${term} について`;
  const region = page.getByRole("region", { name: "メインのチャット" });
  const input = region.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await input.fill(mainTitle);
  await input.press("Enter");
  await expect(region.locator("[data-assistant-message]").last()).toContainText(
    mainTitle,
  );
  // 会話の名前は AI が付け直すので、手で付けた名前に固定する
  await post(page, "chats/rename", { id: main.id, title: mainTitle });
  await post(page, "chats/rename", { id: sideId, title: sideTitle });
  await page.reload();
  await expect(threadButton(page, mainTitle)).toBeVisible();
  await expect(threadButton(page, sideTitle)).toBeVisible();
  return { task, note, term, mainTitle, sideTitle, sideId, mainId: main.id };
};

/** メインの回答の用語からノートを開き、質問の履歴から別のスレッドを横に開く。 */
const openSide = async (page: Page, term: string, sideTitle: string) => {
  await page
    .getByRole("region", { name: "メインのチャット" })
    .locator("button[data-wiki-term]", { hasText: term })
    .first()
    .click();
  await askHistory(page, sideTitle);
};
const askHistory = async (page: Page, sideTitle: string) => {
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "質問の履歴を開く" }).click();
  // 履歴が 2 件以上なら、続けて会話を選ぶ
  const item = page
    .getByRole("menu", { name: "質問の履歴を開く" })
    .getByRole("menuitem", { name: sideTitle });
  await expect(item.or(side(page)).first()).toBeVisible();
  if (await item.isVisible()) await item.click();
  await expect(side(page)).toContainText(sideTitle);
};
const closeSide = (page: Page) =>
  side(page).getByRole("button", { name: "サイドチャットを閉じる" }).click();

const popOut = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  return popup;
};

/** 印は左端の縦線だけで、アイコンは付けない。 */
const expectLine = async (row: Locator) => {
  await expect(row).toHaveAttribute("data-side-chat", "true");
  const line = await row.evaluate((element) => {
    const style = getComputedStyle(element, "::after");
    return {
      content: style.content,
      width: style.width,
      left: style.left,
      height: Number.parseFloat(style.height),
      color: style.backgroundColor,
    };
  });
  expect(line).toMatchObject({ content: '""', width: "2px", left: "0px" });
  expect(line.height).toBeGreaterThan(10);
  expect(line.color).not.toMatch(/^(transparent|rgba\(0, 0, 0, 0\))$/);
  await expect(row.locator('[class*="lucide-panel-right"]')).toHaveCount(0);
};

const expectMarked = async (page: Page, title: string, description: string) => {
  const row = threadRow(page, title);
  await expectLine(row);
  // 名前には説明を混ぜず、ボタンの説明で伝える。aria-current はメインだけ
  const button = threadButton(page, title);
  await expect(button).toHaveAccessibleDescription(description);
  await expect(button).not.toHaveAttribute("aria-current");
};

test("フィルタに合うスレッドは、サイドチャットで開いている間だけ印が付き、メインの行と見分けられる（#1246）", async ({
  page,
}) => {
  const { task, term, mainTitle, sideTitle } = await setup(page, "印の確認");
  await expect(tree(page).locator(MARK)).toHaveCount(0);
  await openSide(page, term, sideTitle);

  await expectMarked(page, sideTitle, THREAD_NOTE);
  await expect(tree(page).locator(MARK)).toHaveCount(1);
  const mainRow = threadRow(page, mainTitle);
  await expect(threadButton(page, mainTitle)).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(mainRow).not.toHaveAttribute("data-side-chat");
  await page.mouse.move(700, 5);
  const colors = [
    await background(mainRow),
    await background(threadRow(page, sideTitle)),
    await background(taskRow(page, task.id)),
  ];
  expect(new Set(colors).size).toBe(3);
  await threadButton(page, sideTitle).hover();
  await expect(page.getByRole("tooltip")).toHaveCount(1);
  await expect(page.getByRole("tooltip")).toContainText(THREAD_NOTE);
  await page.mouse.move(700, 5);

  // 一覧を閉じている間だけ、タスクの行に同じ印を出す
  await expect(taskRow(page, task.id)).not.toHaveAttribute("data-side-chat");
  const toggle = taskRow(page, task.id).getByRole("button", {
    name: "「印の確認」のスレッド一覧",
  });
  await toggle.click();
  await expect(threadButton(page, sideTitle)).toHaveCount(0);
  await expectLine(taskRow(page, task.id));
  await expect(
    taskRow(page, task.id).getByRole("button", {
      name: "印の確認",
      exact: true,
    }),
  ).toHaveAccessibleDescription(
    "この中のスレッドをサイドチャットで開いています。",
  );
  await toggle.click();
  await expect(taskRow(page, task.id)).not.toHaveAttribute("data-side-chat");

  await closeSide(page);
  await expect(side(page)).toHaveCount(0);
  await expect(threadButton(page, sideTitle)).toBeVisible();
  await expect(tree(page).locator(MARK)).toHaveCount(0);
  await expect(threadButton(page, sideTitle)).toHaveAccessibleDescription("");
});

for (const grouping of ["environment", "tag", "none"]) {
  test(`フィルタに合わないスレッドは印と理由を出し、サイドチャットを閉じると行ごと消える（${grouping}。#1246）`, async ({
    page,
  }) => {
    const { task, term, mainTitle, sideTitle } = await setup(
      page,
      `フィルタ外${grouping}`,
    );
    await applyFilter(page, grouping);
    await page.reload();
    await expect(threadButton(page, mainTitle)).toHaveAccessibleDescription(
      FILTER_NOTE,
    );
    await expect(threadButton(page, sideTitle)).toHaveCount(0);
    await openSide(page, term, sideTitle);
    await expectMarked(page, sideTitle, `${THREAD_NOTE}${FILTER_NOTE}`);

    // ツールチップは 1 つだけで、title と二重に出さない
    for (const title of [mainTitle, sideTitle]) {
      await threadButton(page, title).getByText(title, { exact: true }).hover();
      await expect(page.getByRole("tooltip")).toHaveCount(1);
      await expect(page.getByRole("tooltip")).toContainText(FILTER_NOTE);
      await page.mouse.move(700, 5);
      await expect(page.getByRole("tooltip")).toHaveCount(0);
    }
    await expect(
      taskItem(page, task.id).locator('li[title*="表示"]'),
    ).toHaveCount(0);

    await closeSide(page);
    await expect(threadButton(page, sideTitle)).toHaveCount(0);
    await expect(threadButton(page, mainTitle)).toBeVisible();
    await expect(tree(page).locator(MARK)).toHaveCount(0);
  });
}

test("サイドチャットを開いたままタスクの概要へ移ると、印も行も残らない（#1246）", async ({
  page,
}) => {
  const { task, term, sideTitle } = await setup(page, "画面の移動");
  await applyFilter(page);
  await page.reload();
  await openSide(page, term, sideTitle);
  await expectMarked(page, sideTitle, `${THREAD_NOTE}${FILTER_NOTE}`);
  await taskRow(page, task.id)
    .getByRole("button", { name: "画面の移動", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}$`));
  await expect(threadButton(page, sideTitle)).toHaveCount(0);
  await expect(tree(page).locator(MARK)).toHaveCount(0);
});

test("別ウィンドウに出したサイドチャットも印を保つ（#1246）", async ({
  page,
}) => {
  const { term, sideTitle } = await setup(page, "別窓の印");
  await openSide(page, term, sideTitle);
  const popup = await popOut(page);
  await expect(side(popup)).toContainText(sideTitle);
  await expectMarked(page, sideTitle, THREAD_NOTE);
  await returnPopupToOpener(popup);
  await expectMarked(page, sideTitle, THREAD_NOTE);
  await closeSide(page);
  await expect(tree(page).locator(MARK)).toHaveCount(0);
});

test("メインと同じスレッドの分岐をサイドチャットで開いても、印を重ねない（#1246）", async ({
  page,
}) => {
  const { mainTitle, term } = await setup(page, "同じスレッド");
  const answer = page
    .getByRole("region", { name: "メインのチャット" })
    .locator("[data-assistant-message] p")
    .first();
  // 読み込み直後は用語のリンクで回答を描き直し、選択が外れることがあるので、出るまで選び直す
  await expect(
    answer.locator("button[data-wiki-term]", { hasText: term }).first(),
  ).toBeVisible();
  const toolbar = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await expect(async () => {
    await answer.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await expect(toolbar).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const input = side(page).getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("分岐の質問");
  await input.press("Enter");
  await expect(
    side(page).locator("[data-assistant-message]").last(),
  ).toContainText("分岐の質問");
  await expect(threadRow(page, mainTitle)).toContainText("2");
  await expect(tree(page).locator('[aria-current="page"]')).toHaveCount(1);
  await expect(tree(page).locator(MARK)).toHaveCount(0);
});

test("タスクの概要で開いたノートのサイドチャットにも印を付ける（#1246）", async ({
  page,
}) => {
  const task = await post(page, "tasks/create", { name: "概要の印" });
  const chat = await post(page, "chats/create", { taskId: task.id });
  const note = await post(page, "wiki/createScoped", {
    chatId: chat.id,
    title: "概要の印の資料",
    aliases: [],
    body: "資料の本文",
  });
  const title = "概要からの質問";
  const { chatId } = await post(page, "wiki/ask", {
    taskId: task.id,
    pageId: note.id,
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: title }],
    },
  });
  await post(page, "chats/rename", { id: chatId, title });
  await page.goto(`/t/${task.id}#token=e2e-token`);
  await page
    .getByRole("list", { name: "このタスクのノート" })
    .getByRole("button")
    .click();
  await askHistory(page, title);
  const toggle = taskRow(page, task.id).getByRole("button", {
    name: "「概要の印」のスレッド一覧",
  });
  // タスクの概要だけを開いた直後は、スレッド一覧を閉じている
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expectLine(taskRow(page, task.id));
  await toggle.click();
  await expectMarked(page, title, THREAD_NOTE);
  await closeSide(page);
  await expect(tree(page).locator(MARK)).toHaveCount(0);
});

test("別ウィンドウに出したまま別の画面へ移っても、開いている会話だけに印を付ける（#1246）", async ({
  page,
}) => {
  const { task, note, term, mainTitle, sideTitle } = await setup(
    page,
    "裏の別窓",
  );
  const another = `${term} の別の質問`;
  const { chatId } = await post(page, "wiki/ask", {
    taskId: task.id,
    pageId: note.id,
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: another }],
    },
  });
  await post(page, "chats/rename", { id: chatId, title: another });
  await page.reload();
  await expect(threadButton(page, another)).toBeVisible();
  await openSide(page, term, sideTitle);
  const popup = await popOut(page);
  await expect(side(popup)).toContainText(sideTitle);

  // 別のスレッドへ移っても、別ウィンドウの会話の印は残る
  await threadButton(page, another).click();
  await expect(threadButton(page, another)).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expectMarked(page, sideTitle, THREAD_NOTE);
  await expect(tree(page).locator(MARK)).toHaveCount(1);

  // タスクの概要へ移り、別ウィンドウの中で閉じると、印も消える
  await threadButton(page, mainTitle).click();
  await taskRow(page, task.id)
    .getByRole("button", { name: "裏の別窓", exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}$`));
  await expectMarked(page, sideTitle, THREAD_NOTE);
  await side(popup)
    .getByRole("button", { name: "サイドチャットを閉じる" })
    .click();
  await expect(tree(page).locator(MARK)).toHaveCount(0);
});
