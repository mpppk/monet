import { call, openSideProposals, popOutSide } from "./cos-start-menu.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

/** 会話の最初の質問。 */
const markOf = (title: string) => `${title}を頼みます`;

/** CoS と、別々の作業の会話が 2 つあるタスク・1 つだけのタスク・会話の無いタスク。 */
const setup = async (page: Page) => {
  const key = crypto.randomUUID().slice(0, 6);
  const env = await call<{ id: string }>(page, "environments/create", {
    name: `リンク${key}`,
    directories: [process.cwd()],
  });
  const task = async (name: string) =>
    (
      await call<{ id: string }>(page, "tasks/create", {
        name: `${name}${key}`,
        environmentId: env.id,
      })
    ).id;
  const chat = async (taskId: string, title: string) => {
    const { id } = await call<{ id: string }>(page, "chats/create", { taskId });
    await call(page, "chats/rename", { id, title });
    await call(page, "queue/add", {
      chatId: id,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: markOf(title) }],
      },
    });
    return id;
  };
  const many = await task("改善");
  const one = await task("単独");
  const none = await task("未着手");
  const icon = await chat(many, "アイコンの差し替え");
  // あとから作り、更新も新しい会話
  const sound = await chat(many, "通知音の修正");
  const only = await chat(one, "調査");
  const cos = await call<{ id: string }>(page, "environments/openCos", {
    id: env.id,
  });
  await page.setViewportSize({ width: 1500, height: 900 });
  await page.goto(`/c/${cos.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const ask = async (text: string) => {
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill(BODY + text);
    await box.press("Enter");
    await expect(
      main.getByRole("button", { name: "回答をコピー" }).last(),
    ).toBeVisible({ timeout: 10_000 });
    const answer = main.locator("[data-assistant-message]").last();
    return answer.locator("a[data-task-link]");
  };
  return { cos: cos.id, main, ask, many, one, none, icon, sound, only };
};

/** モックの Claude は、このあとの文をそのまま返す。 */
const BODY = "CoSの回答の本文: ";

const sides = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
/** いちばん奥のサイドチャットに、その会話が出ているか。会話は最初の質問で見分ける。 */
const expectSide = (page: Page, title: string) =>
  expect(
    sides(page).last().getByText(markOf(title), { exact: true }),
  ).toBeVisible();
const pathOf = (page: Page) => new URL(page.url()).pathname;
const top = (link: Locator) =>
  link.evaluate((el) => el.getBoundingClientRect().top);

test("CoSの回答の同じタスクへのリンクから、話題ごとの会話をサイドチャットで開き、メインの会話と位置を保つ", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { cos, ask, many, icon } = await setup(page);
  const filler = Array.from({ length: 40 }, (_, i) => `- 項目 ${i}`).join("\n");
  const links = await ask(
    [
      filler,
      `アイコンは[改善](task:${many})で完了しました。`,
      `通知音は[改善](task:${many})で進行中です。`,
      `会話の指定は[改善](task:${many}?chat=${icon})です。`,
      filler,
    ].join("\n\n"),
  );
  await expect(links).toHaveCount(3);
  // 新しいタブで開くときの行き先は、これまでどおりタスクの画面
  for (const link of await links.all())
    await expect(link).toHaveAttribute("href", `/t/${many}`);

  const first = links.nth(0);
  await first.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const before = await top(first);
  await first.click();
  await expectSide(page, "アイコンの差し替え");
  expect(pathOf(page)).toBe(`/c/${cos}`);
  expect(Math.abs((await top(first)) - before)).toBeLessThan(5);
  await page.screenshot({ path: testInfo.outputPath("first.png") });

  await links.nth(1).click();
  await expectSide(page, "通知音の修正");
  await links.nth(2).click();
  await expectSide(page, "アイコンの差し替え");
  expect(pathOf(page)).toBe(`/c/${cos}`);
  expect(Math.abs((await top(first)) - before)).toBeLessThan(5);

  // 修飾キー付きのクリックは、ブラウザに任せる
  const requests: string[] = [];
  page.on("request", (request) => requests.push(request.url()));
  const prevented = await first.evaluate((element) => {
    let result = true;
    window.addEventListener(
      "click",
      (event) => {
        result = event.defaultPrevented;
        event.preventDefault();
      },
      { once: true },
    );
    element.dispatchEvent(
      new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        metaKey: true,
      }),
    );
    return result;
  });
  expect(prevented).toBe(false);
  expect(requests.filter((url) => url.includes("linkTarget"))).toEqual([]);
});

test("会話が1つならその会話を開き、無ければ会話を作らずにタスクの画面を開く", async ({
  page,
}) => {
  const { cos, ask, one, none } = await setup(page);
  const links = await ask(`[単独](task:${one}) と [未着手](task:${none})`);
  await links.nth(0).click();
  await expectSide(page, "調査");
  expect(pathOf(page)).toBe(`/c/${cos}`);
  const count = async () =>
    (await call<unknown[]>(page, "chats/list", {})).length;
  const before = await count();
  await links.nth(1).click();
  await expect(page).toHaveURL(new RegExp(`/t/${none}$`));
  expect(await count()).toBe(before);
});

test("個別の作業を指さないリンクは、会話を開かずにタスクの画面を開く", async ({
  page,
}) => {
  const { cos, ask, many, icon } = await setup(page);
  const links = await ask(
    [
      `[改善](task:${many})は未着手です。`,
      `- アイコン: [会話](task:${many}?chat=${icon})`,
      `- 通知音: [会話](task:${many})`,
    ].join("\n\n"),
  );
  await links.nth(2).click();
  await expectSide(page, "通知音の修正");
  await links.nth(1).click();
  await expectSide(page, "アイコンの差し替え");
  expect(pathOf(page)).toBe(`/c/${cos}`);
  await links.nth(0).click();
  await expect(page).toHaveURL(new RegExp(`/t/${many}$`));
});

for (const place of ["サイドチャット", "別ウィンドウ"])
  test(`${place}のCoSの回答でも、タスクへのリンクから話題の会話を開く`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { cos, main, ask, many } = await setup(page);
    await ask("はじめ");
    const side = await openSideProposals(
      page,
      main,
      `${BODY}アイコンは[改善](task:${many})で完了しました。`,
    );
    const pane =
      place === "別ウィンドウ" ? (await popOutSide(page)).pane : side;
    const link = pane.locator("[data-assistant-message] a[data-task-link]");
    await expect(link).toHaveCount(1, { timeout: 15_000 });
    await link.click();
    await expectSide(page, "アイコンの差し替え");
    expect(pathOf(page)).toBe(`/c/${cos}`);
  });

test("CoS以外の会話のタスクへのリンクは、これまでどおりタスクの画面を開く", async ({
  page,
}) => {
  const { main, ask, only, many, icon } = await setup(page);
  await page.goto(`/c/${only}#token=e2e-token`);
  await main.getByRole("button", { name: "メッセージを追加" }).last().click();
  const links = await ask(`アイコンは[改善](task:${many}?chat=${icon})です`);
  await expect(links).toHaveCount(1);
  await links.click();
  await expect(page).toHaveURL(new RegExp(`/t/${many}$`));
  await expect(sides(page)).toHaveCount(0);
});
