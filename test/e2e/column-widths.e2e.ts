import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, type Page, test } from "./fixtures.ts";

const setup = async (page: Page, baseURL: string) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "複数カラムの確認" });
  await api.wiki.create({
    taskId: task.id,
    title: "カラム資料甲",
    aliases: [],
    body: "カラム資料乙 に続く資料です。",
  });
  await api.wiki.create({
    taskId: task.id,
    title: "カラム資料乙",
    aliases: [],
    body: "四つ目のカラム。",
  });
  const chat = await api.chats.create({
    taskId: task.id,
    agent: "claude-code",
  });
  await page.addInitScript(() => {
    localStorage.setItem("monet.sidePanelWidth", "620");
  });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("カラム資料甲 を確認");
  await composer.press("Enter");
  const paragraph = main.locator("[data-assistant-message] p").first();
  await expect(paragraph).toContainText("カラム資料甲");
  await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const toolbar = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("カラム資料甲 とは");
  await sideInput.press("Enter");
  const term = side
    .locator("[data-assistant-message] button[data-wiki-term]")
    .filter({ hasText: "カラム資料甲" })
    .last();
  await expect(term).toBeVisible();
  await sideInput.fill("残しておく下書き");
  return { side, sideInput, term };
};

const geometry = async (page: Page) =>
  page.locator("[data-column-stack]").evaluate((element) => {
    const box = element.getBoundingClientRect();
    const columns = [...element.querySelectorAll(":scope > [data-column]")]
      .map((item) => {
        const bounds = item.getBoundingClientRect();
        return { x: bounds.x, width: Math.round(bounds.width) };
      })
      .sort((a, b) => a.x - b.x);
    return {
      width: Math.round(box.width),
      widths: columns.map((column) => column.width),
      overflow: element.scrollWidth - element.clientWidth,
    };
  });

test("3・4 カラムが収まる幅を使い、境界をドラッグしても2 カラム時の幅と下書きを保つ（#1022）", async ({
  page,
  baseURL,
}, testInfo) => {
  await page.setViewportSize({ width: 1456, height: 900 });
  if (!baseURL) throw new Error("E2E URL がありません");
  const { side, sideInput, term } = await setup(page, baseURL);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [580, 620],
      overflow: 0,
    });

  await term.click();
  const notes = page.getByRole("complementary", { name: "ノート" });
  await expect(notes).toContainText("カラム資料乙");
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 400, 400],
      overflow: 0,
    });
  await expect(sideInput).toHaveValue("残しておく下書き");
  // サイドバー開閉に応じ、実際の表示領域へ等分し直す。
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1456,
      widths: [485, 485, 486],
      overflow: 0,
    });
  await page.getByRole("button", { name: "サイドバーを開く" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 400, 400],
      overflow: 0,
    });
  const handle = page
    .getByRole("separator", { name: "右側のペインの幅" })
    .last();
  const box = await handle.boundingBox();
  if (!box) throw new Error("境界が見つかりません");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 50, y, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 350, 450],
      overflow: 0,
    });
  await page.screenshot({
    path: testInfo.outputPath("three-columns-dragged.png"),
  });

  await page.setViewportSize({ width: 1696, height: 900 });
  await notes
    .locator("button[data-wiki-term]")
    .filter({ hasText: "カラム資料乙" })
    .click();
  await expect(notes).toHaveCount(2);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1440,
      widths: [360, 360, 360, 360],
      overflow: 0,
    });
  // 360px の会話でもモデル選択・入力欄・送信操作が互いに隠れない。
  for (const toolbar of await page
    .locator("[data-composer-toolbar]:visible")
    .all()) {
    expect(
      await toolbar.evaluate((element) => {
        const area = element.getBoundingClientRect();
        const buttons = [...element.querySelectorAll("button, select")]
          .map((item) => item.getBoundingClientRect())
          .filter((rect) => rect.width > 0 && rect.height > 0);
        return buttons.every(
          (rect, i) =>
            rect.left >= area.left - 1 &&
            rect.right <= area.right + 1 &&
            buttons
              .slice(i + 1)
              .every(
                (other) =>
                  Math.min(rect.right, other.right) -
                    Math.max(rect.left, other.left) <=
                    1 ||
                  Math.min(rect.bottom, other.bottom) -
                    Math.max(rect.top, other.top) <=
                    1,
              ),
        );
      }),
    ).toBe(true);
  }
  await page.screenshot({ path: testInfo.outputPath("four-columns.png") });

  // ポップアウトしたカラムは別ウィンドウにあるので幅の計算から除外する。
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    notes
      .last()
      .getByRole("button", { name: "別ウィンドウで開く", exact: true })
      .click(),
  ]);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1440,
      widths: [448, 386, 606],
      overflow: 0,
    });
  await popup.getByRole("button", { name: "元のウィンドウに戻す" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1440,
      widths: [360, 360, 360, 360],
      overflow: 0,
    });

  // 4 カラムを開いたまま狭くなれば最小幅で横スクロールする。
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1024,
      widths: [360, 320, 320, 320],
      overflow: 296,
    });
  await notes.last().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(notes).toHaveCount(1);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1024,
      widths: [365, 323, 336],
      overflow: 0,
    });
  await notes.last().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(notes).toHaveCount(0);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1024,
      widths: [404, 620],
      overflow: 0,
    });
  await expect(sideInput).toHaveValue("残しておく下書き");
  expect(
    await page.evaluate(() => localStorage.getItem("monet.sidePanelWidth")),
  ).toBe("620");

  await page.setViewportSize({ width: 800, height: 900 });
  await expect
    .poll(async () => {
      const { width, widths, overflow } = await geometry(page);
      return widths.every((column) => column === width) && overflow === width;
    })
    .toBe(true);
  await expect(
    page.getByRole("separator", { name: "右側のペインの幅" }),
  ).toBeHidden();
  await expect(side).toBeVisible();
});

test("パレットの一括調整をプレビュー・確定・取消し、自動フィットに戻す（#1059）", async ({
  page,
  baseURL,
}, testInfo) => {
  await page.setViewportSize({ width: 1456, height: 900 });
  if (!baseURL) throw new Error("E2E URL がありません");
  const { sideInput, term } = await setup(page, baseURL);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const command = palette.getByRole("option", { name: "カラム幅を一括調整" });
  const dialog = page.getByRole("dialog", { name: "カラム幅を一括調整" });
  const slider = dialog.getByRole("slider", { name: "カラム幅" });
  const openPalette = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    await expect(palette).toBeVisible();
  };
  const openAdjust = async () => {
    await openPalette();
    await command.click();
    await expect(dialog).toBeVisible();
    await expect(slider).toBeFocused();
  };
  await openPalette();
  await expect(command).toHaveCount(0);
  await page.keyboard.press("Escape");

  await term.click();
  const notes = page.getByRole("complementary", { name: "ノート" });
  await expect(notes).toContainText("カラム資料乙");
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 400, 400],
      overflow: 0,
    });
  const handle = page
    .getByRole("separator", { name: "右側のペインの幅" })
    .last();
  await handle.press("ArrowLeft");
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 384, 416],
      overflow: 0,
    });

  await openAdjust();
  await expect(slider).toHaveValue("400");
  await slider.fill("480");
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [480, 480, 480],
      overflow: 240,
    });
  await page.screenshot({
    path: testInfo.outputPath("column-width-preview.png"),
  });
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 384, 416],
      overflow: 0,
    });

  await openAdjust();
  await slider.fill("500");
  await slider.press("ArrowRight");
  await expect(slider).toHaveValue("501");
  await slider.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [501, 501, 501],
      overflow: 303,
    });
  await expect(sideInput).toHaveValue("残しておく下書き");
  // 個別境界リサイズは全幅指定後も両隣の幅だけ変える。
  await handle.press("ArrowRight");
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [501, 517, 485],
      overflow: 303,
    });

  await openAdjust();
  await dialog.getByRole("button", { name: "自動フィットに戻す" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 400, 400],
      overflow: 0,
    });
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [501, 517, 485],
      overflow: 303,
    });

  await openAdjust();
  await dialog.getByRole("button", { name: "自動フィットに戻す" }).click();
  await dialog.getByRole("button", { name: "確定" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1200,
      widths: [400, 400, 400],
      overflow: 0,
    });
  await page.setViewportSize({ width: 1696, height: 900 });
  await notes
    .locator("button[data-wiki-term]")
    .filter({ hasText: "カラム資料乙" })
    .click();
  await expect(notes).toHaveCount(2);
  await openAdjust();
  await slider.fill("420");
  await dialog.getByRole("button", { name: "確定" }).click();
  await expect
    .poll(() => geometry(page))
    .toEqual({
      width: 1440,
      widths: [420, 420, 420, 420],
      overflow: 240,
    });
  await page.screenshot({
    path: testInfo.outputPath("column-width-applied.png"),
  });
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    notes
      .last()
      .getByRole("button", { name: "別ウィンドウで開く", exact: true })
      .click(),
  ]);
  // 別の経路の設定を変えても、別窓のカラムを元に戻したときに4列の幅を保つ。
  await page.bringToFront();
  await openAdjust();
  await slider.fill("450");
  await dialog.getByRole("button", { name: "確定" }).click();
  await expect
    .poll(async () => (await geometry(page)).widths)
    .toEqual([450, 450, 450]);
  await popup.getByRole("button", { name: "元のウィンドウに戻す" }).click();
  await expect
    .poll(async () => (await geometry(page)).widths)
    .toEqual([420, 420, 420, 420]);
  await expect(sideInput).toHaveValue("残しておく下書き");
  expect(
    await page.evaluate(() => localStorage.getItem("monet.sidePanelWidth")),
  ).toBe("620");

  // ノートを編集中のまま幅を変えて取り消しても、内容と横スクロール位置を戻す。
  const note = notes.last();
  await note.getByRole("button", { name: "編集", exact: true }).click();
  const body = note.getByRole("textbox", { name: "本文（Markdown）" });
  await body.fill("カラム調整中の編集中本文");
  const stack = page.locator("[data-column-stack]");
  await stack.evaluate((element) => {
    element.scrollLeft = 180;
  });
  await expect
    .poll(() => stack.evaluate((element) => element.scrollLeft))
    .toBe(180);
  await openAdjust();
  await dialog.getByRole("button", { name: "自動フィットに戻す" }).click();
  await expect.poll(async () => (await geometry(page)).overflow).toBe(0);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => stack.evaluate((element) => element.scrollLeft))
    .toBe(180);
  await expect(body).toHaveValue("カラム調整中の編集中本文");

  await page.setViewportSize({ width: 800, height: 900 });
  await expect
    .poll(async () => {
      const { width, widths } = await geometry(page);
      return widths.every((w) => w === width);
    })
    .toBe(true);
  await openPalette();
  await expect(command).toHaveCount(0);
});
