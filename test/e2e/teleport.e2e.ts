import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

test("コマンドパレットからクラウドセッションを取り込み、以前の履歴を表示する", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const environment = await api.environments.create({
    name: "取り込み先",
    directories: ["/tmp"],
  });
  await page.goto(`${baseURL}/#token=e2e-token`);
  // load イベントの時点では React の初回描画・ショートカット登録前の場合がある。
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await page.getByRole("combobox").fill("クラウドセッション");
  await page
    .getByText("Claudeのクラウドセッションを取り込む", { exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Claudeのクラウドセッションを取り込む",
  });
  await dialog.getByLabel("取り込み先の環境").selectOption(environment.id);
  await dialog
    .getByLabel("クラウドセッションのURLまたはID")
    .fill("session_fixture");
  await dialog.getByLabel("最初の質問").fill("続けて確認");
  await dialog.getByRole("button", { name: "取り込んで質問する" }).click();
  await expect(dialog).toBeHidden();
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(
    main.getByText("クラウド側の質問", { exact: true }),
  ).toBeVisible();
  await main.getByRole("button", { name: "回答を開く", exact: true }).click();
  await expect(
    main.getByText("クラウド側の回答", { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByText("了解: 続けて確認", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    main.getByText("クラウド側の質問", { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByText("了解: 続けて確認", { exact: true }),
  ).toBeVisible();
});

test("初回描画が遅れても、画面準備後の最初のパレットショートカットを受け付ける（#1072）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    // React scheduler の MessageChannel だけを最初の描画が始まるまで保留する。
    const post = MessagePort.prototype.postMessage;
    const pending: (() => void)[] = [];
    let blocked = true;
    MessagePort.prototype.postMessage = function (message, transfer) {
      const send = () => Reflect.apply(post, this, [message, transfer]);
      if (blocked) pending.push(send);
      else send();
    };
    Object.assign(window, {
      releaseReact: () => {
        blocked = false;
        for (const send of pending) send();
      },
    });
  });
  await page.goto("/#token=e2e-token");
  // load が終わっても React のUIがまだ存在しない状態を確認する。
  await expect(page.locator("main")).toHaveCount(0);
  await page.evaluate(() =>
    (window as unknown as { releaseReact: () => void }).releaseReact(),
  );
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(
    page.getByRole("combobox", { name: "コマンドを検索" }),
  ).toBeVisible();
});
