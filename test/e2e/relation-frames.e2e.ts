import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures.ts";

const node = (root: Locator, id: string) =>
  root.locator(`.react-flow__node[data-id="${id}"]`);
const frame = (root: Locator, name: string) =>
  root.locator(`.react-flow__node[data-id="monet-frame:${name}"]`);
const edges = (root: Locator) => root.locator(".react-flow__edge");
const title = (root: Locator, name: string) =>
  root.getByRole("button", { name: `枠: ${name}`, exact: true });

/** 枠が ids のノードをすべて囲み、ほかのノードには重ならない。 */
const assertEncloses = async (root: Locator, name: string, ids: string[]) => {
  await expect(frame(root, name)).toBeVisible();
  await expect
    .poll(() =>
      frame(root, name).evaluate((element, members) => {
        const box = element.getBoundingClientRect();
        const nodes =
          element.parentElement?.querySelectorAll<HTMLElement>(
            ".react-flow__node-relation",
          ) ?? [];
        return [...nodes].every((entry) => {
          const rect = entry.getBoundingClientRect();
          const inside =
            rect.left >= box.left &&
            rect.right <= box.right &&
            rect.top >= box.top &&
            rect.bottom <= box.bottom;
          const apart =
            rect.left >= box.right ||
            rect.right <= box.left ||
            rect.top >= box.bottom ||
            rect.bottom <= box.top;
          return members.includes(entry.dataset.id ?? "") ? inside : apart;
        });
      }, ids),
    )
    .toBe(true);
};

const drag = async (page: Page, target: Locator, dx: number, dy: number) => {
  const box = await target.boundingBox();
  if (!box) throw new Error("ドラッグする要素の座標がありません");
  const x = box.x + Math.min(20, box.width / 2);
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx, y + dy, { steps: 12 });
  await page.mouse.up();
};

test("関係図のノードを枠で囲み、会話・ノート・一覧で表示し、編集して保存・再読込できる", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1440, height: 1100 });
  const api = async <T>(path: string, json: unknown): Promise<T> => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).json;
  };
  const shot = (name: string) =>
    page.screenshot({ path: testInfo.outputPath(`${name}.png`) });
  const task = await api<{ id: string }>("tasks/create", {
    name: "枠のある関係図の検証",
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

  // 会話の中の図
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("可視化の確認: 枠のある関係図");
  await composer.press("Enter");
  const main = page.getByRole("region", { name: "メインのチャット" });
  const figure = main.getByRole("figure", { name: "システム構成の枠" });
  await assertEncloses(figure, "画面", ["web", "app"]);
  await assertEncloses(figure, "サーバ", ["api", "db", "job"]);
  await expect(edges(figure)).toHaveCount(4);
  const details = figure.getByRole("complementary", {
    name: "選んだ要素の詳細",
  });
  await node(figure, "db").click();
  await expect(details).toContainText("枠: サーバ");
  await shot("chat");
  // 枠の名前を押しても図は動かず、余白と同じく詳細を閉じる（「画面」は、DB が見えるよう図を寄せて隠れている）。
  await title(figure, "サーバ").click();
  await expect(details).toHaveCount(0);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await shot("chat-dark");
  await page.evaluate(() => document.documentElement.classList.remove("dark"));

  // ノートに保存した図とエディタ
  await main.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(note.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();

  // タスクの図の一覧のサムネイル
  await page.goto(`/t/${task.id}#token=e2e-token`);
  await page.getByRole("tab", { name: "図", exact: true }).click();
  const thumbnail = page
    .getByRole("list", { name: "タスクの図" })
    .getByRole("listitem")
    .first();
  await assertEncloses(thumbnail, "画面", ["web", "app"]);
  await assertEncloses(thumbnail, "サーバ", ["api", "db", "job"]);
  await shot("thumbnail");

  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const embedded = page.getByRole("figure", { name: "システム構成の枠" });
  await assertEncloses(embedded, "サーバ", ["api", "db", "job"]);
  await page.getByRole("button", { name: "関係図エディタで開く" }).click();
  const editor = page.getByRole("region", { name: "ノートの関係図" });
  const inspector = editor.getByRole("complementary", {
    name: "関係図のインスペクター",
  });
  const save = editor.getByRole("button", { name: "図を保存" });
  await assertEncloses(editor, "画面", ["web", "app"]);

  // 枠を動かすと中のノードだけが同じだけ動く。
  const canvas = editor.getByRole("region", { name: "関係図キャンバス" });
  const place = async (id: string) => {
    const box = await node(canvas, id).boundingBox();
    if (!box) throw new Error(`${id} の座標がありません`);
    return box;
  };
  await expect(node(canvas, "web")).toBeVisible();
  const before = {
    web: await place("web"),
    app: await place("app"),
    api: await place("api"),
  };
  await drag(page, title(canvas, "画面"), 60, 30);
  const after = {
    web: await place("web"),
    app: await place("app"),
    api: await place("api"),
  };
  expect(after.web.x - before.web.x).toBeGreaterThan(30);
  expect(after.app.x - before.app.x).toBeCloseTo(after.web.x - before.web.x, 0);
  expect(after.app.y - before.app.y).toBeCloseTo(after.web.y - before.web.y, 0);
  expect(after.api.x).toBeCloseTo(before.api.x, 0);
  await expect(save).toBeEnabled();

  // 名前を変える。使っている名前や空の名前にはできない。
  await title(canvas, "画面").click();
  const name = inspector.getByRole("textbox", { name: "枠の名前" });
  await name.fill("サーバ");
  await expect(inspector.getByRole("alert")).toContainText("同じ名前の枠");
  await expect(title(canvas, "画面")).toBeVisible();
  await name.fill("");
  await expect(inspector.getByRole("alert")).toContainText("入力してください");
  await name.pressSequentially("Front End");
  await expect(name).toHaveValue("Front End");
  await expect(title(canvas, "Front End")).toBeVisible();
  await expect(title(canvas, "画面")).toHaveCount(0);

  // 所属の変更。中に入っていないノードへ重なったら知らせ、並べ直せる。
  await inspector.getByRole("checkbox", { name: /利用者/ }).check();
  await inspector.getByRole("checkbox", { name: /Web UI/ }).uncheck();
  const warning = editor.getByText(/中に入っていないノードか別の枠が重なって/);
  await expect(warning).toBeVisible();
  await shot("editor-overlap");
  await editor.getByRole("button", { name: "重なった枠を下に並べる" }).click();
  await expect(warning).toHaveCount(0);
  await canvas.locator(".react-flow__controls-fitview").click();
  await assertEncloses(canvas, "Front End", ["app", "user"]);

  // ノードの側からも所属を変えられる。
  await node(canvas, "web").click();
  const belongs = inspector.getByRole("combobox", { name: "枠", exact: true });
  await expect(belongs).toHaveValue("");
  await belongs.selectOption("サーバ");
  await belongs.selectOption("");

  // 選んだ複数のノードから新しい枠を作る。
  await canvas.locator(".react-flow__pane").click({ position: { x: 5, y: 5 } });
  const wrap = editor.getByRole("button", { name: "枠で囲む" });
  await expect(wrap).toBeDisabled();
  await node(canvas, "web").click();
  await node(canvas, "job").click({ modifiers: ["Shift"] });
  await wrap.click();
  await expect(name).toHaveValue("新しい枠");
  await name.fill("裏側");
  await editor.getByRole("button", { name: "自動整列" }).click();
  await expect(warning).toHaveCount(0);
  await canvas.locator(".react-flow__controls-fitview").click();
  await assertEncloses(canvas, "裏側", ["web", "job"]);
  await assertEncloses(canvas, "サーバ", ["api", "db"]);
  await expect(edges(canvas)).toHaveCount(4);
  await shot("editor");

  // 枠の解除はノードと線を残す。
  await title(canvas, "サーバ").click();
  await inspector.getByRole("button", { name: /枠を解除/ }).click();
  await expect(frame(canvas, "サーバ")).toHaveCount(0);
  await expect(canvas.locator(".react-flow__node-relation")).toHaveCount(6);
  await expect(edges(canvas)).toHaveCount(4);

  await save.click();
  await expect(save).toBeDisabled();
  await page.reload();
  await expect(frame(canvas, "裏側")).toBeVisible();
  await assertEncloses(canvas, "裏側", ["web", "job"]);
  await expect(canvas.locator(".react-flow__node-frame")).toHaveCount(2);
  await expect(edges(canvas)).toHaveCount(4);
  await shot("editor-reloaded");
});

test("幅の狭いサイドチャットとその別ウィンドウでも、関係図の枠を表示する", async ({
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
  await expect(main.getByText("可視化の後の説明です。")).toBeVisible();
  await main.getByText("可視化の前の説明です。").selectText();
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("可視化の確認: 枠のある関係図");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await input.press("Enter");
  const figure = side.getByRole("figure", { name: "システム構成の枠" });
  await assertEncloses(figure, "画面", ["web", "app"]);
  await assertEncloses(figure, "サーバ", ["api", "db", "job"]);
  await node(figure, "api").click();
  await expect(
    figure.getByRole("complementary", { name: "選んだ要素の詳細" }),
  ).toContainText("枠: サーバ");
  await page.screenshot({ path: testInfo.outputPath("side.png") });

  await page.keyboard.press("ControlOrMeta+k");
  const [detached] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .getByRole("dialog", { name: "コマンドパレット" })
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  const moved = detached.getByRole("figure", { name: "システム構成の枠" });
  await assertEncloses(moved, "画面", ["web", "app"]);
  await assertEncloses(moved, "サーバ", ["api", "db", "job"]);
  await detached.screenshot({ path: testInfo.outputPath("detached.png") });
});
