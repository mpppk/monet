import { expect, test } from "./fixtures.ts";

test("ノート起点の質問スレッドを同じノート配下にまとめ、元ノートと会話を移動できる（#1091）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const { id: taskId } = await post("tasks/create", { name: "質問の親子確認" });
  const create = (title: string, body: string) =>
    post("wiki/create", { taskId, title, aliases: [], body });
  const a = await create("起点資料A", "資料Aの本文");
  const b = await create("起点資料B", "資料Bの本文");
  const deleted = await create("削除予定の資料", "削除予定本文");
  const ask = async (pageId: string, text: string) =>
    post("wiki/ask", {
      taskId,
      pageId,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text }],
      },
    });
  const { chatId: a1 } = await ask(a.id, "Aの質問1");
  const { chatId: a2 } = await ask(a.id, "Aの質問2");
  const { chatId: b1 } = await ask(b.id, "Bの質問1");
  const { chatId: lost } = await ask(deleted.id, "過去の質問");
  // ノートのタイトルは変更されても、既存の質問スレッドのIDを変えず現在のタイトルを使う。
  await post("wiki/update", {
    id: a.id,
    title: "改名した資料A",
    aliases: [],
    body: "資料Aの本文",
  });
  await post("wiki/delete", { id: deleted.id });
  const ordinary = await post("chats/create", { taskId });
  await page.goto(`/c/${ordinary.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("通常の会話");
  await input.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "通常の会話",
  );
  await page
    .getByRole("button", { name: "分岐・経路グラフに切り替え" })
    .click();
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  const node = (key: string) => graph.locator(`[data-graph-node="${key}"]`);
  const aNode = node(`note:${a.id}`);
  const bNode = node(`note:${b.id}`);
  const a1Node = node(`conversation:${a1}`);
  const a2Node = node(`conversation:${a2}`);
  const b1Node = node(`conversation:${b1}`);
  const lostNode = node(`note:${deleted.id}`);
  await expect(aNode).toContainText("改名した資料A");
  await expect(bNode).toContainText("起点資料B");
  await expect(a1Node).toContainText("Aの質問1");
  await expect(a2Node).toContainText("Aの質問2");
  await expect(b1Node).toContainText("Bの質問1");
  await expect(a1Node).toHaveAttribute("data-graph-parent", `note:${a.id}`);
  await expect(a2Node).toHaveAttribute("data-graph-parent", `note:${a.id}`);
  await expect(b1Node).toHaveAttribute("data-graph-parent", `note:${b.id}`);
  await expect(a1Node).toHaveAttribute("data-graph-kind", "question");
  await expect(node(`conversation:${ordinary.id}`)).toHaveAttribute(
    "data-graph-kind",
    "root",
  );
  await expect(lostNode).toBeDisabled();
  await expect(lostNode).toContainText("参照できないノート");
  await expect(node(`conversation:${lost}`)).toContainText("過去の質問");
  await expect(graph).not.toContainText("削除予定の資料");

  await aNode.hover();
  const preview = page.locator("[data-graph-preview]");
  await expect(preview).toContainText("資料Aの本文");
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await a1Node.hover();
  await expect(preview).toContainText("Aの質問1");
  await a1Node.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/c/${a1}`));
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "Aの質問1",
  );
  await expect(a1Node).toHaveAttribute("aria-current", "location");

  // 質問会話の分岐・ノート起点ルートは保持される。
  await main
    .locator("[data-assistant-message]")
    .last()
    .getByRole("button", { name: "ここから分岐", exact: true })
    .click();
  await input.fill("Aの質問1の分岐");
  await input.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "Aの質問1の分岐",
  );
  const branchId = new URL(page.url()).pathname.split("/").at(-1);
  expect(branchId).not.toBe(a1);
  const branch = node(`conversation:${branchId}`);
  await expect(branch).toHaveAttribute("data-graph-kind", "branch");
  const forkKey = await branch.getAttribute("data-graph-parent");
  expect(forkKey).toBeTruthy();
  await expect(node(forkKey as string)).toHaveAttribute(
    "data-graph-parent",
    `conversation:${a1}`,
  );
  await expect(a1Node).toHaveAttribute("data-graph-parent", `note:${a.id}`);

  // 選択スレッドのみのフィルタでも、その起点ノートを保持する。
  await graph.getByRole("button", { name: "表示フィルタ" }).click();
  const showTask = graph.getByRole("checkbox", {
    name: "タスクの全スレッドを表示",
  });
  await showTask.uncheck();
  await expect(aNode).toBeVisible();
  await expect(a1Node).toBeVisible();
  await expect(bNode).toHaveCount(0);
  await expect(a2Node).toHaveCount(0);
  await showTask.check();
  await expect(bNode).toBeVisible();
  await graph.getByRole("button", { name: "表示フィルタ" }).click();

  // 元ノートへ移動しても同じノードを再利用し、質問・分岐が配下にある。
  await aNode.hover();
  await expect(preview).toContainText("資料Aの本文");
  await aNode.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/wiki/${a.id}`));
  await expect(
    page.getByRole("heading", { name: "改名した資料A", exact: true }),
  ).toBeVisible();
  await expect(aNode).toHaveCount(1);
  await expect(aNode).toHaveAttribute("aria-current", "location");
  await expect(a1Node).toHaveAttribute("data-graph-parent", `note:${a.id}`);
  await expect(a2Node).toHaveAttribute("data-graph-parent", `note:${a.id}`);
  await expect(branch).toHaveAttribute("data-graph-kind", "branch");

  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("現在開いている質問");
  await sideInput.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "現在開いている質問",
  );
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toContainText(
    "現在開いている質問",
  );
  await expect(
    graph
      .locator('[data-graph-kind="question"]')
      .filter({ hasText: "現在開いている質問" }),
  ).toHaveCount(0);
  await expect(aNode).toHaveCount(1);
  await sideInput.fill("Aの下書き");
  await bNode.click();
  await expect(page).toHaveURL(new RegExp(`/wiki/${b.id}`));
  await expect(bNode).toHaveAttribute("aria-current", "location");
  await aNode.click();
  await expect(page).toHaveURL(new RegExp(`/wiki/${a.id}`));
  await expect(sideInput).toHaveValue("Aの下書き");
});

test("Wikiを持たないタスクの限定ノートを開き、別タスクの質問起点は表示しない（#1091）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const { id: environmentId } = await post("environments/create", {
    name: "Wikiなし",
    directories: ["/tmp"],
    wikiId: null,
  });
  const { id: taskId } = await post("tasks/create", {
    name: "限定資料タスク",
    environmentId,
  });
  const { id: ordinaryId } = await post("chats/create", { taskId });
  const note = await post("wiki/createScoped", {
    chatId: ordinaryId,
    title: "自タスク限定資料",
    aliases: [],
    body: "限定資料の本文",
  });
  const { chatId: questionId } = await post("wiki/ask", {
    taskId,
    pageId: note.id,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "限定資料への質問" }],
    },
  });
  const { id: otherTask } = await post("tasks/create", {
    name: "別タスク",
    environmentId,
  });
  const { id: otherChat } = await post("chats/create", { taskId: otherTask });
  const otherNote = await post("wiki/createScoped", {
    chatId: otherChat,
    title: "非公開の別タスク資料",
    aliases: [],
    body: "表示しない本文",
  });
  const { chatId: otherQuestion } = await post("wiki/ask", {
    taskId: otherTask,
    pageId: otherNote.id,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "別タスク資料の質問" }],
    },
  });
  await page.goto(`/c/${ordinaryId}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("通常スレッド");
  await input.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "通常スレッド",
  );
  await page
    .getByRole("button", { name: "分岐・経路グラフに切り替え" })
    .click();
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  const root = graph.locator(`[data-graph-node="note:${note.id}"]`);
  await expect(root).toContainText("自タスク限定資料");
  await expect(
    graph.locator(`[data-graph-node="conversation:${questionId}"]`),
  ).toHaveAttribute("data-graph-parent", `note:${note.id}`);
  await expect(
    graph.locator(`[data-graph-node="note:${otherNote.id}"]`),
  ).toHaveCount(0);
  await expect(
    graph.locator(`[data-graph-node="conversation:${otherQuestion}"]`),
  ).toHaveCount(0);
  await root.hover();
  await expect(page.locator("[data-graph-preview]")).toContainText(
    "限定資料の本文",
  );
  await root.click();
  await expect(
    page.getByRole("complementary", { name: "ノート" }),
  ).toContainText("限定資料の本文");
  await expect(page).toHaveURL(new RegExp(`/c/${ordinaryId}`));
});
