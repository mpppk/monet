import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, type Page, test } from "./fixtures.ts";

const usagesButton = (page: Page) =>
  page.getByRole("dialog").getByRole("button", {
    name: /^この図を使っている会話（/,
  });
/** 全画面の図から、使っている会話の一覧を開いて移る。 */
const openUsage = async (page: Page, name: RegExp) => {
  await usagesButton(page).click();
  await page
    .getByRole("navigation", { name: "この図を使っている会話" })
    .getByRole("button", { name })
    .click();
};

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

test("タスクの「図」タブで全スレッドと分岐の図を一覧し、全画面で開いて、作成した会話へ移る", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const idle = (id: string) =>
    expect
      .poll(async () => (await api.chats.get({ id })).chat.status, {
        timeout: 15_000,
      })
      .toBe("idle");
  const send = async (chatId: string, text: string) => {
    for await (const _ of await api.chat.send({
      chatId,
      message: message(text),
    }));
    await idle(chatId);
  };
  const task = await api.tasks.create({ name: "図をまとめるタスク" });
  const other = await api.tasks.create({ name: "図のないタスク" });
  const root = await api.chats.create({ taskId: task.id });
  await send(root.id, "可視化の確認: 棒");
  await api.chats.rename({ id: root.id, title: "棒のスレッド" });
  const fork = (await api.chats.get({ id: root.id })).messages.at(-1);
  if (fork === undefined) throw new Error("分岐点がありません");
  const branchId = crypto.randomUUID();
  await api.chat.branch({
    parentId: root.id,
    messageId: fork.id,
    branchId,
    message: message("可視化の確認: 折れ線"),
    selectBranch: false,
  });
  await idle(branchId);
  const second = await api.chats.create({ taskId: task.id });
  await send(second.id, "可視化の確認: 棒");
  await api.chats.rename({ id: second.id, title: "別のスレッド" });

  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const tab = page.getByRole("tab", { name: "図", exact: true });
  const overview = page.getByRole("tab", { name: "概要", exact: true });
  await expect(overview).toHaveAttribute("aria-selected", "true");
  await overview.press("ArrowRight");
  await expect(tab).toBeFocused();
  const cards = page
    .getByRole("list", { name: "タスクの図" })
    .getByRole("button", { name: /全画面で開く/ });
  // 棒・別スレッドの棒・分岐の折れ線とフロー。分岐が継承した棒は数えない
  await expect(cards).toHaveCount(4);
  await expect(page.locator("svg.flowchart")).toBeVisible({ timeout: 15_000 });
  // フロー図は切らずに、全体をサムネイルに収める
  await expect(page.locator("svg.flowchart .node").last()).toBeInViewport({
    ratio: 1,
  });
  await expect(page.locator('button[title="Zoom in"]')).toBeHidden();
  await page.screenshot({
    path: testInfo.outputPath("task-visualizations.png"),
  });

  await page.getByRole("button", { name: /図「集計の流れ」/ }).click();
  const dialog = page.getByRole("dialog", { name: "集計の流れ" });
  const flow = dialog.locator("svg.flowchart");
  await expect(flow).toBeVisible({ timeout: 15_000 });
  for (const node of await flow.locator(".node").all())
    await expect(node).toBeInViewport({ ratio: 1 });
  expect((await flow.boundingBox())?.height).toBeGreaterThan(500);
  // 全画面の中で、さらに全画面を開かせない
  await expect(
    dialog.getByRole("button", { name: "View fullscreen" }),
  ).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("fullscreen-flow.png") });
  await openUsage(page, /作成した会話/);
  await expect(page).toHaveURL(new RegExp(`${pathForChat(branchId)}$`));
  await expect(
    page
      .getByRole("region", { name: "メインのチャット" })
      .getByRole("figure", { name: "集計の流れ" }),
  ).toBeInViewport({ timeout: 15_000 });

  // 戻ると「図」タブのまま。分岐元の図は分岐元の会話を開く
  await page.goBack();
  await expect(cards).toHaveCount(4);
  await page.getByRole("button", { name: /（棒のスレッド）/ }).click();
  const chart = page
    .getByRole("dialog", { name: "月ごとの集計" })
    .getByRole("img", { name: "棒グラフ" });
  await expect(chart).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: testInfo.outputPath("fullscreen-bar.png") });
  await openUsage(page, /作成した会話/);
  await expect(page).toHaveURL(new RegExp(`${pathForChat(root.id)}$`));

  await page.goto(pathForTask(other.id));
  await tab.click();
  await expect(
    page.getByText("このタスクのスレッドで作成した図はまだありません。"),
  ).toBeVisible();
  await expect(cards).toHaveCount(0);
});

test("図の一覧の取得に失敗したら、再試行できる", async ({ page, baseURL }) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "図の取得の失敗" });
  await page.route("**/orpc/visualization/listByTask", (route) =>
    route.abort(),
  );
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  await page.getByRole("tab", { name: "図", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText(
    "図の一覧を取得できませんでした。",
  );
  await page.unroute("**/orpc/visualization/listByTask");
  await page.getByRole("button", { name: "再試行" }).click();
  await expect(
    page.getByText("このタスクのスレッドで作成した図はまだありません。"),
  ).toBeVisible();
});

test("関係図を全スレッドから重複なく一覧し、全画面から、図を使っている会話を開く。ほかのタスクの関係図は混ぜない", async ({
  page,
  baseURL,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const idle = (id: string) =>
    expect
      .poll(async () => (await api.chats.get({ id })).chat.status, {
        timeout: 15_000,
      })
      .toBe("idle");
  const send = async (chatId: string, text: string) => {
    for await (const _ of await api.chat.send({
      chatId,
      message: message(text),
    }));
    await idle(chatId);
  };
  const branch = async (parentId: string, messageId: string, text: string) => {
    const branchId = crypto.randomUUID();
    await api.chat.branch({
      parentId,
      messageId,
      branchId,
      message: message(text),
      selectBranch: false,
    });
    await idle(branchId);
    return branchId;
  };
  const task = await api.tasks.create({ name: "関係図をまとめるタスク" });
  const other = await api.tasks.create({ name: "関係図の別タスク" });
  const root = await api.chats.create({ taskId: task.id });
  await send(root.id, "可視化の確認: 関係図");
  await api.chats.rename({ id: root.id, title: "元の関係図" });
  const answer = (await api.chats.get({ id: root.id })).messages.at(-1);
  if (answer === undefined) throw new Error("回答がありません");
  // 継承だけの分岐と、自分でも関係図を作る分岐
  const heirId = await branch(root.id, answer.id, "図は作らずに続ける");
  const branchId = await branch(
    root.id,
    answer.id,
    "可視化の確認: 関係図をもう一度",
  );
  // 図を作った回答が、最初に読み込む範囲より前になるまで続ける
  for (let i = 0; i < 24; i++) await send(root.id, `続きの質問 ${i}`);
  const theirs = await api.chats.create({ taskId: other.id });
  await send(theirs.id, "可視化の確認: 関係図");
  await api.chats.rename({ id: theirs.id, title: "別タスクの関係図" });

  // ノートに保存しても、一覧の図は増えない
  const note = await api.wiki.create({
    taskId: task.id,
    title: "構成のノート",
    aliases: [],
    body: "本文",
  });
  const toolCallId = answer.parts
    .map((part) => part as { type: string; toolCallId?: string })
    .find((part) => part.type === "dynamic-tool")?.toolCallId;
  await api.visualization.saveFromChat({
    chatId: root.id,
    messageId: answer.id,
    toolCallId: toolCallId ?? "",
    noteId: note.id,
    append: true,
  });

  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  await page.getByRole("tab", { name: "図", exact: true }).click();
  const list = page.getByRole("list", { name: "タスクの図" });
  const cards = list.getByRole("button", { name: /全画面で開く/ });
  await expect(cards).toHaveCount(2);
  await expect(list.getByText("別タスクの関係図")).toHaveCount(0);
  await expect(list.locator(".react-flow__node")).toHaveCount(4);
  await page.screenshot({ path: testInfo.outputPath("relation-list.png") });
  // 全体をサムネイルに収め、図の中の操作は出さない
  const first = list.getByRole("listitem").first();
  const box = await first.locator("[inert]").boundingBox();
  for (const node of await first.locator(".react-flow__node").all()) {
    const rect = await node.boundingBox();
    if (box === null || rect === null)
      throw new Error("図が表示されていません");
    expect(rect.y + rect.height).toBeLessThanOrEqual(box.y + box.height);
    expect(rect.x + rect.width).toBeLessThanOrEqual(box.x + box.width);
  }
  await expect(list.locator(".react-flow__controls")).toHaveCount(0);
  await expect(list.getByText("データを表示")).toHaveCount(0);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const figure = main.getByRole("figure", { name: "サービス構成図" });
  const card = page.getByRole("button", { name: /（元の関係図）/ });
  await card.click();
  const dialog = page.getByRole("dialog", { name: "サービス構成図" });
  const canvas = dialog.getByRole("region", { name: "関係図キャンバス" });
  await expect(canvas).toBeVisible();
  const size = await canvas.boundingBox();
  expect(size?.height).toBeGreaterThan(800);
  expect(size?.width).toBeGreaterThan(1300);
  await expect(page).toHaveURL(new RegExp(`${pathForTask(task.id)}$`));
  // Escape は、要素の詳細・会話の一覧・全画面の順に閉じ、元の一覧に戻る
  const usages = dialog.getByRole("navigation", {
    name: "この図を使っている会話",
  });
  await usagesButton(page).click();
  await expect(usages.getByRole("button")).toHaveCount(3);
  await expect(usages.getByRole("button").first()).toContainText(
    "作成した会話",
  );
  await expect(usages.getByText("分岐で引き継いだ会話")).toHaveCount(2);
  await expect(usages.getByText("別タスクの関係図")).toHaveCount(0);
  await dialog.locator(".react-flow__node").first().click();
  const details = dialog.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await expect(details).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("fullscreen.png") });
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(usages).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(usages).toBeHidden();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(card).toBeFocused();
  await expect(cards).toHaveCount(2);
  // 幅が狭くても、図と操作が画面に収まる
  await page.setViewportSize({ width: 390, height: 844 });
  await card.click();
  await usagesButton(page).click();
  await expect(usages).toBeInViewport({ ratio: 1 });
  await expect(canvas).toBeInViewport({ ratio: 1 });
  await page.screenshot({
    path: testInfo.outputPath("fullscreen-narrow.png"),
  });
  await dialog.getByRole("button", { name: "全画面表示を閉じる" }).click();
  await expect(dialog).toBeHidden();
  await page.setViewportSize({ width: 1440, height: 1000 });

  // 引き継いだだけの会話へも移れる
  await card.click();
  await usagesButton(page).click();
  const heir = (await api.chats.get({ id: heirId })).chat.branchTitle;
  await usages.getByRole("button").filter({ hasText: heir }).click();
  await expect(page).toHaveURL(new RegExp(`${pathForChat(heirId)}$`));
  await expect(figure).toBeInViewport({ timeout: 15_000 });
  await page.goBack();
  await expect(cards).toHaveCount(2);
  await expect(dialog).toBeHidden();

  await card.click();
  await openUsage(page, /作成した会話/);
  await expect(page).toHaveURL(new RegExp(`${pathForChat(root.id)}$`));
  await expect(figure).toBeInViewport({ timeout: 15_000 });
  await page.goBack();
  await expect(cards).toHaveCount(2);
  await page.getByRole("button", { name: /（元の関係図 › / }).click();
  await openUsage(page, /作成した会話/);
  await expect(page).toHaveURL(new RegExp(`${pathForChat(branchId)}$`));
  await expect(figure.last()).toBeInViewport({ timeout: 15_000 });

  await page.goto(pathForTask(other.id));
  await page.getByRole("tab", { name: "図", exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(list.getByText("別タスクの関係図")).toBeVisible();
  await cards.click();
  await usagesButton(page).click();
  await expect(usages.getByRole("button")).toHaveCount(1);
  await expect(usages).toContainText("別タスクの関係図");
});

test("大きな関係図も、全体をサムネイルに収める", async ({
  page,
  baseURL,
}, testInfo) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "大きな関係図" });
  const row = (title: string, nodes: object[], edges: object[]) => ({
    chatId: "c",
    title,
    branchTitle: "",
    messageId: title,
    toolCallId: "t",
    createdAt: new Date().toISOString(),
    data: { kind: "relation", title, nodes, edges },
    usages: [],
  });
  await page.route("**/orpc/visualization/listByTask", (route) =>
    route.fulfill({
      json: {
        json: [
          // 要素数の上限
          row(
            "上限の関係図",
            Array.from({ length: 150 }, (_, i) => ({
              id: `n${i}`,
              label: `ノード ${i}`,
            })),
            [],
          ),
          // 座標の上限
          row(
            "離れた関係図",
            [
              { id: "a", label: "左上", x: 0, y: 0 },
              { id: "b", label: "右下", x: 12_000, y: 12_000 },
            ],
            [{ from: "a", to: "b", label: "つながる" }],
          ),
        ],
      },
    }),
  );
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  await page.getByRole("tab", { name: "図", exact: true }).click();
  const items = page
    .getByRole("list", { name: "タスクの図" })
    .getByRole("listitem");
  await expect(items).toHaveCount(2);
  await expect(items.first().locator(".react-flow__node")).toHaveCount(150);
  for (const item of await items.all()) {
    await expect(item.locator(".react-flow__node").last()).toBeVisible();
    const outside = () =>
      item.evaluate((element) => {
        const frame = element.querySelector("[inert]")?.getBoundingClientRect();
        if (frame === undefined) return -1;
        return [...element.querySelectorAll(".react-flow__node")].filter(
          (node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.left < frame.left ||
              rect.right > frame.right ||
              rect.top < frame.top ||
              rect.bottom > frame.bottom
            );
          },
        ).length;
      });
    await expect.poll(outside).toBe(0);
  }
  await page.screenshot({ path: testInfo.outputPath("relation-large.png") });
  // 全画面でも全体を見渡せる
  await page.getByRole("button", { name: /図「離れた関係図」/ }).click();
  for (const node of await page
    .getByRole("dialog")
    .locator(".react-flow__node")
    .all())
    await expect(node).toBeInViewport({ ratio: 0.99 });
});
