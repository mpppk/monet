import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import {
  pathForChat,
  pathForTask,
  pathForWiki,
} from "../../src/web/lib/route.ts";
import { expect, type Page, test } from "./fixtures.ts";

const apiModes = [
  "Navigation API あり",
  "Navigation API なし",
  "Navigation API が更新されない",
] as const;

/** Navigation API の状態を、ページのスクリプトより先に整える。 */
const setUpNavigation = async (
  page: Page,
  apiMode: (typeof apiModes)[number],
) => {
  if (apiMode === "Navigation API なし") {
    await page.addInitScript(() => {
      Object.defineProperty(window, "navigation", { value: undefined });
    });
  }
  if (apiMode === "Navigation API が更新されない") {
    // macOS 版の WKWebView（nonPersistent）と同じく、読み込んだときの一覧のまま変わらない
    await page.addInitScript(() => {
      const real = window.navigation;
      let loaded:
        | {
            entries: NavigationHistoryEntry[];
            current: NavigationHistoryEntry | null;
          }
        | undefined;
      const snapshot = () => {
        loaded ??= { entries: real.entries(), current: real.currentEntry };
        return loaded;
      };
      const stale = Object.assign(new EventTarget(), {
        entries: () => snapshot().entries,
      });
      Object.defineProperty(stale, "currentEntry", {
        get: () => {
          const { current } = snapshot();
          if (current === null) return null;
          const { key, index, url } = current;
          return { key, index, url };
        },
      });
      Object.defineProperty(window, "navigation", { value: stale });
      window.addEventListener("DOMContentLoaded", snapshot);
    });
  }
};

const createApi = (baseURL: string | undefined): RouterClient<Router> =>
  createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

const buttons = (page: Page) => ({
  back: page.getByRole("button", { name: "戻る", exact: true }),
  forward: page.getByRole("button", { name: "進む", exact: true }),
});

for (const apiMode of apiModes) {
  test(`[${apiMode}] ヘッダーの戻る・進むは monet の画面とブラウザ履歴に連動する`, async ({
    page,
    baseURL,
  }) => {
    await setUpNavigation(page, apiMode);
    const api = createApi(baseURL);
    const task = await api.tasks.create({ name: "履歴の検証" });
    const chat = await api.chats.create({ taskId: task.id });
    await api.chats.rename({ id: chat.id, title: "履歴をたどる会話" });

    const overview = pathForTask(task.id);
    const chatPath = pathForChat(chat.id);
    const wikiPath = pathForWiki(task.id);
    await page.goto(`${overview}#token=e2e-token`);
    const { back, forward } = buttons(page);
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();
    await page.getByRole("button", { name: "サイドバーを閉じる" }).click();

    await page
      .getByRole("main")
      .getByRole("button", { name: /履歴をたどる会話/ })
      .click();
    await expect(page).toHaveURL(`${baseURL}${chatPath}`);
    await expect(back).toBeEnabled();
    await expect(forward).toBeDisabled();

    await back.click();
    await expect(page).toHaveURL(`${baseURL}${overview}`);
    await expect(back).toBeDisabled();
    await expect(forward).toBeEnabled();

    await page.reload();
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect(page).toHaveURL(`${baseURL}${chatPath}`);
    await page.goBack();
    await expect(page).toHaveURL(`${baseURL}${overview}`);
    await expect(forward).toBeEnabled();
    await page.goForward();
    await expect(page).toHaveURL(`${baseURL}${chatPath}`);
    await expect(forward).toBeDisabled();

    await page.goBack();
    await page
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(`${baseURL}${wikiPath}`);
    await expect(forward).toBeDisabled();
    await page.reload();
    await expect(back).toBeEnabled();
    await back.click();
    await expect(page).toHaveURL(`${baseURL}${overview}`);
    await expect(forward).toBeEnabled();
  });

  test(`[${apiMode}] 連打・ハッシュだけの移動でも行き過ぎず、monet の外に出ない`, async ({
    page,
    baseURL,
  }) => {
    await setUpNavigation(page, apiMode);
    const api = createApi(baseURL);
    const task = await api.tasks.create({ name: "外に出ない検証" });
    const overview = pathForTask(task.id);
    const wikiPath = pathForWiki(task.id);
    const { back, forward } = buttons(page);

    const outside = "data:text/html,<title>outside</title>";
    await page.goto(outside);
    await page.goto(`${overview}#token=e2e-token`);
    await expect(back).toBeDisabled();
    await page
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(`${baseURL}${wikiPath}`);
    await expect(back).toBeEnabled();

    // 同じ画面のハッシュだけが違う履歴は、飛ばす
    await page.evaluate(() => {
      window.location.hash = "section";
    });
    await expect(page).toHaveURL(`${baseURL}${wikiPath}#section`);
    await expect(forward).toBeDisabled();
    await back.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
      button.click();
    });
    await expect(page).toHaveURL(`${baseURL}${overview}`);
    await expect(back).toBeDisabled();
    await forward.evaluate((button: HTMLButtonElement) => {
      button.click();
      button.click();
    });
    await expect(page).toHaveURL(`${baseURL}${wikiPath}`);
    await expect(back).toBeEnabled();
    await expect(forward).toBeDisabled();

    // ハッシュ付きの履歴にいても、同じ画面の履歴は「進む」の行き先にしない
    await page.goForward();
    await expect(page).toHaveURL(`${baseURL}${wikiPath}#section`);
    await back.click();
    await expect(page).toHaveURL(`${baseURL}${overview}`);

    // 先の履歴が外のページに置き換わったら、「進む」では移動しない
    await page.goto(outside);
    await page.goBack();
    await expect(page).toHaveURL(`${baseURL}${overview}`);
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();
  });

  test(`[${apiMode}] 起動時に復元した画面からも戻る・進むをたどれる`, async ({
    page,
    baseURL,
  }) => {
    await setUpNavigation(page, apiMode);
    const api = createApi(baseURL);
    const task = await api.tasks.create({ name: "復元の検証" });
    const { back, forward } = buttons(page);

    await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
    const wiki = page.getByRole("button", { name: "Wiki を開く", exact: true });
    await expect(wiki).toBeVisible();
    await page.goto("/");
    await expect(page).toHaveURL(/\/[ct]\/[^/]+$/);
    const restored = page.url();
    await page
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(/\/wiki$/);
    await back.click();
    await expect(page).toHaveURL(restored);
    await expect(forward).toBeEnabled();
    await page.reload();
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect(page).toHaveURL(/\/wiki$/);
    await expect(forward).toBeDisabled();
  });
}

test("URL を開き直して移った画面からも、前の画面に戻れる", async ({
  page,
  baseURL,
}) => {
  const api = createApi(baseURL);
  const task = await api.tasks.create({ name: "開き直しの検証" });
  const overview = pathForTask(task.id);
  const { back, forward } = buttons(page);
  await page.goto(`${overview}#token=e2e-token`);
  await page.getByRole("button", { name: "Wiki を開く", exact: true }).click();
  await expect(back).toBeEnabled();
  await page.goto("/tasks");
  await expect(back).toBeEnabled();
  await back.click();
  await expect(page).toHaveURL(`${baseURL}${pathForWiki(task.id)}`);
  await expect(forward).toBeEnabled();
  await back.click();
  await expect(page).toHaveURL(`${baseURL}${overview}`);
  await expect(back).toBeDisabled();
  await forward.click();
  await forward.click();
  await expect(page).toHaveURL(`${baseURL}/tasks`);
  await expect(forward).toBeDisabled();
});

test("未保存の関係図から離れるのをやめても、戻る・進むの行き先がずれない", async ({
  page,
  baseURL,
}) => {
  const api = createApi(baseURL);
  const task = await api.tasks.create({ name: "関係図の履歴" });
  const first = await api.wiki.create({
    taskId: task.id,
    title: "目標メモ",
    body: "登録率30%",
    aliases: [],
  });
  const second = await api.wiki.create({
    taskId: task.id,
    title: "施策メモ",
    body: "登録フロー改善",
    aliases: [],
  });
  const overview = pathForTask(task.id);
  const notePath = pathForWiki(task.id, first.id);
  const { back, forward } = buttons(page);
  await page.goto(`${overview}#token=e2e-token`);
  await page.getByRole("button", { name: "Wiki を開く", exact: true }).click();
  await page.getByRole("button", { name: "目標メモ", exact: true }).click();
  await expect(page).toHaveURL(`${baseURL}${notePath}`);

  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("combobox", { name: "コマンドを検索" });
  await search.fill("関係図");
  await page.getByRole("option", { name: /ノートの関係図を開く/ }).click();
  const graph = page.getByRole("region", { name: "ノートの関係図" });
  await graph.getByRole("checkbox", { name: second.title }).check();
  await graph.getByRole("button", { name: "関係図を生成" }).click();
  await graph.getByRole("button", { name: "登録率30%", exact: true }).click();
  const nodeName = graph.getByRole("textbox", { name: "要素の名前" });
  await nodeName.fill("登録率40%");

  // 移動をやめると、同じノートの履歴を足し直す
  page.once("dialog", (dialog) => dialog.dismiss());
  await page.evaluate(() => window.history.back());
  await expect(page).toHaveURL(new RegExp(`${notePath}(\\?graph=.*)?$`));
  await expect(nodeName).toHaveValue("登録率40%");
  await graph.getByRole("button", { name: "図を保存" }).click();
  await graph.getByRole("button", { name: "関係図を閉じる" }).click();
  await expect(forward).toBeDisabled();
  await back.click();
  await expect(page).toHaveURL(`${baseURL}${pathForWiki(task.id)}`);
  await back.click();
  await expect(page).toHaveURL(`${baseURL}${overview}`);
  await expect(back).toBeDisabled();
  await forward.click();
  await forward.click();
  await expect(page).toHaveURL(new RegExp(`${notePath}$`));
  await expect(forward).toBeDisabled();
});
