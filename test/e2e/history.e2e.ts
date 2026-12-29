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
    // macOS 版の WKWebView（nonPersistent）と同じく、読み込んだときの一覧のまま変わらず、
    // 前の文書が pushState で足した履歴も入らない
    await page.addInitScript(() => {
      const real = window.navigation;
      const KEY = "e2e:loaded-entries";
      let loaded: { key: string; index: number; url: string | null }[] = [];
      let current: string | undefined;
      const snapshot = () => {
        if (current !== undefined) return;
        current = real.currentEntry?.key ?? "";
        const keys: string[] = JSON.parse(sessionStorage.getItem(KEY) ?? "[]");
        keys.push(current);
        sessionStorage.setItem(KEY, JSON.stringify(keys));
        loaded = real
          .entries()
          .filter(({ key }) => keys.includes(key))
          .map(({ key, url }, index) => ({ key, url, index }));
      };
      // ページ内で戻る・進むと一覧が空になり、次の文書では現在の 1 件だけになる
      window.addEventListener("popstate", () => {
        sessionStorage.setItem(KEY, "[]");
      });
      const stale = new EventTarget();
      Object.defineProperty(stale, "entries", {
        value: () => {
          snapshot();
          return loaded;
        },
      });
      Object.defineProperty(stale, "currentEntry", {
        get: () => {
          snapshot();
          return loaded.find(({ key }) => key === current) ?? null;
        },
      });
      Object.defineProperty(window, "navigation", { value: stale });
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

/** 回答の中の会話へのリンクと同じく、同じタブで読み込み直す。 */
const followLink = async (page: Page, url: string) => {
  await Promise.all([
    page.waitForEvent("load"),
    page.evaluate((href) => {
      const link = document.createElement("a");
      link.href = href;
      document.body.append(link);
      link.click();
    }, url),
  ]);
};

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

for (const apiMode of [
  "Navigation API あり",
  "Navigation API が更新されない",
] as const) {
  test(`[${apiMode}] ページの読み込みを伴う移動の後も、前後の画面をたどれる`, async ({
    page,
    baseURL,
  }) => {
    await setUpNavigation(page, apiMode);
    const api = createApi(baseURL);
    const task = await api.tasks.create({ name: "読み込みの検証" });
    const overview = `${baseURL}${pathForTask(task.id)}`;
    const wikiPath = `${baseURL}${pathForWiki(task.id)}`;
    const { back, forward } = buttons(page);
    await page.goto(`${overview}#token=e2e-token`);
    await page
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(wikiPath);

    await followLink(page, overview);
    await expect(back).toBeEnabled();
    await expect(forward).toBeDisabled();
    await page.reload();
    await back.click();
    await expect(page).toHaveURL(wikiPath);
    await expect(forward).toBeEnabled();
    await back.click();
    await expect(page).toHaveURL(overview);
    await expect(back).toBeDisabled();
    await forward.click();
    await expect(page).toHaveURL(wikiPath);
    await expect(forward).toBeEnabled();
    await forward.click();
    await expect(page).toHaveURL(overview);
    await expect(forward).toBeDisabled();
    await expect(back).toBeEnabled();
  });

  test(`[${apiMode}] 戻った後にページを読み込んでも、前の画面に戻れる`, async ({
    page,
    baseURL,
  }) => {
    await setUpNavigation(page, apiMode);
    const api = createApi(baseURL);
    const task = await api.tasks.create({ name: "戻った後の検証" });
    const chat = await api.chats.create({ taskId: task.id });
    const overview = `${baseURL}${pathForTask(task.id)}`;
    const wikiPath = `${baseURL}${pathForWiki(task.id)}`;
    const { back, forward } = buttons(page);
    await page.goto(`${overview}#token=e2e-token`);
    const wiki = page.getByRole("button", { name: "Wiki を開く", exact: true });
    await wiki.click();
    await expect(page).toHaveURL(wikiPath);
    await back.click();
    await expect(page).toHaveURL(overview);

    await followLink(page, pathForChat(chat.id));
    await expect(back).toBeEnabled();
    await expect(forward).toBeDisabled();
    await back.click();
    await expect(page).toHaveURL(overview);
    await expect(back).toBeDisabled();
    await expect(forward).toBeEnabled();

    // クエリだけが違う URL は、同じ画面だが履歴は増える
    await followLink(page, `${overview}?q=1`);
    await expect(back).toBeDisabled();
    await expect(forward).toBeDisabled();

    // ハッシュ付きの画面から同じ画面を読み込んでも、履歴は増える
    await page
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(wikiPath);
    await page.evaluate(() => {
      window.location.hash = "section";
    });
    await followLink(page, wikiPath);
    await back.click();
    await expect(page).toHaveURL(`${overview}?q=1`);
  });
}
