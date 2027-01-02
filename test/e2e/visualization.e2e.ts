import type { Locator } from "@playwright/test";
import { expect, type Page, test } from "./fixtures.ts";

/** 会話・ノートの図を全画面で開き、Escape で元の場所に戻る。 */
const checkFullscreen = async (page: Page, figure: Locator, title: string) => {
  const button = figure.getByRole("button", { name: "全画面で表示" });
  await button.click();
  const dialog = page.getByRole("dialog", { name: title });
  await expect(dialog.getByRole("figure", { name: title })).toBeVisible();
  const box = await dialog.boundingBox();
  const viewport = await page.evaluate(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  expect(box).toEqual({ x: 0, y: 0, ...viewport });
  // 会話の一覧は、タスクの図の一覧から開いたときだけ出す
  await expect(
    dialog.getByRole("button", { name: /この図を使っている会話/ }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(button).toBeFocused();
};

// 水平な線は外接矩形の高さが 0 で toBeVisible にならないので、線の長さで確かめる。
const assertEdgeDrawn = (root: Locator) =>
  expect
    .poll(() =>
      root
        .locator(".react-flow__edge-path")
        .first()
        .evaluate((el) => (el as SVGPathElement).getTotalLength()),
    )
    .toBeGreaterThan(50);

test("会話の本文中に可視化を表示し、再読み込みとサイドチャットでも描画する", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  // 同じワーカーに残った未送信の別エージェントの会話を再利用しない。
  test.setTimeout(60000);
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "claude-code" } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const bar = main.getByRole("figure", { name: "月ごとの集計" });
  await expect(bar.getByRole("img", { name: "棒グラフ" })).toBeVisible();
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  const before = main.getByText("可視化の前の説明です。");
  await expect(before).toBeVisible();
  await expect(
    main.locator("[data-assistant-message]").last().locator("p, figcaption"),
  ).toContainText([
    "可視化の前の説明です。",
    "月ごとの集計",
    "可視化の後の説明です。",
  ]);
  await bar.getByText("データを表示").click();
  await expect(
    bar.getByRole("cell", { name: "10", exact: true }),
  ).toBeVisible();
  await bar.getByRole("button", { name: "東" }).click();
  await expect(bar.getByRole("button", { name: "東" })).toHaveAttribute(
    "aria-pressed",
    "false",
  );
  await expect(bar.getByRole("cell", { name: "10", exact: true })).toHaveCount(
    0,
  );
  await expect(main.getByText("可視化の後の説明です。")).toHaveCount(1);
  await page.screenshot({
    path: testInfo.outputPath("visualization-main.png"),
  });
  await checkFullscreen(page, bar, "月ごとの集計");
  await page.reload();
  await expect(bar).toBeVisible();

  await before.scrollIntoViewIfNeeded();
  await before.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideComposer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideComposer.fill("可視化の確認: 折れ線");
  await sideComposer.press("Enter");
  await expect(side.getByRole("img", { name: "折れ線グラフ" })).toBeVisible();
  await checkFullscreen(
    page,
    side.getByRole("figure", { name: "月ごとの集計" }),
    "月ごとの集計",
  );
  // 全画面を閉じても、サイドチャットは開いたまま
  await expect(side).toBeVisible();
  const flow = side.getByRole("figure", { name: "集計の流れ" });
  await expect(
    flow.locator("svg.flowchart").filter({ hasText: "受付" }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(side.getByText("可視化の後の説明です。")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("visualization-side.png"),
  });

  const node = flow.locator(".node").first();
  await node.click();
  const tools = side.getByRole("toolbar", { name: "選択範囲の操作" });
  await expect(tools).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(tools).toBeHidden();
  await flow.locator(".edgePaths path").click({ force: true });
  await expect(tools).toBeVisible();
  await expect(tools.getByText("ノートを作成")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  const beforeBranch = page.url();
  const branch = main.getByRole("button", {
    name: "ここから分岐",
    exact: true,
  });
  await branch.click();
  const menu = page.getByRole("dialog", { name: "ここから分岐" });
  if (await menu.isVisible()) {
    await menu
      .getByRole("button", { name: /新しい分岐を作成$/ })
      .first()
      .click();
  }
  await composer.fill("図の説明を続けて");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(beforeBranch);
  await expect(main.getByText("了解: 図の説明を続けて")).toBeVisible();
  if (!(await bar.isVisible()))
    await main
      .getByRole("button", { name: /^回答を開く/ })
      .first()
      .click();
  await expect(bar).toBeVisible();
});

test("フロー図を全画面から引用し、線と文章の質問をまとめて送って再表示する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "claude-code" } },
  });
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("フロー図の確認");
  await input.press("Enter");
  const chart = page.locator("svg.flowchart").first();
  const node = chart.locator(".node").first();
  await expect(node).toBeVisible({ timeout: 15000 });
  const tools = page.getByRole("toolbar", { name: "選択範囲の操作" });
  const ask = async () => {
    await tools.getByText("質問", { exact: true }).click();
    await tools.getByText("この会話で続ける").click();
  };
  const box = await node.boundingBox();
  if (!box) return expect(box).not.toBeNull();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(box.x + 22, box.y + 10, { steps: 4 });
  await page.mouse.up();
  await expect(tools).toBeHidden();
  await page.getByRole("button", { name: "View fullscreen" }).click();
  await page
    .locator('[data-streamdown="mermaid-fullscreen"] .node')
    .first()
    .click();
  await ask();
  await input.fill("入口は？");
  await chart.locator(".edgeLabel").first().click();
  await ask();
  await page.getByRole("textbox", { name: "質問 2" }).fill("向きは？");
  await page.getByText("処理の流れです。", { exact: true }).evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await ask();
  const third = page.getByRole("textbox", { name: "質問 3" });
  await third.fill("概要は？");
  await third.press("Enter");
  const answer = page.locator("[data-assistant-message]").last();
  await expect(answer).toContainText(
    "受付 (id=input_a) → 集計 (id=end_b)（確認）",
  );
  await page.reload();
  await expect(page.locator("blockquote")).toHaveText([
    "図のノード『受付』",
    "図の線『受付 → 集計』",
    "処理の流れです。",
  ]);
  await page.getByRole("button", { name: "引用元を表示" }).nth(1).click();
  await expect(chart.locator(".edgePaths [data-diagram-flash]")).toHaveCount(1);
});

test("visualize ツールで関係図を表示し、ノートに保存して関係図エディタで開ける", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  const api = async <T>(path: string, json: Record<string, unknown>) => {
    const r = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(r.ok(), await r.text()).toBe(true);
    return ((await r.json()) as { json: T }).json;
  };
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const task = await api<{ id: string }>("tasks/create", {
    name: "関係図 visualize 確認",
  });
  const note = await api<{ id: string }>("wiki/create", {
    taskId: task.id,
    title: "構成メモ",
    aliases: [],
    body: "概要",
  });
  const chat = await api<{ id: string }>("chats/create", {
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 関係図");
  await composer.press("Enter");
  const figure = page.getByRole("figure", { name: "サービス構成図" });
  await expect(figure).toBeVisible();
  const chatWeb = figure.getByRole("button", { name: "Web UI" });
  const chatApi = figure.getByRole("button", { name: "API サーバ" });
  await expect(chatWeb).toBeVisible();
  await expect(chatApi).toBeVisible();
  await assertEdgeDrawn(figure);
  const chatWebBox = await chatWeb.boundingBox();
  const chatApiBox = await chatApi.boundingBox();
  expect(chatWebBox).not.toBeNull();
  expect(chatApiBox).not.toBeNull();
  if (chatWebBox && chatApiBox) {
    expect(Math.abs(chatWebBox.x - chatApiBox.x)).toBeGreaterThan(100);
  }
  await figure.getByText("データを表示").click();
  await expect(figure.getByRole("cell", { name: "oRPC で呼ぶ" })).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("relation-chat.png"),
  });

  await page.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(note.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();

  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const embedded = page.getByRole("figure", { name: "サービス構成図" });
  await expect(embedded).toBeVisible();
  await assertEdgeDrawn(embedded);
  await checkFullscreen(page, embedded, "サービス構成図");
  await page.screenshot({
    path: testInfo.outputPath("relation-note.png"),
  });
  await page.getByRole("button", { name: "関係図エディタで開く" }).click();
  const editor = page.getByRole("region", { name: "ノートの関係図" });
  await expect(editor).toBeVisible();
  await expect(editor.getByRole("textbox", { name: "図の名前" })).toHaveValue(
    "サービス構成図",
  );
  const editorWeb = editor.getByRole("button", { name: "Web UI" });
  const editorApi = editor.getByRole("button", { name: "API サーバ" });
  await expect(editorWeb).toBeVisible();
  await expect(editorApi).toBeVisible();
  const editorWebBox = await editorWeb.boundingBox();
  const editorApiBox = await editorApi.boundingBox();
  expect(editorWebBox).not.toBeNull();
  expect(editorApiBox).not.toBeNull();
  if (editorWebBox && editorApiBox) {
    expect(Math.abs(editorWebBox.x - editorApiBox.x)).toBeGreaterThan(100);
  }
  await page.screenshot({
    path: testInfo.outputPath("relation-editor.png"),
  });
});

test("関係図を色分けし、ノードや線を選ぶと右側に詳細を表示する", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const api = async <T>(path: string, json: unknown): Promise<T> => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const task = await api<{ id: string }>("tasks/create", {
    name: "色分けした関係図の検証",
  });
  const note = await api<{ id: string }>("wiki/create", {
    taskId: task.id,
    title: "配送メモ",
    aliases: [],
    body: "概要",
  });
  const chat = await api<{ id: string }>("chats/create", {
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 色分けした関係図");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const figure = main.getByRole("figure", { name: "配送の関係図" });
  await expect(figure).toBeVisible();

  const longName = "受注を受け付けて在庫を引き当てるサービス";
  const nodeIn = (root: Locator, id: string) =>
    root.locator(`.react-flow__node[data-id="${id}"]`);
  const edgeIn = (root: Locator, id: string) =>
    root.locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`);
  const cardColor = (root: Locator, id: string) =>
    nodeIn(root, id)
      .locator("> div")
      .evaluate((el) => getComputedStyle(el).borderTopColor);
  const assertColors = async (root: Locator) => {
    await expect(
      root.getByRole("list", { name: "色分け" }).getByRole("listitem"),
    ).toHaveText(["社内", "社外"]);
    const [order, stock, carrier, rest] = await Promise.all(
      ["order", "stock", "carrier", "rest"].map((id) => cardColor(root, id)),
    );
    expect(stock).toBe(order);
    expect(new Set([order, carrier, rest]).size).toBe(3);
    const stroke = (id: string) =>
      edgeIn(root, id).evaluate((el) => getComputedStyle(el).stroke);
    expect(await stroke("e2")).toBe(carrier);
    expect(await stroke("e1")).not.toBe(order);
    expect(await stroke("e1")).not.toBe(carrier);
    // 根拠は 0 件なら出さず、あるときだけ件数を出す。
    await expect(root.getByText("根拠 0件")).toHaveCount(0);
    await expect(nodeIn(root, "stock")).toContainText("根拠 1件");
    await expect(nodeIn(root, "rest")).toContainText("推論");
  };
  await assertColors(figure);

  // 右端のノードを選んでも、開いた詳細の下に隠れない。閉じると元の位置に戻る。
  const details = figure.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  const canvas = figure.getByRole("region", { name: "関係図キャンバス" });
  const carrier = nodeIn(figure, "carrier");
  const home = await carrier.boundingBox();
  await carrier.click();
  await expect(details).toContainText("配送会社");
  const inside = async () => {
    const [node, area, panel] = await Promise.all([
      carrier.boundingBox(),
      canvas.boundingBox(),
      details.boundingBox(),
    ]);
    if (!node || !area || !panel) return false;
    return (
      node.x >= area.x &&
      node.x + node.width <= area.x + area.width &&
      area.x + area.width <= panel.x + 1
    );
  };
  await expect.poll(inside).toBe(true);
  await page.screenshot({ path: testInfo.outputPath("details-node.png") });
  await details.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(details).toHaveCount(0);
  await expect
    .poll(async () => Math.round((await carrier.boundingBox())?.x ?? 0))
    .toBe(Math.round(home?.x ?? -1));

  // 図では切れる名前と、説明・つながりを読める。つながりから線へ移れる。
  await nodeIn(figure, "order").click();
  await expect(details.getByText(longName, { exact: true })).toBeVisible();
  await expect(details).toContainText("社内");
  await expect(details).toContainText("夜間は翌朝に回す。");
  await details.getByRole("button", { name: "→ 在庫" }).click();
  await expect(details).toContainText("引き当て");
  await details.getByRole("button", { name: "在庫", exact: true }).click();
  await expect(details).toContainText("在庫は倉庫ごとに持つ");

  // 線そのものと、線の名前のどちらからも開ける。
  await details.getByRole("button", { name: "詳細を閉じる" }).click();
  await edgeIn(figure, "e3").click({ force: true });
  await expect(details).toContainText("推測、または根拠未確認");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await figure.locator(".relation-edge-label", { hasText: "出荷" }).click();
  await expect(details).toContainText("1 日 2 回まとめて送る。");
  await page.screenshot({ path: testInfo.outputPath("details-edge.png") });
  // 余白を押すと閉じる。
  await canvas.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } });
  await expect(details).toHaveCount(0);

  // キーボードだけでも開いて閉じられる。
  await figure
    .locator('.react-flow__edge[data-id="e2"]')
    .evaluate((el) => (el as SVGElement).focus());
  await page.keyboard.press("Enter");
  await expect(details).toContainText("出荷を依頼");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);

  await figure.getByText("データを表示").click();
  await expect(
    figure.getByRole("cell", { name: "1 日 2 回まとめて送る。" }),
  ).toBeVisible();
  await expect(
    figure.getByRole("cell", { name: "社外", exact: true }),
  ).toHaveCount(2);
  await figure.getByText("データを表示").click();

  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await assertColors(figure);
  await nodeIn(figure, "order").click();
  await expect(details).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("details-dark.png") });
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // 保存した図でも、分類と説明を保って同じように読める。
  await main.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(note.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const embedded = page.getByRole("figure", { name: "配送の関係図" });
  await expect(embedded).toBeVisible();
  await assertColors(embedded);
  await nodeIn(embedded, "order").click();
  await expect(
    embedded.getByRole("complementary", { name: "選んだ要素の詳細" }),
  ).toContainText("夜間は翌朝に回す。");

  // 編集画面では分類と説明を変えられる。
  await page.getByRole("button", { name: "関係図エディタで開く" }).click();
  const editor = page.getByRole("region", { name: "ノートの関係図" });
  await expect(editor).toBeVisible();
  await assertColors(editor);
  await nodeIn(editor, "rest").click();
  const inspector = editor.getByRole("complementary", {
    name: "関係図のインスペクター",
  });
  await inspector.getByRole("combobox", { name: "グループ" }).fill("社外");
  await inspector.getByRole("textbox", { name: "説明" }).fill("担当は未定。");
  await nodeIn(editor, "carrier").click();
  expect(await cardColor(editor, "rest")).toBe(
    await editor
      .getByRole("list", { name: "色分け" })
      .getByRole("listitem")
      .nth(1)
      .locator("span")
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor),
  );
  await page.screenshot({ path: testInfo.outputPath("editor.png") });
  await editor.getByRole("button", { name: "図を保存" }).click();
  await expect(editor.getByRole("button", { name: "図を保存" })).toBeDisabled();
  await nodeIn(editor, "rest").click();
  await expect(inspector.getByRole("textbox", { name: "説明" })).toHaveValue(
    "担当は未定。",
  );
  await expect(
    inspector.getByRole("combobox", { name: "グループ" }),
  ).toHaveValue("社外");
});

test("幅の狭いサイドチャットでは、関係図の詳細を図の下に表示する", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1100, height: 1000 });
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "claude-code" } },
  });
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const before = main.getByText("可視化の前の説明です。");
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  await before.selectText();
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("可視化の確認: 色分けした関係図");
  // 開いた直後は、分岐元の設定を読み込み終えるまで送信できない。
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");
  const figure = side.getByRole("figure", { name: "配送の関係図" });
  await expect(figure).toBeVisible();
  await figure.locator('.react-flow__node[data-id="order"]').click();
  const details = figure.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await expect(details).toContainText("夜間は翌朝に回す。");
  const [area, panel] = await Promise.all([
    figure.getByRole("region", { name: "関係図キャンバス" }).boundingBox(),
    details.boundingBox(),
  ]);
  if (!area || !panel) throw new Error("詳細の座標がありません");
  expect(panel.y).toBeGreaterThanOrEqual(area.y + area.height - 1);
  expect(Math.abs(panel.width - area.width)).toBeLessThan(3);
  // 下に開いても画面の中に見える。
  await expect(details.getByText("夜間は翌朝に回す。")).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath("details-side.png") });
  // Escape は詳細だけを閉じ、サイドチャットは残す。
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(side).toBeVisible();
  // 線を押すとフォーカスはサイドチャットの枠に移る。そこからも閉じられる。
  await figure.locator(".relation-edge-label", { hasText: "出荷" }).click();
  await expect(details).toContainText("1 日 2 回まとめて送る。");
  await expect(side).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(side).toBeVisible();
  // 入力欄の Escape では閉じない。
  await figure.locator('.react-flow__node[data-id="order"]').click();
  await expect(details).toBeVisible();
  await input.focus();
  await page.keyboard.press("Escape");
  await expect(details).toBeVisible();
});
