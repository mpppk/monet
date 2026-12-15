import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("タスク概要はアーカイブ済みを含めて未読をすべて優先し、未読の会話を開く（#664）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "リリース準備" });
  const message = (text: string) => ({
    id: randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text }],
  });
  const waitForAnswer = async (id: string) => {
    await expect
      .poll(async () => {
        const chat = (await api.chats.list()).find((chat) => chat.id === id);
        return chat?.status === "idle" && chat.hasSession;
      })
      .toBe(true);
  };
  const start = async (title: string) => {
    const { chatId } = await api.chats.start({
      taskId: task.id,
      chatId: randomUUID(),
      message: message(title),
    });
    await waitForAnswer(chatId);
    return chatId;
  };

  const rootTitle = "配布手順を確認する";
  const root = await start(rootTitle);
  const answer = (await api.chats.get({ id: root })).messages.find(
    (part) => part.role === "assistant",
  );
  if (answer === undefined) throw new Error("分岐元の回答がありません");
  const { chatId: branch } = await api.chat.branch({
    parentId: root,
    messageId: answer.id,
    branchId: randomUUID(),
    message: message("配布先ごとの手順を確認する"),
    selectBranch: false,
  });
  await waitForAnswer(branch);

  const archivedTitle = "以前の手順書を見直す";
  const archived = await start(archivedTitle);
  await api.chats.setArchived({ id: archived, archived: true });
  const unreadTitles = [
    "更新履歴を確認する",
    "リリースノートをまとめる",
    "告知文を確認する",
    "公開前の確認項目をまとめる",
  ];
  for (const title of unreadTitles) await start(title);
  const readTitles = ["日程を決める", "公開日を共有する"] as const;
  for (const id of [
    root,
    await start(readTitles[0]),
    await start(readTitles[1]),
  ]) {
    const { chat } = await api.chats.get({ id });
    if (!chat.unreadToken) throw new Error("未読の回答がありません");
    await api.chats.markRead({ id, token: chat.unreadToken });
  }

  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const section = page.getByRole("region", { name: "最近のスレッド" });
  const rows = section.getByRole("button");
  const dot = section.getByRole("img", { name: "新しい回答" });
  const archivedRow = section.getByRole("button", {
    name: new RegExp(archivedTitle),
  });
  await expect(rows).toHaveText(
    [...unreadTitles.toReversed(), archivedTitle, rootTitle].map(
      (title) => new RegExp(title),
    ),
  );
  await expect(dot).toHaveCount(6);
  await expect(archivedRow).toContainText("アーカイブ済み");

  await section.getByRole("button", { name: new RegExp(rootTitle) }).click();
  await expect(page).toHaveURL(`${baseURL}${pathForChat(branch)}`);
  await expect(
    page.getByText("了解: 配布先ごとの手順を確認する"),
  ).toBeVisible();
  await page.goBack();
  await expect(dot).toHaveCount(5);
  await archivedRow.click();
  await expect(page).toHaveURL(`${baseURL}${pathForChat(archived)}`);
  await expect(page.getByText(`了解: ${archivedTitle}`)).toBeVisible();
  await page.goBack();
  await expect(rows).toHaveText(
    [...unreadTitles.toReversed(), readTitles[1]].map(
      (title) => new RegExp(title),
    ),
  );
  await expect(dot).toHaveCount(4);
});
