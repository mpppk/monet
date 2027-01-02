import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const node = (root: Locator, id: string) =>
  root.locator(`.react-flow__node[data-id="${id}"]`);
const pane = (root: Locator) => root.locator(".react-flow__pane");

const expectReach = async (root: Locator, nodes: string[], edges: string[]) => {
  const ids = (kind: "node" | "edge", reach: "on" | "off") =>
    root
      .locator(`.react-flow__${kind}:has([data-reach="${reach}"])`)
      .evaluateAll((found) =>
        found.map((element) => element.getAttribute("data-id")).sort(),
      );
  await expect.poll(() => ids("node", "on")).toEqual(nodes);
  await expect.poll(() => ids("edge", "on")).toEqual(edges);
  const active = nodes.length > 0;
  expect(await ids("node", "off")).toHaveLength(active ? 8 - nodes.length : 0);
  expect(await ids("edge", "off")).toHaveLength(active ? 6 - edges.length : 0);
};

/** ホバーで変わってはいけないもの: 位置・線の形・表示範囲・選択。 */
const layout = (root: Locator) =>
  root.evaluate((element) => ({
    viewport: element
      .querySelector(".react-flow__viewport")
      ?.getAttribute("style"),
    nodes: [...element.querySelectorAll<HTMLElement>(".react-flow__node")].map(
      (entry) => [
        entry.dataset.id,
        entry.style.transform,
        entry.style.visibility,
        entry.classList.contains("selected"),
      ],
    ),
    edges: [...element.querySelectorAll(".react-flow__edge-path")].map((path) =>
      path.getAttribute("d"),
    ),
  }));

const assertHover = async (root: Locator) => {
  await pane(root).hover({ position: { x: 4, y: 4 } });
  await expectReach(root, [], []);
  const before = await layout(root);
  // ノードから次のノードへ直接移る。a と b、b と c は枠をまたぐ。
  await node(root, "c").hover();
  await expectReach(root, ["a", "b", "c"], ["ab", "bc"]);
  await node(root, "d").hover();
  await expectReach(root, ["a", "b", "d", "e"], ["ab", "bd", "ed"]);
  await node(root, "x").hover();
  await expectReach(root, ["x", "y"], ["xy", "yx"]);
  await node(root, "z").hover();
  await expectReach(root, ["z"], []);
  expect(await layout(root)).toEqual(before);
  await root.getByRole("button", { name: "枠: 処理" }).hover();
  await expectReach(root, [], []);
  await node(root, "c").hover();
  await expectReach(root, ["a", "b", "c"], ["ab", "bc"]);
  await pane(root).hover({ position: { x: 4, y: 4 } });
  await expectReach(root, [], []);
  expect(await layout(root)).toEqual(before);
};

const api = async <T>(page: Page, path: string, json: unknown): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).json;
};

test("関係図のノードにホバーすると、そこに着くノードと線を強調し、離れると戻す", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const shot = async (name: string) => {
    // 薄くする変化（150ms）が終わってから撮る。
    await page.waitForTimeout(250);
    await page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  };
  const task = await api<{ id: string }>(page, "tasks/create", {
    name: "経路の強調の検証",
  });
  const note = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "経路メモ",
    aliases: [],
    body: "概要",
  });
  const chat = await api<{ id: string }>(page, "chats/create", {
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 経路のある関係図");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const figure = main.getByRole("figure", { name: "経路の確認" });
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  await expect(figure.locator(".react-flow__edge")).toHaveCount(6);
  await shot("chat-idle");
  await assertHover(figure);

  // 全画面でも強調し、ノードを選んだあとも変わらない。
  await figure.getByRole("button", { name: "全画面で表示" }).click();
  const dialog = page.getByRole("dialog", { name: "経路の確認" });
  await expect(node(dialog, "c")).toBeVisible();
  await assertHover(dialog);
  await node(dialog, "d").click();
  await expect(
    dialog.getByRole("complementary", { name: "選んだ要素の詳細" }),
  ).toContainText("D");
  await assertHover(dialog);
  await node(dialog, "c").hover();
  await shot("fullscreen-hover");
  await dialog.getByRole("button", { name: "全画面表示を閉じる" }).click();
  await expect(dialog).toHaveCount(0);
  await expectReach(figure, [], []);

  // 選択中でも、選択と詳細を変えずに別のノードへの経路を強調する。
  const details = figure.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await node(figure, "d").click();
  await expect(details).toContainText("D");
  await assertHover(figure);
  await node(figure, "c").hover();
  await expect(node(figure, "d")).toHaveClass(/selected/);
  await expect(details).toContainText("D");
  await shot("chat-hover-selected");
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot("chat-hover-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  await main.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(note.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();

  // 図の一覧の縮小表示は操作を受けないので、強調もしない。
  await page.goto(`/t/${task.id}#token=e2e-token`);
  await page.getByRole("tab", { name: "図", exact: true }).click();
  const thumbnail = page
    .getByRole("list", { name: "タスクの図" })
    .getByRole("listitem")
    .first();
  await expect(node(thumbnail, "c")).toBeVisible();
  await node(thumbnail, "c").hover({ force: true });
  await expectReach(thumbnail, [], []);

  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await assertHover(page.getByRole("figure", { name: "経路の確認" }));

  // エディタでは、ホバーだけで未保存にならず、ドラッグしても強調と移動が両立する。
  await page.getByRole("button", { name: "関係図エディタで開く" }).click();
  const editor = page.getByRole("region", { name: "ノートの関係図" });
  const canvas = editor.getByRole("region", { name: "関係図キャンバス" });
  const save = editor.getByRole("button", { name: "図を保存" });
  await expect(node(canvas, "c")).toBeVisible();
  await assertHover(canvas);
  await expect(save).toBeDisabled();
  await node(canvas, "c").hover();
  await shot("editor-hover");
  const box = await node(canvas, "c").boundingBox();
  if (!box) throw new Error("C の座標がありません");
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 60, box.y + box.height / 2 - 30, { steps: 8 });
  await expectReach(canvas, ["a", "b", "c"], ["ab", "bc"]);
  await page.mouse.up();
  await expect(save).toBeEnabled();
  const moved = await node(canvas, "c").boundingBox();
  expect((moved?.x ?? 0) - box.x).toBeGreaterThan(20);
  await pane(canvas).hover({ position: { x: 4, y: 4 } });
  await expectReach(canvas, [], []);
});

test("サイドチャットとその別ウィンドウの関係図でも、ホバーで経路を強調する", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1100, height: 1000 });
  const chat = await api<{ id: string }>(page, "chats/create", {
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  await main.getByText("可視化の前の説明です。").selectText();
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("可視化の確認: 経路のある関係図");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");
  await expect(side.getByText("可視化の後の説明です。").last()).toBeVisible();
  await assertHover(side.getByRole("figure", { name: "経路の確認" }));

  await page.keyboard.press("ControlOrMeta+k");
  const [detached] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .getByRole("dialog", { name: "コマンドパレット" })
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  await assertHover(detached.getByRole("figure", { name: "経路の確認" }));
});

test("線の名前をホバー・クリック時だけ表示する設定でも、経路の強調と線の名前が互いに影響しない", async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 1440, height: 1100 });
  await page.addInitScript(() =>
    localStorage.setItem("monet.relationEdgeLabels", "active"),
  );
  const chat = await api<{ id: string }>(page, "chats/create", {
    agent: "claude-code",
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 経路のある関係図");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  // 線を選ぶと詳細が図の右側を隠すので、すべてのノードが見えたままの全画面で確かめる。
  await main
    .getByRole("figure", { name: "経路の確認" })
    .getByRole("button", { name: "全画面で表示" })
    .click();
  const figure = page.getByRole("dialog", { name: "経路の確認" });
  await expect(node(figure, "c")).toBeVisible();
  const labels = figure.locator(".relation-edge-label");
  await assertHover(figure);
  // ノードのホバーでは線の名前を出さない。
  await node(figure, "c").hover();
  await expectReach(figure, ["a", "b", "c"], ["ab", "bc"]);
  await expect(labels).toHaveCount(0);

  // 線のホバーでは名前だけを出し、経路は強調しない。
  const onEdge = async (id: string) => {
    const point = await figure
      .locator(`.react-flow__edge[data-id="${id}"] .react-flow__edge-path`)
      .evaluate((element) => {
        const line = element as SVGPathElement;
        const { x, y } = line
          .getPointAtLength(line.getTotalLength() * 0.3)
          .matrixTransform(line.getScreenCTM() ?? undefined);
        return { x, y };
      });
    await page.mouse.move(point.x, point.y);
  };
  await onEdge("bd");
  await expect(labels).toHaveText(["記録"]);
  await expectReach(figure, [], []);

  // 選んだ線の名前は残し、ホバー中の経路から外れていれば線と一緒に薄くする。
  await page.mouse.down();
  await page.mouse.up();
  await expect(
    figure.getByRole("complementary", { name: "選んだ要素の詳細" }),
  ).toContainText("記録");
  await assertHover(figure);
  await node(figure, "c").hover();
  await expect(labels).toHaveText(["記録"]);
  await expect(labels).toHaveAttribute("data-reach", "off");
  // 薄くする変化が終わり、ポインタを止めたままでも強調が続く。
  await page.waitForTimeout(500);
  await expectReach(figure, ["a", "b", "c"], ["ab", "bc"]);
  await page.screenshot({ path: testInfo.outputPath("labels-active.png") });
  await node(figure, "d").hover();
  await expect(labels).toHaveAttribute("data-reach", "on");
  await pane(figure).hover({ position: { x: 4, y: 4 } });
  await expect(labels).toHaveText(["記録"]);
  await expectReach(figure, [], []);
});
