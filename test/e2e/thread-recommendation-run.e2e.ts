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
  ).toHaveCount(0);
  const result = main
    .getByRole("region", { name: "サイドチャットの結果" })
    .first();
  await expect(result).toContainText(`了解: ${insertPrompt}`);
  await expect(
    result.getByText("開始記録の設定", { exact: true }),
  ).toBeVisible();
  const toggle = result.getByRole("switch", {
    name: "AIのコンテキストに含める",
  });
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const sideActions = side.getByRole("region", { name: "推奨アクション" });
  await sideActions
    .getByRole("button", { name: /の実行方法/ })
    .first()
    .click();
  await expect(sideActions.getByRole("menuitem")).toHaveText([
    "実行",
    /サイドチャットで実行/,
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
  await expect(toggle).toHaveAttribute("aria-checked", "false");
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
  const startDetails = main.getByText("開始記録の設定", { exact: true });
  await startDetails.click();
  const started = main.getByRole("region", {
    name: "サイドチャットで実行を開始",
  });
  const startToggle = started.getByRole("switch", {
    name: "AIのコンテキストに含める",
  });
  await expect(startToggle).toHaveAttribute("aria-checked", "true");
  await startToggle.click();
  await expect(startToggle).toHaveAttribute("aria-checked", "false");
  await expect(
    started.getByRole("button", { name: "サイドチャットを開く" }),
  ).toBeVisible();
  await startToggle.click();
  await expect(startToggle).toHaveAttribute("aria-checked", "true");
  await startToggle.click();
  await expect(startToggle).toHaveAttribute("aria-checked", "false");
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
    .getByRole("switch", { name: "AIのコンテキストに含める" })
    .first()
    .click();
  await expect(
    excluded.getByRole("switch", { name: "AIのコンテキストに含める" }).first(),
  ).toHaveAttribute("aria-checked", "false");
  await drain(
    await api.chat.send({ chatId: side, message: question("含める調査") }),
  );
  await page.reload();
  await expect(included).toBeVisible();
  await startDetails.click();
  await expect(startToggle).toHaveAttribute("aria-checked", "false");
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("親の続き") }),
  );
  await page.reload();
  await startDetails.click();
  await expect(excluded).toContainText(
    "AIに渡していません。コンテキストから除外しています。",
  );
  await expect(started).toContainText(
    "AIに渡していません。コンテキストから除外しています。",
  );
  await expect(included).toContainText("AI に渡しました。");
  await included
    .getByRole("switch", { name: "AIのコンテキストに含める" })
    .first()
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

test("失敗したサイドチャットの推奨アクションを呼び出し元から再実行する（#1024）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const name = "推奨アクション再実行の確認";
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "再実行の失敗を検証" }],
    },
  });
  await page.goto(`${baseURL}${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });
  const actionTitle = `${name} の続きを進める`;
  const failed = section.getByRole("button", {
    name: `「${actionTitle}」: 失敗`,
  });
  const retry = section.getByRole("button", {
    name: `「${actionTitle}」を再実行`,
  });
  const complete = section.getByRole("button", {
    name: `「${actionTitle}」: 完了`,
  });
  const menu = section.getByRole("button", {
    name: `「${actionTitle}」の実行方法`,
  });
  await menu.click();
  await section.getByRole("menuitem", { name: "サイドチャットで実行" }).click();
  await expect(failed).toBeVisible();
  const failedStart = main.getByRole("region", {
    name: "サイドチャットで実行を開始",
  });
  await expect(failedStart).toHaveCount(1);
  await expect(
    main.getByRole("region", { name: "サイドチャットの結果" }),
  ).toHaveCount(0);
  await expect(retry).toBeEnabled();
  await expect(menu).toHaveCount(0);
  const action = (await api.chats.recommendations({ id: chatId })).actions.find(
    (candidate) => candidate.title === actionTitle,
  );
  if (action === undefined) throw new Error("推奨アクションがありません");
  const previous = (
    await api.chats.sideRecommendationRuns({
      id: chatId,
      actionIds: [action.id],
    })
  )[0];
  if (previous === undefined) throw new Error("実行履歴がありません");

  // 失敗した会話に以前の回答も残る。再実行は新しい会話を作る。
  await page.reload();
  await expect(failed).toBeVisible();
  await expect(retry).toBeEnabled();
  await retry.click();
  await expect(complete).toBeVisible();
  await expect(failedStart).toHaveCount(1);
  await expect(
    main
      .getByRole("region", { name: "サイドチャットの結果" })
      .getByText("開始記録の設定", { exact: true }),
  ).toBeVisible();
  await expect(retry).toHaveCount(0);
  const latest = (
    await api.chats.sideRecommendationRuns({
      id: chatId,
      actionIds: [action.id],
    })
  )[0];
  expect(latest?.status).toBe("succeeded");
  expect(latest?.chatId).not.toBe(previous.chatId);
  const history = (
    await api.chats.recommendationHistory({ id: chatId })
  ).flatMap((entry) => entry.runs[action.id] ?? []);
  expect(history.map((run) => run.chatId)).toEqual([
    previous.chatId,
    latest?.chatId,
  ]);
  await complete.click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(
    side.getByText(`了解: ${action.prompt}`, { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(complete).toBeVisible();
  await expect(retry).toHaveCount(0);
});

test("中断した推奨アクションの同じ実行を複数ウィンドウから再実行しても重複しない（#1024）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const name = "ゆっくり再実行";
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "再実行の準備" }],
    },
  });
  await page.goto(`${baseURL}${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });
  const title = `${name} の結果を検証する`;
  await section.getByRole("button", { name: `「${title}」の実行方法` }).click();
  await section.getByRole("menuitem", { name: "サイドチャットで実行" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const stop = side.getByRole("button", { name: "停止" });
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(
    section.getByRole("button", { name: `「${title}」: 中断` }),
  ).toBeVisible();
  await expect(
    section.getByRole("button", { name: `「${title}」を再実行` }),
  ).toBeEnabled();

  const action = (await api.chats.recommendations({ id: chatId })).actions.find(
    (candidate) => candidate.title === title,
  );
  if (action === undefined) throw new Error("推奨アクションがありません");
  const prior = (
    await api.chats.sideRecommendationRuns({
      id: chatId,
      actionIds: [action.id],
    })
  )[0];
  if (prior === undefined) throw new Error("実行履歴がありません");
  const { messages } = await api.chats.get({ id: chatId });
  const anchor = messages.find((row) => row.role === "assistant");
  if (anchor === undefined) throw new Error("分岐元の回答がありません");
  const retry = () =>
    api.chat.branch({
      parentId: chatId,
      messageId: anchor.id,
      branchId: randomUUID(),
      selectBranch: false,
      sideDelivery: true,
      sideRecommendationActionId: action.id,
      retryRecommendationFromChatId: prior.chatId,
      message: {
        id: randomUUID(),
        role: "user",
        parts: [{ type: "text", text: action.prompt }],
      },
    });
  const results = await Promise.allSettled([retry(), retry()]);
  expect(results.map((result) => result.status).sort()).toEqual([
    "fulfilled",
    "rejected",
  ]);
  const rejected = results.find((result) => result.status === "rejected");
  expect(rejected?.reason?.code).toBe("CONFLICT");
  const history = (
    await api.chats.recommendationHistory({ id: chatId })
  ).flatMap((entry) => entry.runs[action.id] ?? []);
  expect(history).toHaveLength(2);
  await expect(
    section.getByRole("button", { name: `「${title}」: 実行中` }),
  ).toBeVisible();
  await expect(
    section.getByRole("button", { name: `「${title}」を再実行` }),
  ).toHaveCount(0);
  await expect(
    section.getByRole("button", { name: `「${title}」: 完了` }),
  ).toBeVisible({ timeout: 12_000 });
});

test("子サイドの推奨アクションは親に実行結果を返し、元の会話を置き換えない (#1101)", async ({
  page,
  baseURL,
}, info) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const name = "子サイドの推薦確認";
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "親で確認" }],
    },
  });
  const mainPath = `${baseURL}${pathForChat(chatId)}`;
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.goto(`${mainPath}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const sides = page.getByRole("complementary", { name: "サイドチャット" });
  const runInSide = async (scope: ReturnType<typeof page.locator>) => {
    const recommendations = scope.getByRole("region", {
      name: "推奨アクション",
    });
    await recommendations
      .getByRole("button", { name: /の実行方法/ })
      .first()
      .click();
    await recommendations
      .getByRole("menuitem", { name: /サイドチャットで実行/ })
      .click();
  };
  await runInSide(main);
  const first = sides.first();
  await expect(first.locator("[data-assistant-message]").last()).toBeVisible();
  await runInSide(first);
  await expect(sides).toHaveCount(2);
  await expect(
    sides.last().locator("[data-assistant-message]").last(),
  ).toBeVisible();
  await expect(
    first.getByRole("region", { name: "サイドチャットの結果" }),
  ).toHaveCount(1);
  await expect(
    main.getByRole("region", { name: "サイドチャットの結果" }),
  ).toHaveCount(1);
  const childBranches = (await api.chats.list()).filter(
    (chat) => chat.taskId === task.id,
  );
  const firstChild = childBranches.find((chat) => chat.parentId === chatId);
  expect(firstChild).toBeDefined();
  expect(
    childBranches.filter((chat) => chat.parentId === firstChild?.id),
  ).toHaveLength(1);
  await expect(
    first
      .getByRole("region", { name: "推奨アクション" })
      .getByRole("button", { name: /: 完了$/ })
      .first(),
  ).toBeVisible();
  await expect(page).toHaveURL(mainPath);
  await page.screenshot({ path: info.outputPath("child-recommendation.png") });
});

test("AI を切り替えた直後でも直前の分岐可能な回答から推奨アクションをサイドチャットで実行できる (#1025)", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const name = "AI切替後のサイド実行";
  const task = await api.tasks.create({ name });
  const { chatId } = await api.chats.start({
    taskId: task.id,
    chatId: randomUUID(),
    message: {
      id: randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "切替前の相談" }],
    },
  });
  await page.goto(`${baseURL}${pathForChat(chatId)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });
  const actionTitle = `${name} の続きを進める`;
  await expect(
    section.getByRole("button", { name: `「${actionTitle}」の実行方法` }),
  ).toBeVisible();
  // AI を Codex に切り替えて data-agent-switch を末尾に記録してもサイド実行が有効なまま
  const openComposer = main.getByTestId("open-composer");
  if (await openComposer.isVisible()) await openComposer.click();
  const agent = main.getByRole("combobox", { name: "AI" });
  await agent.selectOption("codex");
  const dialog = page.getByRole("dialog", { name: "Codex に切り替える" });
  if (await dialog.isVisible().catch(() => false)) {
    await dialog
      .getByRole("button", { name: "切り替える", exact: true })
      .click();
  }
  await expect(main.getByText("Codex に切り替えました")).toBeVisible();
  await expect(agent).toHaveValue("codex");
  await section
    .getByRole("button", { name: `「${actionTitle}」の実行方法` })
    .click();
  const sideRunItem = section.getByRole("menuitem", {
    name: /サイドチャットで実行/,
  });
  await expect(sideRunItem).toBeEnabled();
  await sideRunItem.click();
  await expect(
    section.getByRole("button", { name: `「${actionTitle}」: 完了` }),
  ).toBeVisible();
});
