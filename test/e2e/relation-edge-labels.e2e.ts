import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const TOKEN = "e2e-token";
const ALWAYS = "常に表示";
const ACTIVE = "ホバー・クリック時のみ表示";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};

const openSettings = async (page: Page) => {
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  return page
    .getByRole("dialog", { name: "一般" })
    .getByRole("group", { name: "関係図の線の名前" });
};
const choose = async (page: Page, name: string) => {
  const group = await openSettings(page);
  await group.getByRole("radio", { name }).check();
  await page.keyboard.press("Escape");
  await expect(group).toHaveCount(0);
  // 閉じたボタンの上にポインタが残らないようにする
  await page.mouse.move(0, 0);
};

const labels = (root: Locator) => root.locator(".relation-edge-label");
const edge = (root: Locator, id: string) =>
  root.locator(`.react-flow__edge[data-id="${id}"]`);
const node = (root: Locator, id: string) =>
  root.locator(`.react-flow__node[data-id="${id}"]`);
const path = (root: Locator, id: string) =>
  edge(root, id).locator(".react-flow__edge-path");

/** 線の上の点（割合）の画面上の座標。 */
const pointOn = (root: Locator, id: string, ratio: number) =>
  path(root, id).evaluate((element, at) => {
    const line = element as SVGPathElement;
    const point = line
      .getPointAtLength(line.getTotalLength() * at)
      .matrixTransform(line.getScreenCTM() ?? undefined);
    return { x: point.x, y: point.y };
  }, ratio);
const moveOnEdge = async (
  page: Page,
  root: Locator,
  id: string,
  ratio: number,
) => {
  const { x, y } = await pointOn(root, id, ratio);
  await page.mouse.move(x, y);
  return { x, y };
};
/** 線に乗せる。座標を読んだ後に図がスクロールなどで動いたら、乗るまでやり直す。 */
const hoverEdge = (page: Page, root: Locator, id: string, ratio = 0.15) =>
  expect(async () => {
    const point = await moveOnEdge(page, root, id, ratio);
    // 別ウィンドウでは :hover が付かないので、ポインタの位置にある要素で確かめる。
    expect(
      await edge(root, id).evaluate(
        (element, { x, y }) =>
          element.contains(element.ownerDocument.elementFromPoint(x, y)),
        point,
      ),
    ).toBe(true);
  }).toPass({ timeout: 5_000 });
const clickEdge = async (page: Page, root: Locator, id: string) => {
  await hoverEdge(page, root, id);
  await page.mouse.down();
  await page.mouse.up();
};
/** ノードの位置と線の形。表示を切り替えても変わらない。 */
const layout = (root: Locator) =>
  root.evaluate((element) =>
    [
      ...element.querySelectorAll<HTMLElement>(
        ".react-flow__node, .react-flow__viewport",
      ),
    ]
      .map((item) => item.style.transform)
      .concat(
        [...element.querySelectorAll(".react-flow__edge-path")].map(
          (item) => item.getAttribute("d") ?? "",
        ),
      ),
  );

const sendChart = async (input: Locator) => {
  await input.fill("可視化の確認: 色分けした関係図");
  await expect(input).toHaveValue("可視化の確認: 色分けした関係図");
  await input.press("Enter");
};

test("関係図の線の名前を、常に表示するかホバー・クリック時だけ表示するか選べる", async ({
  page,
}, info) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const task = await api<{ id: string }>(page, "tasks/create", {
    name: "線の名前の検証",
  });
  const note = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "配送メモ",
    aliases: [],
    body: "概要",
  });
  const chat = await api<{ id: string }>(page, "chats/create", {
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=${TOKEN}`);
  await sendChart(
    page.getByRole("textbox", { name: "メッセージ", exact: true }),
  );
  const main = page.getByRole("region", { name: "メインのチャット" });
  const figure = main.getByRole("figure", { name: "配送の関係図" });

  // 未設定では、これまでどおり常に表示する。名前の無い線（e3）には出さない。
  await expect(labels(figure)).toHaveText(["引き当て", "出荷を依頼"]);
  await expect(
    (await openSettings(page)).getByRole("radio", { name: ALWAYS }),
  ).toBeChecked();
  await page.screenshot({ path: info.outputPath("settings.png") });
  await page.keyboard.press("Escape");
  await figure.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("always.png") });
  const before = await layout(figure);

  // 切り替えると開いている図にすぐ反映し、線と配置はそのまま残る。
  await choose(page, ACTIVE);
  await expect(labels(figure)).toHaveCount(0);
  await expect(figure.locator(".react-flow__edge-path")).toHaveCount(3);
  expect(await layout(figure)).toEqual(before);
  await page.screenshot({ path: info.outputPath("active-idle.png") });

  // ホバー中の線の名前だけを出す。線から名前の上へ移っても消えない。
  await hoverEdge(page, figure, "e1");
  await expect(labels(figure)).toHaveText(["引き当て"]);
  expect(await layout(figure)).toEqual(before);
  await page.screenshot({ path: info.outputPath("active-hover.png") });
  for (const ratio of [0.2, 0.25, 0.3, 0.35, 0.4, 0.45, 0.5])
    await moveOnEdge(page, figure, "e1", ratio);
  const box = await labels(figure).boundingBox();
  if (!box) throw new Error("線の名前の座標がありません");
  await page.mouse.move(box.x + 3, box.y + 3);
  await expect(labels(figure)).toHaveText(["引き当て"]);
  await hoverEdge(page, figure, "e2");
  await expect(labels(figure)).toHaveText(["出荷を依頼"]);
  await hoverEdge(page, figure, "e3");
  await expect(labels(figure)).toHaveCount(0);
  await node(figure, "stock").hover();
  await expect(labels(figure)).toHaveCount(0);

  // 選択中は離れても残り、ほかの線のホバーとは別々に出る。
  const details = figure.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await clickEdge(page, figure, "e1");
  await expect(details).toContainText("引き当て");
  await page.mouse.move(0, 0);
  await expect(labels(figure)).toHaveText(["引き当て"]);
  await page.screenshot({ path: info.outputPath("active-selected.png") });
  await hoverEdge(page, figure, "e2");
  await expect(labels(figure)).toHaveCount(2);
  // 選択を外しても、ホバー中の線の名前は残る。離れると消える。
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(labels(figure)).toHaveCount(0);
  await hoverEdge(page, figure, "e2");
  await labels(figure).click();
  await expect(details).toContainText("出荷を依頼");
  await node(figure, "stock").click();
  await expect(details).toContainText("在庫は倉庫ごとに持つ");
  await expect(labels(figure)).toHaveCount(0);
  // 名前の無い線も選べる。
  await details.getByRole("button", { name: "詳細を閉じる" }).click();
  await expect(details).toHaveCount(0);
  await clickEdge(page, figure, "e3");
  await expect(details).toContainText("推測、または根拠未確認");
  await expect(labels(figure)).toHaveCount(0);

  // 再読み込みしても設定を保つ。
  await page.reload();
  await expect(node(figure, "stock")).toBeVisible();
  await expect(figure.locator(".react-flow__edge-path")).toHaveCount(3);
  await expect(labels(figure)).toHaveCount(0);

  // 全画面でも同じ。
  await figure.getByRole("button", { name: "全画面で表示" }).click();
  const full = page.getByRole("dialog", { name: "配送の関係図" });
  await expect(node(full, "stock")).toBeVisible();
  await expect(labels(full)).toHaveCount(0);
  await hoverEdge(page, full, "e1");
  await expect(labels(full)).toHaveText(["引き当て"]);
  await clickEdge(page, full, "e1");
  await page.mouse.move(0, 0);
  await expect(labels(full)).toHaveText(["引き当て"]);
  await page.screenshot({ path: info.outputPath("fullscreen.png") });
  await page.keyboard.press("Escape");
  await expect(labels(full)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(full).toHaveCount(0);

  // ノートに埋め込んだ図とエディタでも同じ。
  await main.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(note.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=${TOKEN}`);
  const embedded = page.getByRole("figure", { name: "配送の関係図" });
  await expect(node(embedded, "stock")).toBeVisible();
  await expect(labels(embedded)).toHaveCount(0);
  await hoverEdge(page, embedded, "e1");
  await expect(labels(embedded)).toHaveText(["引き当て"]);

  await page.getByRole("button", { name: "関係図エディタで開く" }).click();
  const editor = page.getByRole("region", { name: "ノートの関係図" });
  const canvas = editor.getByRole("region", { name: "関係図キャンバス" });
  const save = editor.getByRole("button", { name: "図を保存" });
  await expect(node(canvas, "stock")).toBeVisible();
  await expect(labels(canvas)).toHaveCount(0);
  await hoverEdge(page, canvas, "e1");
  await expect(labels(canvas)).toHaveText(["引き当て"]);
  // ホバーだけでは未保存にならない。
  await expect(save).toBeDisabled();

  // 選んだ線の名前を編集すると、表示中の名前に反映する。
  await clickEdge(page, canvas, "e1");
  const inspector = editor.getByRole("complementary", {
    name: "関係図のインスペクター",
  });
  await inspector
    .getByRole("textbox", { name: "要素の名前" })
    .fill("在庫を確保");
  await page.mouse.move(0, 0);
  await expect(labels(canvas)).toHaveText(["在庫を確保"]);
  // Shift で線を足すと、選んだ線の名前をどちらも出す。
  await page.keyboard.down("Shift");
  await clickEdge(page, canvas, "e2");
  await page.keyboard.up("Shift");
  await page.mouse.move(0, 0);
  await expect(labels(canvas)).toHaveCount(2);
  await canvas.locator(".react-flow__pane").click({ position: { x: 8, y: 8 } });
  await page.mouse.move(0, 0);
  await expect(labels(canvas)).toHaveCount(0);

  // ノードをドラッグで動かせて、線も付いてくる。
  const shape = await path(canvas, "e1").getAttribute("d");
  const stock = await node(canvas, "stock").boundingBox();
  if (!stock) throw new Error("ノードの座標がありません");
  await page.mouse.move(stock.x + 20, stock.y + 20);
  await page.mouse.down();
  await page.mouse.move(stock.x + 50, stock.y + 70, { steps: 10 });
  await page.mouse.up();
  await page.mouse.move(0, 0);
  expect(await path(canvas, "e1").getAttribute("d")).not.toBe(shape);
  await expect(labels(canvas)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("editor.png") });
  await save.click();
  await expect(save).toBeDisabled();

  // ほかのタブで戻しても反映する。
  const other = await page.context().newPage();
  await other.goto(`/c/${chat.id}#token=${TOKEN}`);
  await choose(other, ALWAYS);
  await expect(labels(canvas)).toHaveCount(2);
  await other.close();
});

test("混み合って省いた線の名前も、ホバー中は表示し、ノードの操作を妨げない", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "混み合った関係図",
  });
  const { id: noteId } = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "混雑メモ",
    body: "概要",
    aliases: [],
  });
  const graph = await api<{ id: string }>(page, "visualization/create", {
    noteId,
    taskId,
    data: {
      kind: "relation",
      title: "混み合った図",
      // 名前を置くすき間が無い、8 列 × 14 行の格子
      nodes: Array.from({ length: 112 }, (_, i) => ({
        id: `n${i}`,
        label: `部品${i}`,
        x: 16 + (i % 8) * 160,
        y: 16 + Math.floor(i / 8) * 62,
      })),
      edges: [{ id: "busy", from: "n58", to: "n61", label: "部品をまとめる" }],
    },
  });
  await page.goto(
    `/t/${taskId}/wiki/${noteId}?graph=${graph.id}#token=${TOKEN}`,
  );
  const canvas = page.getByRole("region", { name: "関係図キャンバス" });
  await expect(node(canvas, "n58")).toBeVisible();
  await expect(path(canvas, "busy")).toHaveCount(1);
  await expect(labels(canvas)).toHaveCount(0);

  await page.evaluate(() =>
    localStorage.setItem("monet.relationEdgeLabels", "active"),
  );
  await page.reload();
  await expect(node(canvas, "n58")).toBeVisible();
  await expect(labels(canvas)).toHaveCount(0);
  await hoverEdge(page, canvas, "busy", 0.02);
  await expect(labels(canvas)).toHaveText(["部品をまとめる"]);
  await page.screenshot({ path: info.outputPath("crowded.png") });
  await page.mouse.move(0, 0);
  await expect(labels(canvas)).toHaveCount(0);

  // 選択中に重ねて出した名前の下にあるノードも押せる。
  await edge(canvas, "busy").evaluate((el) => (el as SVGElement).focus());
  await page.keyboard.press("Enter");
  await expect(labels(canvas)).toHaveText(["部品をまとめる"]);
  const box = await labels(canvas).boundingBox();
  if (!box) throw new Error("線の名前の座標がありません");
  await page.mouse.click(box.x + 4, box.y + box.height / 2);
  await expect(canvas.locator(".react-flow__node.selected")).toHaveCount(1);
  await page.mouse.move(0, 0);
  await expect(labels(canvas)).toHaveCount(0);
});

test("サイドチャットと別ウィンドウの関係図でも、線の名前の設定が効く", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const chat = await api<{ id: string }>(page, "chats/create", {
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=${TOKEN}`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  await choose(page, ACTIVE);
  await main.getByText("可視化の前の説明です。").selectText();
  const tools = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await tools.getByRole("button", { name: "質問", exact: true }).click();
  await tools.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("可視化の確認: 色分けした関係図");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");

  const check = async (target: Page) => {
    const figure = target.getByRole("figure", { name: "配送の関係図" });
    await expect(node(figure, "stock")).toBeVisible();
    await figure.scrollIntoViewIfNeeded();
    await expect(labels(figure)).toHaveCount(0);
    await hoverEdge(target, figure, "e1");
    await expect(labels(figure)).toHaveText(["引き当て"]);
    await target.mouse.move(0, 0);
    await expect(labels(figure)).toHaveCount(0);
    await clickEdge(target, figure, "e1");
    await target.mouse.move(0, 0);
    await expect(labels(figure)).toHaveText(["引き当て"]);
    return figure;
  };
  await expect(side.getByText("可視化の後の説明です。")).toBeVisible();
  await check(page);
  await page.screenshot({ path: info.outputPath("side.png") });
  // 選択は別ウィンドウにも引き継ぐので、外しておく。
  await page.keyboard.press("Escape");

  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    (async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "コマンドパレット" });
      await palette.getByRole("combobox").fill("ポップアウト");
      await palette
        .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
        .click();
    })(),
  ]);
  const figure = await check(popup);
  await popup.screenshot({ path: info.outputPath("popup.png") });
  // メインの画面で変えた設定が、別ウィンドウにもすぐ届く。
  await choose(page, ALWAYS);
  await expect(labels(figure)).toHaveCount(2);
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
});
