import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

const shortcut = process.platform === "darwin" ? "Meta+k" : "Control+k";

test("コマンドパレットから直近開いたスレッドの履歴を新しい順で開き、絞り込み・リロード維持・削除除外が動く（#789）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

  const taskA = await api.tasks.create({ name: "認証まわりの改善" });
  const taskB = await api.tasks.create({ name: "検索性能の計測" });
  const chat1 = await api.chats.create({ taskId: taskA.id });
  await api.chats.rename({ id: chat1.id, title: "トークン検証の調査" });
  const chat2 = await api.chats.create({ taskId: taskB.id });
  await api.chats.rename({ id: chat2.id, title: "インデックス設計" });
  const chat3 = await api.chats.create({});
  await api.chats.rename({ id: chat3.id, title: "雑談メモ" });

  // 履歴が空の状態でタスク概要を開くと、全スレッドを名前で検索できる
  await page.goto(`${pathForTask(taskA.id)}#token=e2e-token`);
  await expect(page.getByRole("heading", { name: taskA.name })).toBeVisible();
  await page.keyboard.press(shortcut);
  const dialog = page.getByRole("dialog", { name: "コマンドパレット" });
  const recentCmd = dialog.getByRole("option", { name: /スレッドへ移動/ });
  await recentCmd.click();
  await expect(dialog.getByRole("option")).toHaveCount(0);
  await dialog.getByRole("combobox").fill(taskB.name);
  await expect(dialog.getByRole("option")).toContainText("インデックス設計");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // chat1 → chat2 → chat3 → chat1 の順で開く（重複排除され chat1, chat3, chat2 の順になる）
  for (const chat of [chat1, chat2, chat3, chat1]) {
    await page.goto(pathForChat(chat.id));
    await expect(
      page.getByRole("region", { name: "メインのチャット" }),
    ).toBeVisible();
  }

  // リロードしても履歴が維持される
  await page.reload();
  await expect(
    page.getByRole("region", { name: "メインのチャット" }),
  ).toBeVisible();

  await page.keyboard.press(shortcut);
  await expect(dialog).toBeVisible();
  const input = dialog.getByRole("combobox");
  await input.fill("直近開いた");
  await input.press("Enter");

  const options = dialog.getByRole("option");
  await expect(options).toHaveCount(3);
  await expect(options.nth(0)).toContainText("トークン検証の調査");
  await expect(options.nth(0)).toContainText("表示中");
  await expect(options.nth(1)).toContainText("雑談メモ");
  await expect(options.nth(1)).toContainText("未所属");
  await expect(options.nth(2)).toContainText("インデックス設計");
  await expect(options.nth(2)).toContainText(taskB.name);

  // Backspace で 1 段目に戻れる
  await input.press("Backspace");
  await expect(
    dialog.getByRole("option", { name: /スレッドへ移動/ }),
  ).toBeVisible();

  // 再度 2 段目を開いて所属タスク名で絞り込み、Enter で移動
  await dialog.getByRole("option", { name: /スレッドへ移動/ }).click();
  await input.fill(taskB.name);
  await expect(options).toHaveCount(1);
  await expect(options.first()).toContainText("インデックス設計");
  await input.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${pathForChat(chat2.id)}$`));

  const quick = process.platform === "darwin" ? "Meta+p" : "Control+p";
  await page.keyboard.press(quick);
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press(quick);
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await input.press("Escape");
  await page.keyboard.press(quick);
  await input.press("Enter");
  await expect(page).toHaveURL(new RegExp(`${pathForChat(chat1.id)}$`));

  // chat3 を削除すると履歴から除外される
  await api.chats.delete({ id: chat3.id });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "メインのチャット" }),
  ).toBeVisible();
  await page.keyboard.press(shortcut);
  await dialog.getByRole("option", { name: /スレッドへ移動/ }).click();
  await expect(dialog.getByRole("option")).toHaveCount(2);
  await expect(dialog.getByText("雑談メモ")).toHaveCount(0);
});
