import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("Artifact のツールが無くて止まった会話では、スレッドの推奨アクションから Claude Desktop で開ける（#742）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "ダッシュボードの更新" });
  // E2E のモデルは、会話に「Artifact のツールが無い」を含むと Claude Desktop で開く候補を返す
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [
        {
          type: "text",
          text: "ダッシュボードの値を更新して（Artifact のツールが無いので止まる）",
        },
      ],
    },
  });
  await page.goto(`${baseURL}${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });
  const items = section.getByRole("listitem");
  await expect(items).toHaveCount(2);

  // 先頭に「Claude Desktop で開く」。依頼の候補と違い、実行方法のメニューは出さない
  const desktopItem = items.first();
  await expect(desktopItem).toContainText("Claude Desktop で開く");
  const openButton = desktopItem.getByRole("button", {
    name: "「Claude Desktop で開く」を実行",
  });
  await expect(openButton).toHaveText("開く");
  await expect(openButton).toHaveAttribute(
    "title",
    "表示中の会話を、同じ PC の Claude Desktop（Code タブ）で開きます",
  );
  await expect(
    desktopItem.getByRole("button", { name: /実行方法/ }),
  ).toHaveCount(0);
  await expect(
    items.nth(1).getByRole("button", {
      name: "「更新する値を表にまとめる」の実行方法",
    }),
  ).toBeVisible();

  // 理由（Claude Code でできない操作）と、実行する操作を確かめられる
  await desktopItem
    .getByRole("button", { name: "Claude Desktop で開く", exact: true })
    .hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText("ダッシュボードの Artifact の値の更新");
  await expect(tooltip).toContainText("実行する操作");

  // 押すと、ヘッダーの「Claude Desktopで開く」と同じく表示中の会話を開き、送信はしない
  await openButton.click();
  await expect(
    main
      .getByRole("status")
      .filter({ hasText: "Claude Desktop でこの会話を開きました" }),
  ).toBeVisible();
  await expect(main.locator("[data-user-message]")).toHaveCount(1);
  await expect
    .poll(async () =>
      (await api.chats.recommendationHistory({ id: chatId })).flatMap((entry) =>
        Object.values(entry.runs).flat(),
      ),
    )
    .toHaveLength(1);

  // Desktop で足した発言は、Monet に戻ったときに知らせる（#244）
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(
    main.getByRole("status", { name: "未取り込みのメッセージ" }),
  ).toBeVisible();
});
