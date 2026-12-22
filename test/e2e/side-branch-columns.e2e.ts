import { expect, type Locator, test } from "./fixtures.ts";

const askBranch = async (side: Locator, prompt: string) => {
  await side
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  const toolbar = side.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar
    .getByRole("menuitem", { name: "別の会話に分岐して質問" })
    .click();
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill(prompt);
  await input.press("Enter");
};

test("ノート起点のサイドチャットから新規分岐を子カラムとして開く（#1074）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post(`/orpc/${path}`, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  const { id: taskId } = await post("tasks/create", { name: "分岐カラム確認" });
  const note = await post("wiki/create", {
    taskId,
    title: "起点ノート",
    aliases: [],
    body: "最初の本文",
  });
  await page.goto(`/t/${taskId}/wiki/${note.id}#token=e2e-token`);
  await page
    .getByRole("heading", { name: "起点ノート", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const sides = page.getByRole("complementary", { name: "サイドチャット" });
  const parent = sides.first();
  const input = parent.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("親の質問");
  let releaseFirst: (() => void) | undefined;
  const firstRequest = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  await page.route("**/orpc/wiki/ask", async (route) => {
    // 初回送信の待機中は、消える前の入力欄を編集できない。
    await firstRequest;
    await route.continue();
  });
  await input.press("Enter");
  await expect(input).not.toBeEditable();
  releaseFirst?.();
  await expect(parent.locator("[data-assistant-message]").last()).toContainText(
    "親の質問",
  );
  await page.unroute("**/orpc/wiki/ask");
  await expect(
    parent.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "分岐・経路グラフに切り替え" })
    .click();
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  await expect(graph).toContainText("親の質問");
  await askBranch(parent, "子の質問");
  await expect(sides).toHaveCount(2);
  const child = sides.nth(1);
  await expect(child.locator("[data-user-message]")).toHaveCount(1);
  await expect(child.locator("[data-assistant-message]").last()).toContainText(
    "子の質問",
  );
  await expect(
    child.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await expect(parent.locator("[data-assistant-message]").last()).toContainText(
    "親の質問",
  );
  await expect(graph.locator('[aria-current="location"]')).toContainText(
    "子の質問",
  );
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toHaveCount(2);
  await input.fill("親の下書き");
  await askBranch(child, "孫の質問");
  await expect(sides).toHaveCount(3);
  await expect(
    sides.last().locator("[data-assistant-message]").last(),
  ).toContainText("孫の質問");
  await expect(input).toHaveValue("親の下書き");
  await expect(graph.locator('[aria-current="location"]')).toContainText(
    "孫の質問",
  );
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toHaveCount(3);
  const original = graph
    .locator('[data-graph-kind="side-chat"]')
    .filter({ hasText: "親の質問" });
  await original.click();
  await expect(graph.locator('[aria-current="location"]')).toContainText(
    "親の質問",
  );
  await expect(sides).toHaveCount(3);
  await expect(input).toHaveValue("親の下書き");
  await child
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill("子の下書き");
  await askBranch(parent, "別経路の質問");
  await expect(sides).toHaveCount(2);
  await expect(
    sides.last().locator("[data-assistant-message]").last(),
  ).toContainText("別経路の質問");
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toHaveCount(4);
  await graph
    .locator('[data-graph-kind="side-chat"]')
    .filter({ hasText: "孫の質問" })
    .click();
  await expect(sides).toHaveCount(3);
  await expect(
    child.getByRole("textbox", { name: "サイドチャットのメッセージ" }),
  ).toHaveValue("子の下書き");
});

test("タスク概要のノートから開いた質問の分岐も子カラムを保持する（#1074）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post(`/orpc/${path}`, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  const { id: taskId } = await post("tasks/create", { name: "概要カラム確認" });
  const { id: chatId } = await post("chats/create", { taskId });
  await post("wiki/createScoped", {
    chatId,
    title: "概要ノート",
    aliases: [],
    body: "本文",
  });
  await page.goto(`/t/${taskId}#token=e2e-token`);
  await page.getByRole("button", { name: /概要ノート/ }).click();
  const note = page.getByRole("complementary", { name: "ノート" });
  await note.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const sides = page.getByRole("complementary", { name: "サイドチャット" });
  const parent = sides.first();
  const input = parent.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("概要からの質問");
  await input.press("Enter");
  await expect(parent.locator("[data-assistant-message]").last()).toContainText(
    "概要からの質問",
  );
  await expect(
    parent.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  // 狭い画面でも回答の操作から分岐し、生成失敗時は親カラムのまま。
  await page.setViewportSize({ width: 420, height: 850 });
  await input.scrollIntoViewIfNeeded();
  const fork = parent.getByRole("button", {
    name: "ここから分岐",
    exact: true,
  });
  await fork.click();
  await input.fill("概要からの子分岐");
  let apiCalls = 0;
  await page.route("**/orpc/chat/branch", async (route) => {
    apiCalls++;
    await route.abort();
  });
  await input.press("Enter");
  await expect(parent.getByRole("alert")).toBeVisible();
  await expect(sides).toHaveCount(1);
  expect(apiCalls).toBe(1);
  await expect(input).toHaveValue("概要からの子分岐");
  await page.unroute("**/orpc/chat/branch");
  await page.route("**/orpc/chat/branch", async (route) => {
    apiCalls++;
    await route.continue();
  });
  await input.press("Enter");
  await expect(sides).toHaveCount(2);
  await expect(
    sides.last().locator("[data-assistant-message]").last(),
  ).toContainText("概要からの子分岐");
  await expect(parent.locator("[data-assistant-message]").last()).toContainText(
    "概要からの質問",
  );
  expect(apiCalls).toBe(2);
  await expect(
    sides.last().getByRole("textbox", { name: "サイドチャットのメッセージ" }),
  ).toBeInViewport();
  await sides
    .last()
    .getByRole("button", { name: "サイドチャットを閉じる" })
    .click();
  await expect(sides).toHaveCount(1);
  await expect(input).toBeInViewport();
});
