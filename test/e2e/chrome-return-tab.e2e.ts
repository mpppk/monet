import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTaskReturnTab } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("Chrome の戻るタブは新しいタブでも認証を引き継ぎ、タイトルに「monet に戻る — タスク名」を表示する（#565）", async ({
  page,
  context,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "ブラウザ操作の確認" });
  const chat = await api.chats.create({ taskId: task.id });
  await api.chats.rename({ id: chat.id, title: "Chrome 操作スレッド" });

  // 1 つ目のタブで起動時トークン認証を済ませる（HttpOnly セッション Cookie が設定される）
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  // 2 つ目のタブ（sessionStorage が空・#token なし）で戻るタブ URL を開く
  const returnPage = await context.newPage();
  const returnPath = pathForTaskReturnTab(task.id);
  await returnPage.goto(returnPath);
  await expect(
    returnPage.getByRole("heading", { name: "ブラウザ操作の確認" }),
  ).toBeVisible();
  await expect(returnPage).toHaveTitle("monet に戻る — ブラウザ操作の確認");

  // そのタブ内でスレッドへ移動すると通常のタイトルに戻り、ブラウザの「戻る」で再び戻るタブのタイトルになる
  await returnPage
    .getByRole("main")
    .getByRole("button", { name: /Chrome 操作スレッド/ })
    .click();
  await expect(returnPage).toHaveURL(`${baseURL}${pathForChat(chat.id)}`);
  await expect(returnPage).toHaveTitle("monet");

  await returnPage.goBack();
  await expect(returnPage).toHaveURL(`${baseURL}${returnPath}`);
  await expect(returnPage).toHaveTitle("monet に戻る — ブラウザ操作の確認");
});
