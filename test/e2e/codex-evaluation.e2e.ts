import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

test("Codex のケースを個別・一括で再実行し、回答と判定理由を履歴で開ける（#721）", async ({
  page,
  baseURL,
}, testInfo) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "Codex の評価",
    directories: [process.cwd()],
  });
  const task = await api.tasks.create({
    name: "請求書の確認",
    environmentId: env.id,
  });
  const chat = await api.chats.create({
    taskId: task.id,
    agent: "codex",
    model: "gpt-test",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("見本の請求書の宛先を確認して");
  await composer.press("Enter");
  await main.getByRole("button", { name: "回答のメニュー" }).click();
  await main.getByRole("menuitem", { name: "評価ケースに保存" }).click();
  const editor = page.getByRole("dialog", { name: "評価ケースに保存" });
  await editor
    .getByLabel("名前", { exact: true })
    .fill("Codex の請求書チェック");
  await editor.getByLabel("合格基準").fill("宛先を答える。");
  await expect(editor.getByText(/保存時 .*100,000/)).toBeVisible();
  await expect(editor.getByRole("table")).toHaveCount(0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(main.getByText("評価ケースを保存しました。")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  const list = page.getByRole("main", { name: "評価セット", exact: true });
  await list.getByRole("button", { name: "Codex の請求書チェック" }).click();
  const detail = page.getByRole("region", {
    name: "Codex の請求書チェック",
  });
  await detail.getByRole("spinbutton", { name: "再実行の回数" }).fill("1");
  await detail.getByRole("button", { name: "再実行", exact: true }).click();
  await expect(detail.getByText("1 / 1 件合格", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("spinbutton", { name: "ケースごとの回数" }).fill("2");
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await expect(list.getByText("1 件の再実行を受け付けました。")).toBeVisible();
  await list.getByRole("button", { name: "Codex の請求書チェック" }).click();
  await expect(detail.getByText("2 / 2 件合格", { exact: true })).toBeVisible();
  const first = detail
    .getByRole("list", { name: "実行履歴" })
    .getByRole("listitem")
    .first();
  await first.getByText("再実行 1 ・ 合格", { exact: true }).click();
  await expect(
    first
      .locator("details[open]")
      .getByText("この AI の試行には、まだ質問できません。"),
  ).toBeVisible();
  await expect(
    first
      .locator("details[open]")
      .getByText(
        "Codex で確認しました。サンプル商事の検証用の山田さん宛です。",
      ),
  ).toBeVisible();
  await testInfo.attach("Codex の個別・一括再実行の履歴", {
    body: await detail.screenshot(),
    contentType: "image/png",
  });
  await first
    .locator("details[open]")
    .getByRole("button", { name: "レビューに登録", exact: true })
    .click();
  await expect(first.getByText("レビューに登録済み")).toBeVisible();
  await page
    .getByRole("navigation", { name: "評価", exact: true })
    .getByRole("button", { name: "レビュー" })
    .click();
  const queue = page.getByRole("main", { name: "レビュー" });
  const row = queue.getByRole("button", {
    name: /Codex の請求書チェック.*手動登録/,
  });
  await row.click();
  await queue.getByRole("radio", { name: "不合格" }).check();
  await queue.getByLabel("レビューコメント").fill("根拠を明記してほしい");
  await queue.getByRole("button", { name: "確認済みにする" }).click();
  await expect(queue.getByText("確認済みにしました。")).toBeVisible();
  await page.reload();
  await queue.getByLabel("レビュー状態").selectOption({ label: "確認済み" });
  await expect(row).toContainText("AI 合格");
  await expect(row).toContainText("採点の不一致");
  await row.click();
  await expect(queue.getByLabel("レビューコメント")).toHaveValue(
    "根拠を明記してほしい",
  );
  await queue.getByRole("button", { name: "元の実行結果" }).click();
  await expect(
    page.getByRole("heading", { name: /実行結果 ・/ }),
  ).toBeVisible();
});
