import { mkdirSync } from "node:fs";
import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return (await response.json()).json;
};

const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sides = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "スレッド一覧" });

/** 図・コードを含む、画面より長い質問。モックは同じ文を回答として返す。 */
const longText = (title: string) =>
  [
    title,
    ...Array.from({ length: 40 }, (_, i) => `${title}の段落 ${i + 1}`),
    "```ts\nconst answer = 42;\n```",
    "```mermaid\nflowchart TD\nA[受付] --> B[集計]\nB --> C[報告]\n```",
    `${title}の結び`,
  ].join("\n\n");

/** 画面を通さずに送り、回答が終わるまで待つ。 */
const ask = async (page: Page, chatId: string, text: string) => {
  await rpc(page, "queue/add", {
    chatId,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text }],
    },
  });
  await expect
    .poll(
      async () => {
        const { chat, messages } = await rpc(page, "chats/get", { id: chatId });
        return (
          chat.status === "idle" &&
          messages.at(-1)?.role === "assistant" &&
          JSON.stringify(messages).includes(JSON.stringify(text).slice(1, -1))
        );
      },
      { timeout: 15_000 },
    )
    .toBe(true);
};
const createLong = async (
  page: Page,
  title: string,
  taskId: string | null = null,
) => {
  const { id } = await rpc(page, "chats/create", { taskId });
  await ask(page, id, longText(`${title}の1問目`));
  await ask(page, id, longText(`${title}の2問目`));
  await rpc(page, "chats/rename", { id, title });
  return id as string;
};

const position = (region: Locator) =>
  region
    .locator("[data-message-id]")
    .last()
    .evaluate((message) => {
      const pane = message.closest(".overflow-y-auto");
      if (pane === null) throw new Error("スクロール領域がありません");
      return {
        top: pane.scrollTop,
        rest: pane.scrollHeight - pane.scrollTop - pane.clientHeight,
        range: pane.scrollHeight - pane.clientHeight,
      };
    });
const expectBottom = async (region: Locator) => {
  await expect(region.locator("[data-message-id]").last()).toBeAttached();
  await expect
    .poll(async () => {
      const { rest, range } = await position(region);
      return range > 100 && rest <= 2;
    })
    .toBe(true);
};
/** 会話の末尾に、遅れて表示されるものを足す。 */
const grow = (region: Locator, height: number) =>
  region
    .locator("[data-message-id]")
    .last()
    .evaluate((message, height) => {
      const late = message.ownerDocument.createElement("div");
      late.style.height = `${height}px`;
      late.style.flexShrink = "0";
      message.closest(".overflow-y-auto > div")?.append(late);
    }, height);
/** 描画が済むまで待つ。 */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() =>
          requestAnimationFrame(() => setTimeout(resolve, 50)),
        ),
      ),
  );
const expectFollowing = async (page: Page, region: Locator) => {
  await grow(region, 300);
  await settle(page);
  await expectBottom(region);
};
const expectNotFollowing = async (page: Page, region: Locator) => {
  await settle(page);
  const before = await position(region);
  await grow(region, 300);
  await settle(page);
  const after = await position(region);
  expect(after.top).toBeCloseTo(before.top, 0);
  expect(after.rest).toBeGreaterThan(200);
};
const openThread = async (page: Page, title: string) =>
  sidebar(page)
    .getByRole("button", { name: new RegExp(`^${title}`) })
    .click();
const popOut = async (page: Page, label: string) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", {
        name: new RegExp(`${label}を別ウィンドウで開く`),
      })
      .click(),
  ]);
  return popup;
};
const forkSelection = async (
  region: Locator,
  menuLabel: string,
  paragraph?: string,
) => {
  const paragraphs = region
    .locator("[data-assistant-message]")
    .last()
    .locator("p");
  await (paragraph === undefined
    ? paragraphs
    : paragraphs.getByText(paragraph, { exact: true })
  )
    .last()
    .evaluate(async (paragraph) => {
      paragraph.scrollIntoView({ block: "center" });
      await new Promise((resolve) => setTimeout(resolve, 100));
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  const toolbar = region.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: menuLabel }).click();
};
const submitSide = async (region: Locator, text: string, result = region) => {
  const input = region.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const opener = region.getByTestId("open-composer");
  await expect(input.or(opener).first()).toBeVisible();
  if (!(await input.isVisible())) await opener.click();
  await input.fill(text);
  await input.press("Enter");
  await expect(result.locator("[data-assistant-message]").last()).toContainText(
    text.split("\n").at(-1) ?? text,
  );
  await expect(
    result.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
};

test("会話を開く・切り替えて戻る・読み直すと、先頭を見せずに一番下を表示する（#1259）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const key = crypto.randomUUID().slice(0, 6);
  const [first, second] = [`長い会話A${key}`, `長い会話B${key}`];
  const firstId = await createLong(page, first);
  await createLong(page, second);
  // 各フレームの描画の直前（画面に出る状態）の、一番下までの残りを記録する。
  // 毎フレーム新しく作る ResizeObserver は、アプリのものより後に必ず呼ばれる
  await page.addInitScript(() => {
    const frames: number[] = [];
    Object.assign(window, { restOfFrames: frames });
    const tick = () => {
      const pane = document
        .querySelector("[data-message-id]")
        ?.closest(".overflow-y-auto");
      if (pane != null) {
        const observer = new ResizeObserver(() => {
          observer.disconnect();
          if (pane.clientHeight > 0)
            frames.push(pane.scrollHeight - pane.scrollTop - pane.clientHeight);
        });
        observer.observe(pane);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const expectEveryFrameAtBottom = async () => {
    const frames = await page.evaluate(
      () => (window as unknown as { restOfFrames: number[] }).restOfFrames,
    );
    expect(frames.length).toBeGreaterThan(5);
    expect(Math.max(...frames)).toBeLessThanOrEqual(2);
  };
  await page.goto("/#token=e2e-token");
  await openThread(page, first);
  await expect(main(page)).toContainText(`${first}の2問目の結び`);
  await expect(main(page).locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(main(page));

  await openThread(page, second);
  await expect(main(page)).toContainText(`${second}の2問目の結び`);
  await expectBottom(main(page));
  await openThread(page, first);
  await expect(main(page)).toContainText(`${first}の2問目の結び`);
  await expectBottom(main(page));
  await expectEveryFrameAtBottom();

  await page.goto(`/c/${firstId}`);
  await page.reload();
  await expect(main(page)).toContainText(`${first}の2問目の結び`);
  await expect(main(page).locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(main(page));
  await expectEveryFrameAtBottom();
});

test("検索結果から開くと、一番下ではなくその発言を表示する（#1259）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const key = crypto.randomUUID().slice(0, 6);
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await ask(page, id, longText(`はじめ${key}`));
  await ask(page, id, `目印${key}`);
  await ask(page, id, longText(`続き${key}`));
  await page.goto("/#token=e2e-token");
  const target = main(page)
    .locator("[data-message-id]")
    .filter({ hasText: `目印${key}` })
    .first();
  const openHit = () =>
    page
      .getByRole("navigation", { name: "検索結果" })
      .getByRole("button")
      .filter({ hasText: `目印${key}` })
      .last()
      .click();
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("searchbox", { name: "検索" }).fill(`目印${key}`);
  await openHit();
  await expect(target).toBeInViewport();
  await expectNotFollowing(page, main(page));
  await expect(target).toBeInViewport();

  // 開いている会話の一番下からでも、その発言へ移る
  await page.goto(`/c/${id}`);
  await expectBottom(main(page));
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page.getByRole("searchbox", { name: "検索" }).fill(`目印${key}`);
  await openHit();
  await expect(target).toBeInViewport();
  await expectNotFollowing(page, main(page));
  await expect(target).toBeInViewport();
});

test("発言へのリンクから開くと、その発言を表示する（#1259）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: { messageHandlers: { monet: { postMessage: () => {} } } },
    });
  });
  const key = crypto.randomUUID().slice(0, 6);
  const { id } = await rpc(page, "chats/create", { taskId: null });
  await ask(page, id, longText(`前${key}`));
  await ask(page, id, `リンク先${key}`);
  await ask(page, id, longText(`後${key}`));
  const { messages } = await rpc(page, "chats/get", { id });
  const messageId = messages[2].id as string;
  await page.goto("/#token=e2e-token");
  await expect(
    sidebar(page).getByRole("button", { name: new RegExp(`^前${key}`) }),
  ).toBeVisible();
  await page.evaluate(
    (url) =>
      window.dispatchEvent(
        new CustomEvent("monet-desktop", { detail: { kind: "link", url } }),
      ),
    `monet://thread/${id}/message/${messageId}`,
  );
  const target = main(page).locator(`[data-message-id="${messageId}"]`);
  await expect(target).toBeInViewport();
  await expectNotFollowing(page, main(page));
  await expect(target).toBeInViewport();
});

test("遅れて高さが変わっても一番下を保ち、操作・発言の追加のあとは動かさない（#1259）", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const id = await createLong(page, `追従${crypto.randomUUID().slice(0, 6)}`);
  await page.goto(`/c/${id}#token=e2e-token`);
  const region = main(page);
  const reopen = async () => {
    await page.reload();
    await expect(region.locator("svg.flowchart").last()).toBeVisible();
    await expectBottom(region);
    await expectFollowing(page, region);
  };
  const message = region.locator("[data-message-id]").last();

  await reopen();
  await message.hover();
  await page.mouse.wheel(0, -200);
  await expect
    .poll(async () => (await position(region)).rest)
    .toBeGreaterThan(100);
  await expectNotFollowing(page, region);

  await reopen();
  await region.locator("[data-message-id] p").last().click();
  await expectNotFollowing(page, region);

  await reopen();
  await page.keyboard.press("Shift");
  await expectNotFollowing(page, region);

  // スクロールバーなど、ほかの入力によるスクロール
  await reopen();
  await message.evaluate((el) => {
    const pane = el.closest(".overflow-y-auto");
    if (pane !== null) pane.scrollTop -= 200;
  });
  await expectNotFollowing(page, region);

  // 開いたままの会話に、ほかの所から発言が増えても動かさない
  await reopen();
  await page.waitForTimeout(1_200);
  const before = await position(region);
  await ask(page, id, longText("あとから届いた質問"));
  await expect(region).toContainText("あとから届いた質問の結び");
  await settle(page);
  const after = await position(region);
  expect(after.top).toBeLessThanOrEqual(before.top + 1);
  expect(after.rest).toBeGreaterThan(300);
});

test("サイドチャットと、さらに分岐した会話も一番下で開く（#1259）", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1550, height: 800 });
  const id = await createLong(page, `分岐${crypto.randomUUID().slice(0, 6)}`);
  await page.goto(`/c/${id}#token=e2e-token`);
  await expect(main(page).locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(main(page));
  await forkSelection(main(page), "サイドチャットで質問");
  const parent = sides(page).first();
  await submitSide(parent, longText("サイドの質問"));
  await forkSelection(parent, "別の会話に分岐して質問");
  const child = sides(page).nth(1);
  await submitSide(parent, longText("子サイドの質問"), child);

  // 読み直して、分岐の一覧からサイドチャットと子のサイドチャットを開き直す
  await page.reload();
  await expectBottom(main(page));
  await expectFollowing(page, main(page));
  for (const [from, opened] of [
    [main(page), parent],
    [parent, child],
  ] as const) {
    await from.locator('[data-fork-count="1"]').last().click();
    await page
      .getByRole("dialog", { name: "ここから分岐" })
      .getByRole("button", { name: /をサイドで開く$/ })
      .click();
    await expect(opened.locator("svg.flowchart").last()).toBeVisible();
    await expectBottom(opened);
    await expectFollowing(page, opened);
  }
  await child.locator("[data-message-id] p").last().click();
  await expectNotFollowing(page, child);
});

test("引用元を表示すると、一番下ではなく引用した箇所を表示し、サイドの切り離しでも位置を保つ（#1259）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1400, height: 800 });
  const title = `引用${crypto.randomUUID().slice(0, 6)}`;
  const id = await createLong(page, title);
  await page.goto(`/c/${id}#token=e2e-token`);
  await expect(main(page).locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(main(page));
  const source = `${title}の2問目の段落 5`;
  await forkSelection(main(page), "サイドチャットで質問", source);
  const side = sides(page).first();
  await submitSide(side, longText("引用の質問"));

  await page.reload();
  await expect(main(page).locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(main(page));
  await main(page).locator('[data-fork-count="1"]').last().press("Enter");
  await page
    .getByRole("dialog", { name: "ここから分岐" })
    .getByRole("button", { name: /をサイドで開く$/ })
    .click();
  await expect(side.locator("svg.flowchart").last()).toBeVisible();
  await expectBottom(side);
  await side.getByRole("button", { name: "引用元を表示" }).click();
  const quoted = main(page)
    .locator("[data-assistant-message]")
    .last()
    .getByText(source, { exact: true });
  await expect(quoted).toBeInViewport();
  // なめらかなスクロールが終わるまで待つ
  await page.waitForTimeout(1_000);
  await expectNotFollowing(page, main(page));
  await expect(quoted).toBeInViewport();

  // サイドチャットを切り離して戻しても、位置を保つ
  await side.locator("[data-message-id]").last().hover();
  await page.mouse.wheel(0, -300);
  await page.waitForTimeout(500);
  const { top } = await position(side);
  const popup = await popOut(page, "サイドチャット");
  const remote = sides(popup).first();
  await expect(remote.locator("[data-message-id]").last()).toBeAttached();
  await expect
    .poll(async () => Math.abs((await position(remote)).top - top))
    .toBeLessThan(1);
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await settle(page);
  expect((await position(side)).top).toBeCloseTo(top, 0);
});

test("ノートについての会話も一番下で開き、ノートから戻った会話は動かさない（#1259）", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const key = crypto.randomUUID().slice(0, 6);
  const task = await rpc(page, "tasks/create", { name: `一番下${key}` });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: `位置のノート${key}`,
    aliases: [],
    body: "資料本文",
  });
  const title = `ノートと往復${key}`;
  const id = await createLong(page, title, task.id);
  const heading = page.getByRole("heading", {
    name: `位置のノート${key}`,
    exact: true,
  });

  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await heading.waitFor();
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await submitSide(sides(page).first(), longText("ノートの質問"));
  await page.reload();
  await heading.waitFor();
  await openThread(page, "ノートの質問");
  await expectBottom(sides(page).first());
  await expectFollowing(page, sides(page).first());

  // 途中まで読んだ会話からノートへ移って戻っても、位置は変わらない
  const notePath = `/t/${task.id}/wiki/${note.id}`;
  await page.goto(`/c/${id}`);
  await expectBottom(main(page));
  await main(page).locator("[data-message-id]").last().hover();
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => (await position(main(page))).rest)
    .toBeGreaterThan(300);
  await settle(page);
  const before = await position(main(page));
  // 回答からノートを開いたときと同じ履歴（元のチャットを隠して保つ）
  const openNote = () =>
    page.evaluate(
      ([path, returnTo]) => {
        history.pushState({ returnTo }, "", path);
        window.dispatchEvent(new PopStateEvent("popstate"));
      },
      [notePath, `/c/${id}`] as const,
    );
  await openNote();
  await heading.waitFor();
  await expect(main(page)).toBeHidden();
  await page.goBack();
  await expect(main(page)).toBeVisible();
  await settle(page);
  expect((await position(main(page))).top).toBeCloseTo(before.top, 0);

  // ノートの表示中に読み直すと、会話は隠れたまま作られる。初めて見えたときに位置を合わせる。
  // 戻ったときは離れたときの位置、新しく開いたときは一番下を表示する
  await openNote();
  await page.reload();
  await heading.waitFor();
  await expect(
    page.locator('[aria-label="メインのチャット"] [data-message-id]').last(),
  ).toBeAttached();
  await expect(main(page)).toBeHidden();
  await settle(page);
  await page.goBack();
  await expect(main(page)).toBeVisible();
  await expect
    .poll(async () => (await position(main(page))).top)
    .toBeCloseTo(before.top, 0);

  await openNote();
  await page.reload();
  await heading.waitFor();
  await expect(
    page.locator('[aria-label="メインのチャット"] [data-message-id]').last(),
  ).toBeAttached();
  await expect(main(page)).toBeHidden();
  await page.getByRole("button", { name: "回答に戻る" }).click();
  await expect(main(page)).toBeVisible();
  await expectBottom(main(page));
  await expectFollowing(page, main(page));
});

test("CoS の会話も一番下で開く（#1259）", async ({ page }, testInfo) => {
  mkdirSync(testInfo.outputDir, { recursive: true });
  test.setTimeout(60_000);
  const name = `CoS一番下${crypto.randomUUID().slice(0, 6)}`;
  await rpc(page, "environments/create", {
    name,
    directories: [testInfo.outputDir],
  });
  const openCos = async () => {
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    await expect(page).toHaveURL(/\/c\/cos-/);
  };
  await page.goto("/#token=e2e-token");
  await openCos();
  const id = new URL(page.url()).pathname.split("/").at(-1) ?? "";
  await ask(page, id, longText("CoSの委任テスト"));
  await page.goto("/");
  if (!page.url().includes("/c/cos-")) await openCos();
  // 推奨アクションは会話より遅れて表示される
  await expect(
    page.getByRole("region", { name: "CoSの推奨アクション" }),
  ).toBeVisible();
  await expectBottom(main(page));
  await expectFollowing(page, main(page));
});

test("別ウィンドウへの切り離しと戻す操作で、今の位置を保つ（#1259）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const key = crypto.randomUUID().slice(0, 6);
  const [title, other] = [`別窓${key}`, `ほかの会話${key}`];
  const id = await createLong(page, title);
  await createLong(page, other);
  await page.goto(`/c/${id}#token=e2e-token`);
  const url = new RegExp(`/c/${id}$`);
  await expectBottom(main(page));
  await main(page).locator("[data-message-id]").last().hover();
  await page.mouse.wheel(0, -500);
  await expect
    .poll(async () => (await position(main(page))).rest)
    .toBeGreaterThan(400);
  await settle(page);
  const { top } = await position(main(page));
  const popup = await popOut(page, "メインのチャット");
  const remote = popup.locator("body");
  await expect(remote.locator("[data-message-id]").last()).toBeAttached();
  await settle(popup);
  expect((await position(remote)).top).toBeCloseTo(top, 0);
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await settle(page);
  expect((await position(main(page))).top).toBeCloseTo(top, 0);

  // 別の会話を開いている間に戻しても、この会話へ戻ると同じ位置を表示する
  const again = await popOut(page, "メインのチャット");
  await expect(again.locator("[data-message-id]").last()).toBeAttached();
  await openThread(page, other);
  await expect(page).not.toHaveURL(url);
  await returnPopupToOpener(again);
  await expect.poll(() => again.isClosed()).toBe(true);
  await openThread(page, title);
  await expect(page).toHaveURL(url);
  await settle(page);
  expect((await position(main(page))).top).toBeCloseTo(top, 0);

  // 隠れている間に戻したあと、検索結果などから発言を開くと、控えた位置より発言を優先する
  const last = await popOut(page, "メインのチャット");
  await expect(last.locator("[data-message-id]").last()).toBeAttached();
  await openThread(page, other);
  await returnPopupToOpener(last);
  await expect.poll(() => last.isClosed()).toBe(true);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page
    .getByRole("searchbox", { name: "検索" })
    .fill(`${title}の1問目の段落 3`);
  await page
    .getByRole("navigation", { name: "検索結果" })
    .getByRole("button")
    .filter({ hasText: `${title}の1問目の段落 3` })
    .last()
    .click();
  await expect(page).toHaveURL(url);
  await expect
    .poll(async () => Math.abs((await position(main(page))).top - top))
    .toBeGreaterThan(500);
});

test("別ウィンドウに切り離した会話は、メインで戻る・進むをしても動かさない（#1317）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const key = crypto.randomUUID().slice(0, 6);
  const [title, other] = [`別窓で読む${key}`, `メインで開く${key}`];
  const id = await createLong(page, title);
  const otherId = await createLong(page, other);
  await page.goto(`/c/${id}#token=e2e-token`);
  await expectBottom(main(page));
  /** 上へ読み進め、落ち着いた位置を返す。 */
  const scrollUp = async (window: Page, region: Locator) => {
    const before = (await position(region)).top;
    await region.locator("[data-message-id]").last().hover();
    await window.mouse.wheel(0, -300);
    await expect
      .poll(async () => (await position(region)).top)
      .toBeLessThan(before - 100);
    await settle(window);
    return (await position(region)).top;
  };
  await scrollUp(page, main(page));
  // この会話を離れて、位置を履歴に残す
  await openThread(page, other);
  await expect(page).toHaveURL(new RegExp(`/c/${otherId}$`));
  await expectBottom(main(page));
  await page.getByRole("button", { name: "戻る", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${id}$`));
  await expect(main(page)).toContainText(`${title}の2問目の結び`);

  const popup = await popOut(page, "メインのチャット");
  const remote = popup.locator("body");
  await expect(remote.locator("[data-message-id]").last()).toBeAttached();
  await settle(popup);
  const top = await scrollUp(popup, remote);
  await openThread(page, other);
  await expect(page).toHaveURL(new RegExp(`/c/${otherId}$`));
  await page.getByRole("button", { name: "戻る", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${id}$`));
  await settle(page);
  expect((await position(remote)).top).toBeCloseTo(top, 0);
  await page.getByRole("button", { name: "進む", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${otherId}$`));
  await settle(page);
  expect((await position(remote)).top).toBeCloseTo(top, 0);

  // 元のウィンドウに戻しても、別ウィンドウで読んでいた位置のまま
  await page.getByRole("button", { name: "戻る", exact: true }).click();
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await settle(page);
  expect((await position(main(page))).top).toBeCloseTo(top, 0);
});
