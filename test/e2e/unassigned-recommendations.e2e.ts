import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("未所属スレッドで移動候補（単数・複数・0件）と通常の推奨アクションが共存し、実行・サイド実行・入力欄挿入・フィードバック・タスク移動後の切替が動く（#786）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

  // 1. 移動候補 0 件の未所属スレッドでも通常の推奨アクションが表示される
  const soloChat = await api.chats.create({});
  await page.goto(`${pathForChat(soloChat.id)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("単独の未所属スレッドで相談");
  await input.press("Enter");
  await expect(
    main.getByText("了解: 単独の未所属スレッドで相談", { exact: true }),
  ).toBeVisible();
  const section = main.getByRole("region", { name: "推奨アクション" });
  await expect(section).toContainText("会話 の続きを進める", {
    timeout: 10_000,
  });
  await expect(section.getByRole("button", { name: /に移動/ })).toHaveCount(0);

  // 2. 複数タスクに一致する未所属スレッド: 先頭 1 件の移動＋「移動先を選ぶ」＋通常の推奨アクションが共存
  const task1 = await api.tasks.create({ name: "移行計画A" });
  const task2 = await api.tasks.create({ name: "移行手順B" });
  const multiChat = await api.chats.create({});
  await page.goto(pathForChat(multiChat.id));
  await input.fill("移行計画Aと移行手順Bの進め方を整理して");
  await input.press("Enter");
  await expect(
    main.getByText("了解: 移行計画Aと移行手順Bの進め方を整理して", {
      exact: true,
    }),
  ).toBeVisible();

  await expect(
    section.getByRole("button", { name: /に移動（スレッド全体）/ }),
  ).toHaveCount(1, { timeout: 10_000 });
  await expect(
    section.getByRole("button", { name: "移動先を選ぶ" }),
  ).toBeVisible();
  await expect(section).toContainText("会話 の続きを進める", {
    timeout: 10_000,
  });
  await expect(section).toContainText("会話 の結果を検証する");

  // 通常の推奨アクションで「入力欄に入れる」
  await section
    .getByRole("button", { name: "「会話 の続きを進める」の実行方法" })
    .click();
  await page.getByRole("menuitem", { name: "入力欄に入れる" }).click();
  await expect(input).toHaveValue(/続きの依頼:/);
  await input.fill("");

  // 通常の推奨アクションで「フィードバックを送る」
  await section
    .getByRole("button", {
      name: "「会話 の続きを進める」にフィードバックを送る",
    })
    .click();
  const fbDialog = page.getByRole("dialog", { name: /フィードバック/ });
  await expect(fbDialog).toBeVisible();
  await fbDialog
    .getByRole("textbox", { name: "どう提案してほしかったですか？" })
    .fill("未所属スレッドでも役立つ候補だった");
  await fbDialog.getByRole("button", { name: "送信", exact: true }).click();
  await expect(fbDialog).toHaveCount(0);
  await expect(section.getByRole("status")).toContainText(
    "フィードバックを保存しました",
  );

  // 通常の推奨アクションで「サイドチャットで実行」
  await section
    .getByRole("button", { name: "「会話 の結果を検証する」の実行方法" })
    .click();
  await page.getByRole("menuitem", { name: "サイドチャットで実行" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(side).toContainText("了解: 続きの検証: 会話 の結果を確かめて", {
    timeout: 10_000,
  });

  // 通常の推奨アクションで「実行」
  await section
    .getByRole("button", { name: "「会話 の続きを進める」を実行" })
    .click();
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*続きの依頼:/,
    { timeout: 10_000 },
  );

  // タスクへ移動したあとは移動候補が消え、所属タスクの情報を含む通常アクションに切り替わる
  await expect(
    section.getByRole("button", { name: /に移動（スレッド全体）/ }),
  ).toBeVisible({ timeout: 10_000 });
  await section.getByRole("button", { name: "移動先を選ぶ" }).click();
  await page.getByRole("menuitem", { name: `「${task1.name}」に移動` }).click();
  await expect(
    section.getByRole("button", { name: /に移動（スレッド全体）/ }),
  ).toHaveCount(0);
  await expect(section).toContainText(`${task1.name} の続きを進める`, {
    timeout: 10_000,
  });
  void task2;
});
