import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Page } from "@playwright/test";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import type { SessionWikiNote } from "../../src/wiki/usage.ts";
import { expect, test } from "./fixtures.ts";

const setup = async (page: Page, baseURL: string | undefined) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  /** 会話ごとの「この会話で使った Wiki ノート」。回答を重ねずに件数を作る。 */
  const usage = new Map<string, SessionWikiNote[]>();
  await page.route("**/orpc/chats/get", async (route) => {
    const { json } = route.request().postDataJSON();
    const response = await route.fetch();
    const body = await response.json();
    if (json.includeWikiUsage === true)
      body.json.wikiUsage = usage.get(json.id) ?? [];
    await route.fulfill({ response, json: body });
  });
  const createChat = async (
    name: string,
    counts: { links: number; notes: number },
  ) => {
    const task = await api.tasks.create({ name });
    for (let i = 1; i <= counts.links; i++) {
      await api.links.create({
        taskId: task.id,
        url: `https://example.com/${encodeURIComponent(name)}/${i}`,
        label: `資料${i}`,
      });
    }
    const notes: SessionWikiNote[] = [];
    for (let i = 1; i <= counts.notes; i++) {
      const title = `${name}のノート${i}`;
      const note = await api.wiki.create({
        taskId: task.id,
        title,
        aliases: [],
        body: `${title}の本文です。`,
      });
      notes.push({ id: note.id, title, kinds: ["read"] });
    }
    const chat = await api.chats.create({ taskId: task.id });
    usage.set(chat.id, notes);
    return { task, chat };
  };
  const details = page.getByRole("complementary", { name: "セッション詳細" });
  return {
    api,
    createChat,
    details,
    toggle: page.getByRole("button", { name: "セッション詳細", exact: true }),
    links: details.getByRole("list", { name: "関連リンク" }).getByRole("link"),
    notes: details
      .getByRole("list", { name: "この会話で使った Wiki ノート" })
      .getByRole("button"),
    more: details.getByRole("button", { name: "もっと見る", exact: true }),
  };
};

const shot = async (page: Page, name: string) => {
  const dir = process.env.MONET_REFERENCES_SCREENSHOT_DIR;
  if (dir) await page.screenshot({ path: `${dir}/${name}.png` });
};

for (const { total, links, notes, steps } of [
  { total: 0, links: 0, notes: 0, steps: [[0, 0]] },
  { total: 3, links: 2, notes: 1, steps: [[2, 1]] },
  { total: 5, links: 2, notes: 3, steps: [[2, 3]] },
  {
    total: 6,
    links: 3,
    notes: 3,
    steps: [
      [3, 2],
      [3, 3],
    ],
  },
  {
    total: 12,
    links: 7,
    notes: 5,
    steps: [
      [5, 0],
      [7, 3],
      [7, 5],
    ],
  },
  {
    total: 12,
    links: 0,
    notes: 12,
    steps: [
      [0, 5],
      [0, 10],
      [0, 12],
    ],
  },
]) {
  test(`セッション詳細の参照 ${total} 件（リンク ${links}・ノート ${notes}）を 5 件ずつ表示する`, async ({
    page,
    baseURL,
  }) => {
    const ui = await setup(page, baseURL);
    const { chat } = await ui.createChat("参照", { links, notes });
    await page.goto(`${pathForChat(chat.id)}#token=e2e-token`);
    await ui.toggle.click();
    for (const [index, [linkCount = 0, noteCount = 0]] of steps.entries()) {
      if (index > 0) await ui.more.click();
      await expect(ui.links).toHaveText(
        Array.from({ length: linkCount }, (_, i) => `資料${i + 1}`),
      );
      await expect(ui.notes).toHaveText(
        Array.from({ length: noteCount }, (_, i) => `参照のノート${i + 1}`),
      );
      await expect(ui.more).toHaveCount(index < steps.length - 1 ? 1 : 0);
      // ノートがまだ出ていないだけのときに「まだありません」と出さない
      await expect(ui.details.getByText("まだありません。")).toHaveCount(
        notes === 0 ? 1 : 0,
      );
      await ui.details
        .getByRole("heading", { name: "タスク・参照" })
        .evaluate((element) => element.scrollIntoView());
      await shot(page, `${links}-${notes}-step${index}`);
    }
  });
}

test("追加で表示した参照を開け、URL パターンで畳むリンクは件数に含めない", async ({
  page,
  baseURL,
}) => {
  const ui = await setup(page, baseURL);
  await ui.api.preferences.setRelatedLinkPatterns({
    patterns: ["https://fold.example.com/*"],
  });
  const { task, chat } = await ui.createChat("参照", { links: 6, notes: 2 });
  await ui.api.links.create({
    taskId: task.id,
    url: "https://fold.example.com/log",
    label: "自動ログ",
  });
  await page.goto(`${pathForChat(chat.id)}#token=e2e-token`);
  await ui.toggle.click();
  await expect(ui.details.getByText("他1件", { exact: true })).toBeVisible();
  await ui.more.click();
  await expect(ui.more).toHaveCount(0);
  const sixth = ui.details.getByRole("link", { name: "資料6" });
  await expect(sixth).toBeVisible();
  await expect(ui.details.getByRole("link", { name: "自動ログ" })).toBeHidden();

  await page
    .context()
    .route("https://example.com/**", (route) =>
      route.fulfill({ body: "Docs" }),
    );
  const popup = page.waitForEvent("popup");
  await sixth.click();
  const tab = await popup;
  await expect(tab).toHaveURL(/\/6$/);
  await tab.close();

  await ui.notes.last().click();
  await expect(
    page.getByRole("complementary", { name: "ノート" }),
  ).toContainText("参照のノート2の本文です。");
});

test("別のセッションに切り替えて戻ると、参照は初期件数に戻る", async ({
  page,
  baseURL,
}) => {
  const ui = await setup(page, baseURL);
  const a = await ui.createChat("甲", { links: 0, notes: 12 });
  const b = await ui.createChat("乙", { links: 0, notes: 6 });
  await page.goto(`${pathForChat(a.chat.id)}#token=e2e-token`);
  await ui.toggle.click();
  await ui.more.click();
  await expect(ui.notes).toHaveCount(10);

  // 再読み込みせずに会話を切り替える（戻る・進むと同じ経路）。切り替えると詳細は閉じる
  const go = (id: string) =>
    page.evaluate((path) => {
      history.pushState(null, "", path);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }, pathForChat(id));
  await go(b.chat.id);
  await expect(page).toHaveURL(new RegExp(`${b.chat.id}$`));
  await expect(ui.details).toHaveCount(0);
  await ui.toggle.click();
  await expect(ui.notes.first()).toHaveText("乙のノート1");
  await expect(ui.notes).toHaveCount(5);
  await go(a.chat.id);
  await expect(page).toHaveURL(new RegExp(`${a.chat.id}$`));
  await expect(ui.details).toHaveCount(0);
  await ui.toggle.click();
  await expect(ui.notes.first()).toHaveText("甲のノート1");
  await expect(ui.notes).toHaveCount(5);
  await expect(ui.more).toBeVisible();
});
