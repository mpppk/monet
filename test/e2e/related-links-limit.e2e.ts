import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("タスク概要とセッション詳細の関連リンクは初期表示最大5件とし、残りを「他N件」で開閉できる（#784）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

  await api.preferences.setRelatedLinkPatterns({
    patterns: ["https://fold.example.com/*"],
  });

  const task = await api.tasks.create({ name: "関連リンク件数上限の確認" });
  const created = [];
  for (let i = 1; i <= 6; i++) {
    created.push(
      await api.links.create({
        taskId: task.id,
        url: `https://example.com/doc-${i}`,
        label: `資料${i}`,
      }),
    );
  }
  const foldedByPattern = await api.links.create({
    taskId: task.id,
    url: "https://fold.example.com/log-1",
    label: "自動ログ1",
  });
  // 資料6をピン留めして先頭へ移す
  const sixth = created[5];
  if (sixth === undefined) throw new Error("資料6が作成されていません");
  await api.links.setPinned({ id: sixth.id, pinned: true });

  const chat = await api.chats.create({ taskId: task.id });

  // 1. タスク概要
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const overviewList = page.getByRole("list", { name: "関連リンク" });
  await expect(overviewList).toBeVisible();
  // 初期表示は 資料6(ピン), 資料1, 資料2, 資料3, 資料4 の 5 件。資料5 と 自動ログ1 は「他2件」の中
  await expect(overviewList.getByRole("link", { name: /資料6/ })).toBeVisible();
  await expect(overviewList.getByRole("link", { name: /資料4/ })).toBeVisible();
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeHidden();
  await expect(
    overviewList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeHidden();

  const overviewSummary = overviewList.getByText("他2件", { exact: true });
  await expect(overviewSummary).toBeVisible();
  await overviewSummary.click();
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeVisible();
  await expect(
    overviewList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeVisible();

  // 展開したリンクに対して編集・削除できる（タスク概要の編集モード）
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const autoLogItem = overviewList
    .getByRole("listitem")
    .filter({ hasText: "自動ログ1" })
    .last();
  await autoLogItem.getByRole("button", { name: /削除/ }).click();
  await expect(overviewList.getByText("他1件", { exact: true })).toBeVisible();
  // 消したあとの「資料5」も依然として展開できる
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeVisible();

  // パターン一致リンクを戻してセッション詳細を確認
  await api.links.create({
    taskId: task.id,
    url: foldedByPattern.url,
    label: "自動ログ1",
  });

  // 2. セッション詳細
  await page.goto(pathForChat(chat.id));
  await page.getByRole("button", { name: "セッション詳細" }).click();
  const detail = page.getByRole("complementary", { name: "セッション詳細" });
  const detailList = detail.getByRole("list", { name: "関連リンク" });
  await expect(detailList.getByRole("link", { name: /資料6/ })).toBeVisible();
  await expect(detailList.getByRole("link", { name: /資料5/ })).toBeHidden();
  await expect(
    detailList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeHidden();
  await detailList.getByText("他2件", { exact: true }).click();
  await expect(detailList.getByRole("link", { name: /資料5/ })).toBeVisible();
  await expect(
    detailList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeVisible();
});
