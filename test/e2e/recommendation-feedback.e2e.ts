import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("タスク概要・スレッド画面の推奨アクションごとにフィードバックを送信でき、失敗時の再試行や再生成後の振り返りができる（#611・#612）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "フィードバック検証タスク" });
  await api.tasks.updateProgress({
    id: task.id,
    progressNote: "不具合の報告を受け取った",
  });

  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const section = page.getByRole("region", { name: "推奨アクション" });
  await expect(section).toBeVisible();
  const feedbackBtn = section
    .getByRole("button", { name: /にフィードバックを送る$/ })
    .first();
  await expect(feedbackBtn).toBeVisible();

  // 1. 実行前でもフィードバックダイアログを開け、保存失敗時は入力内容を保持したまま再試行できる
  await feedbackBtn.click();
  const dialog = page.getByRole("dialog", {
    name: "推奨アクションへのフィードバック",
  });
  await expect(dialog).toBeVisible();
  const textarea = dialog.getByRole("textbox", {
    name: "どう提案してほしかったですか？",
  });
  const taskComment =
    "修正を始める前に、まず原因を切り分ける調査を提案してほしかった";
  await textarea.fill(taskComment);

  await page.route("**/orpc/recommendationFeedback/submit**", (route) =>
    route.fulfill({ status: 500, body: JSON.stringify({ message: "boom" }) }),
  );
  await dialog.getByRole("button", { name: "送信", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText(
    "フィードバックを保存できませんでした",
  );
  // 入力内容は保持されたまま
  await expect(textarea).toHaveValue(taskComment);

  // 再試行して成功する
  await page.unroute("**/orpc/recommendationFeedback/submit**");
  await dialog.getByRole("button", { name: "送信", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(section.getByRole("status")).toContainText(
    "フィードバックを保存しました",
  );

  // 2. 候補を再生成して画面を開き直した後も、元の提案・送信日時・モデル・プロンプト版を確認できる
  await api.tasks.updateProgress({
    id: task.id,
    progressNote: "原因ログを取得した（再生成の材料）",
  });
  await page.reload();
  await expect(section).toBeVisible();
  await section.getByRole("button", { name: /フィードバック一覧/ }).click();
  const reviewDialog = page.getByRole("dialog", {
    name: "推奨アクションのフィードバック",
  });
  await expect(reviewDialog).toBeVisible();
  await expect(reviewDialog).toContainText(taskComment);
  await expect(reviewDialog).toContainText("フィードバック検証タスク");
  await expect(reviewDialog).toContainText("モデル:");
  await expect(reviewDialog).toContainText("プロンプト版:");
  await reviewDialog
    .getByRole("button", { name: "閉じる", exact: true })
    .click();

  // 3. スレッド画面の推奨アクションからも実行前にフィードバックを送信でき、サイドバーからまとめて振り返れる
  const chat = await api.chats.create({ taskId: task.id });
  await api.chats.rename({ id: chat.id, title: "調査スレッド" });
  await page.goto(`/c/${encodeURIComponent(chat.id)}#token=e2e-token`);
  await page
    .getByRole("textbox", { name: "メッセージ" })
    .fill("状況を整理して");
  await page.getByRole("button", { name: "送信", exact: true }).click();

  const threadSection = page.getByRole("region", { name: "推奨アクション" });
  const threadFeedbackBtn = threadSection
    .getByRole("button", { name: /にフィードバックを送る$/ })
    .first();
  await expect(threadFeedbackBtn).toBeVisible({ timeout: 15_000 });
  await threadFeedbackBtn.click();
  await expect(dialog).toBeVisible();
  const threadComment = "再現手順の確認を最優先で提案してほしかった";
  await dialog
    .getByRole("textbox", { name: "どう提案してほしかったですか？" })
    .fill(threadComment);
  await dialog.getByRole("button", { name: "送信", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(threadSection.getByRole("status")).toContainText(
    "フィードバックを保存しました",
  );

  // リロード後、サイドバーメニューから両方のフィードバックを振り返れる
  await page.reload();
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "推奨アクションのフィードバック" })
    .click();
  await expect(reviewDialog).toBeVisible();
  await expect(reviewDialog).toContainText(taskComment);
  await expect(reviewDialog).toContainText(threadComment);
  await expect(reviewDialog).toContainText("調査スレッド");
});
