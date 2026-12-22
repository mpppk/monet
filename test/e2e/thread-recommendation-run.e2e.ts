import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("スレッドの推奨アクションを入力欄に入れるか、サイドチャットで実行できる（#663）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const name = "リリースの確認";
  const question = "リリースの準備を整理して";
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: question }],
    },
  });
  const mainPath = `${baseURL}${pathForChat(chatId)}`;
  await page.goto(`${mainPath}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const history = async () =>
    (await api.chats.recommendationHistory({ id: chatId })).flatMap((entry) =>
      Object.values(entry.runs).flat(),
    );

  const firstAction = `${name} の続きを進める`;
  const menu = section.getByRole("button", {
    name: `「${firstAction}」の実行方法`,
  });
  const insertPrompt = `続きの依頼: ${question} の次を進めて`;
  await menu.click();
  const options = section.getByRole("menu");
  await expect(options.getByRole("menuitem")).toHaveText([
    "実行",
    /サイドチャットで実行/,
    "入力欄に入れる",
  ]);
  await options.getByRole("menuitem", { name: "入力欄に入れる" }).click();
  await expect(mainInput).toBeFocused();
  await expect(mainInput).toHaveValue(insertPrompt);
  await mainInput.fill("先に書いた下書き");
  await menu.click();
  await options.getByRole("menuitem", { name: "入力欄に入れる" }).click();
  const draft = `先に書いた下書き\n\n${insertPrompt}`;
  await expect(mainInput).toHaveValue(draft);
  await expect(main.locator("[data-user-message]")).toHaveCount(1);
  expect(await history()).toEqual([]);

  await menu.click();
  await options.getByRole("menuitem", { name: /サイドチャットで実行/ }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(
    side.getByText(`了解: ${insertPrompt}`, { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(mainPath);
  await expect(main.locator("[data-user-message]")).toHaveCount(1);
  await expect(mainInput).toHaveValue(draft);
  const completed = section.getByRole("button", {
    name: `「${firstAction}」: 完了`,
  });
  await expect(completed).toBeVisible();
  await expect(menu).toHaveCount(0);
  await expect(
    main.getByRole("region", { name: "サイドチャットで実行を開始" }),
  ).toHaveCount(1);
  const result = main
    .getByRole("region", { name: "サイドチャットの結果" })
    .first();
  await expect(result).toContainText(`了解: ${insertPrompt}`);
  const toggle = result.getByRole("button", {
    name: "AIのコンテキストに含める",
  });
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  const sideActions = side.getByRole("region", { name: "推奨アクション" });
  await sideActions
    .getByRole("button", { name: /の実行方法/ })
    .first()
    .click();
  await expect(sideActions.getByRole("menuitem")).toHaveText([
    "実行",
    "入力欄に入れる",
  ]);
  await sideActions.getByRole("menuitem", { name: "入力欄に入れる" }).click();
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(sideInput).not.toHaveValue("");
  await expect(mainInput).toHaveValue(draft);
  await sideActions
    .getByRole("button", { name: /を実行$/ })
    .first()
    .click();
  await expect(side.locator("[data-user-message]")).toHaveCount(2);
  await expect(main.locator("[data-user-message]")).toHaveCount(1);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  const secondAction = `${name} の結果を検証する`;
  await section
    .getByRole("button", { name: `「${secondAction}」を実行` })
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(
    side.getByText(`了解: 続きの検証: ${name} の結果を確かめて`, {
      exact: true,
    }),
  ).toBeVisible();
  await expect(page).toHaveURL(mainPath);
  await page.reload();
  await expect(completed).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(menu).toHaveCount(0);
  await completed.click();
  await expect(side.locator("[data-user-message]")).toHaveCount(2);
  await expect(side.locator("[data-user-message]").first()).toContainText(
    insertPrompt,
  );
  const branches = (await api.chats.list()).filter(
    (chat) => chat.parentId === chatId,
  );
  expect(branches).toHaveLength(2);
  await expect
    .poll(async () => (await history()).map((run) => run.chatId).sort())
    .toEqual(branches.map((branch) => branch.id).sort());
});

test("サイドチャット結果を送信前に除外した記録と送信後に除外した記録を区別する（#1026）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const question = (text: string) => ({
    id: randomUUID(),
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
  });
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream) {
    }
  };
  const parent = await api.chats.create({});
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("最初の質問") }),
  );
  const fork = (await api.chats.get({ id: parent.id })).messages.at(-1);
  if (!fork) throw new Error("分岐点がありません");
  const side = randomUUID();
  await api.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId: side,
    message: question("除外する調査"),
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await api.chat.reconnect({ chatId: side }));
  await page.goto(`${pathForChat(parent.id)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const excluded = main
    .getByRole("region", { name: "サイドチャットの結果" })
    .filter({
      has: page
        .locator("[data-branch-summary-text]")
        .getByText("了解: 除外する調査", { exact: true }),
    });
  const included = main
    .getByRole("region", { name: "サイドチャットの結果" })
    .filter({
      has: page
        .locator("[data-branch-summary-text]")
        .getByText("了解: 含める調査", { exact: true }),
    });
  await expect(excluded).toBeVisible();
  await excluded
    .getByRole("button", { name: "AIのコンテキストに含める" })
    .click();
  await expect(
    excluded.getByRole("button", { name: "AIのコンテキストに含める" }),
  ).toHaveAttribute("aria-pressed", "false");
  await drain(
    await api.chat.send({ chatId: side, message: question("含める調査") }),
  );
  await page.reload();
  await expect(included).toBeVisible();
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("親の続き") }),
  );
  await page.reload();
  await expect(excluded).toContainText(
    "AIに渡していません。コンテキストから除外しています。",
  );
  await expect(included).toContainText("AI に渡しました。");
  await included
    .getByRole("button", { name: "AIのコンテキストに含める" })
    .click();
  await expect(included).toContainText(
    "AIに渡した内容を取り消すには、手前から分岐してください。",
  );
  await page.reload();
  await expect(excluded).toContainText(
    "AIに渡していません。コンテキストから除外しています。",
  );
  await expect(included).toContainText(
    "AIに渡した内容を取り消すには、手前から分岐してください。",
  );
});
