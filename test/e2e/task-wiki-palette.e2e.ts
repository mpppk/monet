import { tmpdir } from "node:os";
import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const api = async <T = unknown>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};

const visit = (page: Page, path: string) => page.goto(`${path}#token=${TOKEN}`);

const openPalette = async (page: Page, query = "Wiki一覧") => {
  const mod = await page.evaluate(() =>
    /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control",
  );
  await page.keyboard.press(`${mod}+K`);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill(query);
  return palette;
};

test("コマンドパレットから現在のタスクで利用できるWikiだけを開く（#1068）", async ({
  page,
}, testInfo) => {
  await visit(page, "/");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const task = await api<{ id: string; environmentId: string }>(
    page,
    "tasks/create",
    { name: "Wikiパレット確認" },
  );
  const noWikiEnv = await api<{ id: string }>(page, "environments/create", {
    name: "Wikiなし環境",
    directories: [tmpdir()],
    wikiId: null,
  });
  const noWikiTask = await api<{ id: string }>(page, "tasks/create", {
    name: "Wikiなしタスク",
    environmentId: noWikiEnv.id,
  });
  const solo = await api<{ id: string }>(page, "tasks/create", {
    name: "限定Wiki確認",
    environmentId: task.environmentId,
  });
  await api(page, "tasks/setWikiMode", { id: solo.id, wikiMode: "task" });
  const sharedNote = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "共有ノート",
    aliases: [],
    body: "環境に共有されるノートです。",
  });
  const mainWiki = page.locator('[data-command-id="open-task-wiki"]');
  const envWiki = page.locator('[data-command-id="open-environment-wiki"]');

  // 環境Wikiのみ: 代表Wikiの経路を使う。
  await visit(page, `/t/${task.id}`);
  await expect(
    page.getByRole("heading", { name: "Wikiパレット確認" }),
  ).toBeVisible();
  await openPalette(page, "Wiki一覧");
  await expect(mainWiki).toBeEnabled();
  await expect(envWiki).toHaveCount(0);
  await mainWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki$`));
  await expect(
    page.getByRole("navigation", { name: "ノート一覧" }),
  ).toContainText("共有ノート");

  // 既に同じ一覧にいるなら履歴を追加しない。
  const history = await page.evaluate(() => window.history.length);
  await openPalette(page);
  await mainWiki.click();
  expect(await page.evaluate(() => window.history.length)).toBe(history);

  // タスク限定モードで、環境にWikiがあっても共有Wikiは候補に出さない。
  await visit(page, `/t/${solo.id}`);
  await expect(
    page.getByRole("heading", { name: "限定Wiki確認" }),
  ).toBeVisible();
  await openPalette(page, "ノート");
  await expect(mainWiki).toBeEnabled();
  await expect(envWiki).toHaveCount(0);
  await mainWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${solo.id}/wiki$`));
  await expect(
    page.getByRole("navigation", { name: "ノート一覧" }),
  ).not.toContainText("共有ノート");

  // 両方のWikiでは一方ずつ明示的に選べる。
  await api(page, "tasks/setWikiMode", { id: task.id, wikiMode: "both" });
  const privateNote = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "個別ノート",
    aliases: [],
    body: "このタスクだけで使います。",
  });
  await visit(page, `/t/${task.id}/wiki/${privateNote.id}`);
  await expect(page.getByRole("heading", { name: "個別ノート" })).toBeVisible();
  await openPalette(page, "Wiki");
  await expect(mainWiki).toHaveText("タスク限定Wikiの一覧を開く");
  await expect(envWiki).toHaveText("環境のWiki一覧を開く");
  await page.screenshot({ path: testInfo.outputPath("task-wiki-palette.png") });
  await envWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/environment-wiki$`));
  await expect(
    page.getByRole("navigation", { name: "ノート一覧" }),
  ).toContainText("共有ノート");
  await page.goBack();
  await expect(page.getByRole("heading", { name: "個別ノート" })).toBeVisible();

  await visit(page, `/t/${task.id}/environment-wiki/${sharedNote.id}`);
  await expect(page.getByRole("heading", { name: "共有ノート" })).toBeVisible();
  await openPalette(page, "タスク");
  await mainWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki$`));
  await expect(
    page.getByRole("navigation", { name: "ノート一覧" }),
  ).toContainText("個別ノート");

  // 未設定・未所属の場合は候補の理由を表示し、実行しない。
  await visit(page, `/t/${noWikiTask.id}`);
  await expect(
    page.getByRole("heading", { name: "Wikiなしタスク" }),
  ).toBeVisible();
  await openPalette(page);
  await expect(mainWiki).toHaveAttribute("aria-disabled", "true");
  await expect(mainWiki).toContainText("利用できるWikiなし");
  await mainWiki.click({ force: true });
  await expect(page).toHaveURL(new RegExp(`/t/${noWikiTask.id}(?:#.*)?$`));
  await page.keyboard.press("Escape");
  const unassigned = await api<{ id: string }>(page, "chats/create", {});
  await visit(page, `/c/${unassigned.id}`);
  await expect(
    page.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
  await openPalette(page);
  await expect(mainWiki).toHaveAttribute("aria-disabled", "true");
  await expect(mainWiki).toContainText("所属タスクなし");
  await expect(envWiki).toHaveCount(0);
});

test("所属チャット・分岐・サイドチャットから開いても下書きと履歴を保持する（#1068）", async ({
  page,
}) => {
  await visit(page, "/");
  const task = await api<{ id: string }>(page, "tasks/create", {
    name: "チャットWiki確認",
  });
  const chat = await api<{ id: string }>(page, "chats/create", {
    taskId: task.id,
  });
  await visit(page, `/c/${chat.id}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const command = page.locator('[data-command-id="open-task-wiki"]');
  await input.fill("未送信の質問");
  await openPalette(page);
  await command.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki$`));
  await page.goBack();
  await expect(input).toHaveValue("未送信の質問");
  await input.fill("サイドチャットと分岐の起点");
  await input.press("Enter");
  const answer = main.locator("[data-assistant-message]").last();
  await expect(answer).toContainText("サイドチャットと分岐の起点");
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  await answer
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const sideInput = page.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("未送信のサイド質問");
  await openPalette(page);
  await command.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki$`));
  await page.goBack();
  await expect(sideInput).toHaveValue("未送信のサイド質問");

  const fork = answer.getByRole("button", { name: "ここから分岐" });
  const hasMenu = (await fork.getAttribute("aria-haspopup")) === "dialog";
  await fork.click();
  if (hasMenu) {
    await page.getByRole("button", { name: "新しい分岐を作成" }).click();
  }
  await input.fill("分岐した質問");
  await input.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "分岐した質問",
  );
  const branchPath = new URL(page.url()).pathname;
  expect(branchPath).not.toBe(`/c/${chat.id}`);
  await openPalette(page);
  await command.click();
  await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki$`));
  await page.goBack();
  expect(new URL(page.url()).pathname).toBe(branchPath);
});
