import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import {
  pathForChat,
  pathForTask,
  pathForWiki,
} from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

for (const apiMode of ["Navigation API", "History API"]) {
  test(`[${apiMode}] ヘッダーの戻る・進むは monet の画面とブラウザ履歴に連動する`, async ({
    page,
    baseURL,
  }) => {
    if (apiMode === "History API") {
      await page.addInitScript(() => {
        Object.defineProperty(window, "navigation", { value: undefined });
      });
    }
    const api: RouterClient<Router> = createORPCClient(
      new RPCLink({
        url: `${baseURL}/orpc`,
        headers: { authorization: "Bearer e2e-token" },
      }),
    );
    const task = await api.tasks.create({ name: "履歴の検証" });
    const chat = await api.chats.create({ taskId: task.id });
    await api.chats.rename({ id: chat.id, title: "履歴をたどる会話" });

    const overview = pathForTask(task.id);
    const chatPath = pathForChat(chat.id);
    const wikiPath = pathForWiki(task.id);
    await page.goto(`${overview}#token=e2e-token`);
    const back = page.getByRole("button", { name: "戻る", exact: true });
    const forward = page.getByRole("button", { name: "進む", exact: true });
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
}
