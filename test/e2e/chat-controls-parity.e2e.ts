import { resolve } from "node:path";
import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};
const requestId = (r: { postDataJSON: () => unknown }) =>
  (r.postDataJSON() as { json: { id: string } }).json.id;

const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sides = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const details = (page: Page) =>
  page.getByRole("complementary", { name: "セッション詳細" });
const sessionToggle = (region: Locator) =>
  region.getByRole("button", { name: "セッション詳細", exact: true });
const desktop = (region: Locator) =>
  region.getByRole("button", { name: "Claude Desktopで開く" });
const unimported = (region: Locator) =>
  region.getByRole("status", { name: "未取り込みのメッセージ" });
const sideComposer = (region: Locator) =>
  region.getByRole("textbox", { name: "サイドチャットのメッセージ" });

const submit = async (region: Locator, input: Locator, text: string) => {
  const open = region.getByTestId("open-composer");
  await expect(input.or(open).first()).toBeVisible();
  if (!(await input.isVisible())) await open.click();
  await input.fill(text);
  await input.press("Enter");
  await expect(region.locator("[data-assistant-message]").last()).toContainText(
    text,
  );
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
};
const forkSelection = async (region: Locator, menuLabel: string) => {
  await region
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
  const toolbar = region.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: menuLabel }).click();
};
const submitBranch = async (page: Page, region: Locator, text: string) => {
  const sent = page.waitForRequest((r) =>
    r.url().endsWith("/orpc/chat/branch"),
  );
  const input = sideComposer(region);
  await input.fill(text);
  await input.press("Enter");
  return ((await sent).postDataJSON() as { json: { branchId: string } }).json
    .branchId;
};

const openDetails = async (page: Page, toggle: Locator, chatId: string) => {
  const sent = page.context().waitForEvent("request", {
    predicate: (r) => r.url().endsWith("/orpc/chats/contextUsage"),
  });
  await toggle.click();
  expect(requestId(await sent)).toBe(chatId);
  await expect(details(page)).toBeVisible();
  await expect(details(page).getByTestId("context-usage")).toContainText(
    "トークン",
  );
};
const closeDetails = async (page: Page, toggle: Locator) => {
  await details(page)
    .getByRole("button", { name: "セッション詳細を閉じる" })
    .click();
  await expect(details(page)).toHaveCount(0);
  await expect(toggle).toBeFocused();
};
const openDesktop = async (page: Page, region: Locator, id: string) => {
  const request = page.context().waitForEvent("request", {
    predicate: (r) => r.url().endsWith("/orpc/chats/openInDesktop"),
  });
  await expect(desktop(region)).toHaveAttribute("aria-disabled", "false");
  await desktop(region).click();
  expect(requestId(await request)).toBe(id);
  await expect(
    region.getByText("Claude Desktop でこの会話を開きました。", {
      exact: false,
    }),
  ).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(unimported(region)).toContainText("質問 1 件");
};

test("メイン・サイド・子サイドの操作がそれぞれの会話を対象にする (#1104)", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1550, height: 900 });
  const { id: rootId } = await rpc(page, "chats/create", { taskId: null });
  const { id: otherId } = await rpc(page, "chats/create", { taskId: null });
  const { id: targetId } = await rpc(page, "tasks/create", {
    name: "操作の移動先",
  });
  await page.goto(`/c/${rootId}#token=e2e-token`);
  const root = main(page);
  await expect(desktop(page.locator("body"))).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await submit(
    root,
    root.getByRole("textbox", { name: "メッセージ", exact: true }),
    "親会話の確認",
  );
  await openDetails(
    page,
    page.getByRole("button", { name: "セッション詳細", exact: true }),
    rootId,
  );
  await closeDetails(
    page,
    page.getByRole("button", { name: "セッション詳細", exact: true }),
  );

  await forkSelection(root, "サイドチャットで質問");
  const parent = sides(page).first();
  const parentId = await submitBranch(page, parent, "サイドの確認");
  await expect(parent.locator("[data-assistant-message]").last()).toContainText(
    "サイドの確認",
  );
  await expect(
    parent.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await openDetails(page, sessionToggle(parent), parentId);
  await expect(details(page)).toContainText(
    "このスレッドはタスクに属していません",
  );
  await closeDetails(page, sessionToggle(parent));

  await forkSelection(parent, "別の会話に分岐して質問");
  const childId = await submitBranch(page, parent, "子サイドの確認");
  const child = sides(page).nth(1);
  await expect(child.locator("[data-assistant-message]").last()).toContainText(
    "子サイドの確認",
  );
  await expect(
    child.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await openDetails(page, sessionToggle(child), childId);
  await page.screenshot({
    path: testInfo.outputPath("session-details-child.png"),
  });
  await closeDetails(page, sessionToggle(child));

  // Desktop はテストサーバーの偽ランチャーだけを使い、元会話にも別の子会話にも波及しない。
  await openDesktop(page, child, childId);
  await expect(unimported(parent)).toHaveCount(0);
  await expect(unimported(root)).toHaveCount(0);
  await page.route("**/orpc/chats/openInDesktop", (route) => route.abort());
  await desktop(parent).click();
  await expect(parent.getByRole("alert")).toBeVisible();
  await expect(root.getByRole("alert")).toHaveCount(0);
  await page.unroute("**/orpc/chats/openInDesktop");

  // 未所属スレッドのディレクトリ設定を子サイドから行い、同じグループ内のみ反映する。
  const directory = child.getByRole("button", { name: /^作業ディレクトリ:/ });
  await directory.click();
  const panel = child.getByRole("dialog", { name: "スレッドのディレクトリ" });
  await expect(panel).toContainText("作業ディレクトリを変えられません");
  const extra = resolve("test");
  await panel
    .getByRole("textbox", { name: "追加するディレクトリのパス" })
    .fill(extra);
  await panel.getByRole("button", { name: "追加", exact: true }).click();
  await expect(panel.getByRole("list")).toContainText(extra);
  await expect
    .poll(
      async () =>
        (await rpc(page, "chats/get", { id: rootId })).chat
          .additionalDirectories,
    )
    .toContain(extra);
  expect(
    (await rpc(page, "chats/get", { id: otherId })).chat.additionalDirectories,
  ).not.toContain(extra);
  await panel.press("Escape");

  await child.getByRole("button", { name: "会話の操作", exact: true }).click();
  await page.getByRole("menuitem", { name: "所属タスクを変更" }).click();
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await expect(palette).toContainText(
    "スレッド全体（すべての分岐を含む）を移動します",
  );
  await palette.getByRole("option", { name: "操作の移動先" }).click();
  await expect
    .poll(
      async () => (await rpc(page, "chats/get", { id: childId })).chat.taskId,
    )
    .toBe(targetId);
  for (const id of [rootId, parentId])
    expect((await rpc(page, "chats/get", { id })).chat.taskId).toBe(targetId);
  expect(
    (await rpc(page, "chats/get", { id: otherId })).chat.taskId,
  ).toBeNull();
});

test("ノート起点のセッション詳細と Desktop の操作を利用できる (#1104)", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const task = await rpc(page, "tasks/create", { name: "ノート起点の操作" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "操作のノート",
    aliases: [],
    body: "資料本文",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page
    .getByRole("heading", { name: "操作のノート", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = sides(page).first();
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/orpc/wiki/ask") && r.ok(),
  );
  await submit(side, sideComposer(side), "ノートの確認");
  const { chatId } = (await (await response).json()).json;
  await openDetails(page, sessionToggle(side), chatId);
  await expect(details(page)).toContainText("ノート起点の操作");
  await expect(
    details(page).getByRole("list", { name: "この会話で使った Wiki ノート" }),
  ).toContainText("操作のノート");
  await closeDetails(page, sessionToggle(side));

  await side.getByRole("button", { name: "会話の操作", exact: true }).click();
  // ノートについての会話はノートのタスクに紐付いており、所属変更は不可。
  await expect(
    page.getByRole("menuitem", { name: "所属タスクを変更" }),
  ).toHaveCount(0);
  await page
    .getByRole("menuitem", {
      name: "キャッシュ切れ5分前の自動コンパクションをオンにする",
    })
    .click();
  await expect
    .poll(
      async () =>
        (await rpc(page, "chats/get", { id: chatId })).chat.autoCompact,
    )
    .toBe(true);
  await side.getByRole("button", { name: "会話の操作", exact: true }).click();
  await page
    .getByRole("menuitem", { name: "自動コンパクションをオフにする" })
    .click();
  await expect
    .poll(
      async () =>
        (await rpc(page, "chats/get", { id: chatId })).chat.autoCompact,
    )
    .toBe(false);

  await openDesktop(page, side, chatId);
  await openDetails(page, sessionToggle(side), chatId);
  await page.screenshot({
    path: testInfo.outputPath("session-details-note.png"),
  });
  await closeDetails(page, sessionToggle(side));
});

test("ノート起点のサイドチャットから要約前の履歴へ分岐できる (#1104)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const task = await rpc(page, "tasks/create", { name: "要約前の操作" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "要約のノート",
    aliases: [],
    body: "資料本文",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page
    .getByRole("heading", { name: "要約のノート", exact: true })
    .waitFor();
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const parent = sides(page).first();
  const response = page.waitForResponse(
    (r) => r.url().endsWith("/orpc/wiki/ask") && r.ok(),
  );
  await submit(parent, sideComposer(parent), "要約前の親");
  const { chatId } = (await (await response).json()).json;
  await parent.getByRole("button", { name: "会話の操作", exact: true }).click();
  await page
    .getByRole("menuitem", {
      name: "キャッシュ切れ5分前の自動コンパクションをオンにする",
    })
    .click();
  await submit(parent, sideComposer(parent), "要約の対象");
  await expect
    .poll(
      async () =>
        (await rpc(page, "chats/get", { id: chatId })).chat
          .lastCompactedMessageId,
    )
    .not.toBeNull();
  const before = parent.getByRole("button", { name: "要約前から分岐" });
  await expect(before).toBeVisible();
  await before.click();
  await submitBranch(page, parent, "分岐でコンパクションの履歴を確かめて");
  const child = sides(page).nth(1);
  await expect(child.getByText("要約前の履歴", { exact: true })).toBeVisible();
  await expect(
    parent.getByText("自動コンパクション", { exact: true }),
  ).toBeVisible();
});

test("サイドチャットの別ウィンドウでセッション詳細と Desktop の操作を利用できる (#1104)", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { id: rootId } = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${rootId}#token=e2e-token`);
  await expect(
    main(page).getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
  await submit(
    main(page),
    main(page).getByRole("textbox", { name: "メッセージ", exact: true }),
    "別窓の親",
  );
  await forkSelection(main(page), "サイドチャットで質問");
  const side = sides(page).first();
  const chatId = await submitBranch(page, side, "別窓の確認");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "別窓の確認",
  );
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  const [popup] = await Promise.all([
    page.waitForEvent("popup", { timeout: 10_000 }),
    (async () => {
      await page.keyboard.press("ControlOrMeta+k");
      const palette = page.getByRole("dialog", { name: "コマンドパレット" });
      await palette.getByRole("combobox").fill("ポップアウト");
      await palette
        .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
        .click();
    })(),
  ]);
  const detached = sides(popup).first();
  await openDetails(popup, sessionToggle(detached), chatId);
  await expect(details(page)).toHaveCount(0);
  await popup.screenshot({
    path: testInfo.outputPath("session-details-side-popup.png"),
  });
  await closeDetails(popup, sessionToggle(detached));
  await openDesktop(popup, detached, chatId);
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
});

test("macOS 版のメッセージの右クリックはメイン・サイド・ノートで同じ URL を渡す (#1210)", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    Object.defineProperty(window, "webkit", {
      value: {
        messageHandlers: {
          monet: {
            postMessage: (message: {
              kind: string;
              url?: string;
              id?: string;
            }) => {
              if (message.kind === "linkMenu")
                document.body.dataset.linkMenu = message.url;
              if (message.kind === "browserThread")
                document.body.dataset.browserThread = message.id;
            },
          },
        },
      },
    });
  });
  const url = "https://example.org/reference?q=1#section";
  const check = async (region: Locator) => {
    const link = region
      .locator(`[data-assistant-message] a[href="${url}"]`)
      .last();
    await link.click({ button: "right" });
    await expect(page.locator("body")).toHaveAttribute("data-link-menu", url);
    await page.evaluate(() => {
      delete document.body.dataset.linkMenu;
    });
  };
  const root = await rpc(page, "chats/create", { taskId: null });
  await page.goto(`/c/${root.id}#token=e2e-token`);
  await expect(page.locator("body")).toHaveAttribute(
    "data-browser-thread",
    root.id,
  );
  const region = main(page);
  await submit(
    region,
    region.getByRole("textbox", { name: "メッセージ", exact: true }),
    url,
  );
  await check(region);
  await forkSelection(region, "サイドチャットで質問");
  const side = sides(page).first();
  await submitBranch(page, side, url);
  await check(side);
  await expect(page.locator("body")).toHaveAttribute(
    "data-browser-thread",
    root.id,
  );
  const task = await rpc(page, "tasks/create", { name: "リンクの確認" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "確認用ノート",
    aliases: [],
    body: "本文",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await submit(side, sideComposer(side), url);
  await check(side);
});

test("ファイルビュアーをメイン・サイド・別ウィンドウ・ノートで開く（#1163）", async ({
  page,
}) => {
  test.setTimeout(90000);
  const env = await rpc(page, "environments/create", {
    name: "ファイル確認",
    directories: [resolve(".")],
  });
  const task = await rpc(page, "tasks/create", {
    name: "ファイル確認",
    environmentId: env.id,
  });
  const root = await rpc(page, "chats/create", { taskId: task.id });
  const path = "src/version.ts:3";
  const check = async (region: Locator) => {
    const current = region.page();
    const link = region
      .locator("[data-file-link]")
      .filter({ hasText: path })
      .last();
    await link.click({ timeout: 8000 });
    const pane = current.getByRole("complementary", {
      name: "ファイルビュアー",
    });
    await expect(pane.locator('[data-file-line="3"]')).toContainText(
      "export const name",
    );
    await pane.getByRole("button", { name: "ファイルを閉じる" }).click();
  };
  await page.goto(`/c/${root.id}#token=e2e-token`);
  const input = main(page).getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await expect(input).toBeVisible();
  await submit(main(page), input, path);
  await check(main(page));
  await page.reload();
  await check(main(page));
  await forkSelection(main(page), "サイドチャットで質問");
  const side = sides(page).first();
  await submitBranch(page, side, "`src/version.ts:3`");
  await check(side);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  await check(sides(popup).first());
  await returnPopupToOpener(popup);
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "ファイルの確認",
    aliases: [],
    body: "本文",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await expect(sideComposer(side)).toBeVisible();
  await submit(side, sideComposer(side), path);
  await check(side);
});
