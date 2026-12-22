import { expect, type Page, test } from "./fixtures.ts";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return ((await result.json()) as { json: T }).json;
};

test("マージ先を検索し、プレビュー確認、元ノートへのリンクと取り消しを確認", async ({
  page,
}, info) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "ノートマージ確認",
  });
  const source = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "旧名称",
    aliases: ["旧略称"],
    body: "旧ノートの本文です。",
  });
  const target = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "正式名称",
    aliases: ["選択先別名"],
    body: "既存ノート本文です。",
  });
  const reference = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "設計資料",
    aliases: [],
    body: `[元ノートへの明示リンク](wiki:${source.id})`,
  });
  await api(page, "preferences/setNoteFavorite", {
    id: source.id,
    favorite: true,
  });
  await page.goto(`/t/${taskId}/wiki/${source.id}#token=e2e-token`);
  await expect(
    page.getByRole("heading", { name: "旧名称", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "別のノートにマージ", exact: true })
    .click();
  let dialog = page.getByRole("dialog", { name: "別のノートにマージ" });
  await dialog
    .getByRole("textbox", { name: "マージ先を検索" })
    .fill("選択先別名");
  await dialog.getByRole("button", { name: /正式名称/ }).click();
  await expect(
    dialog.getByRole("textbox", { name: "統合後の本文（Markdown）" }),
  ).toHaveValue("既存ノート本文です。\n\n---\n\n旧ノートの本文です。");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(
    page.getByRole("heading", { name: "旧名称", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "別のノートにマージ", exact: true })
    .click();
  dialog = page.getByRole("dialog", { name: "別のノートにマージ" });
  await dialog.getByRole("button", { name: /正式名称/ }).click();
  await expect(
    dialog.getByRole("textbox", { name: "統合後の本文（Markdown）" }),
  ).toHaveValue(/旧ノートの本文/);
  await dialog
    .getByRole("textbox", { name: "統合後の本文（Markdown）" })
    .fill("既存ノート本文です。\n\n旧ノートの本文です。\n\n整理した追記。");
  await page.screenshot({ path: info.outputPath("merge-preview.png") });
  await dialog.getByRole("button", { name: "マージ", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/wiki/${target.id}$`));
  await expect(
    page.getByRole("heading", { name: "正式名称", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-wiki-page-body]")).toContainText(
    "整理した追記",
  );
  await expect(
    page.getByRole("button", { name: "マージ元のノート（1件）" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "マージ元のノート（1件）" }).click();
  await expect(page.getByText("旧名称", { exact: true }).last()).toBeVisible();
  await page.screenshot({ path: info.outputPath("merged-note.png") });
  await page.goto(`/t/${taskId}/wiki/${reference.id}#token=e2e-token`);
  await page.getByRole("link", { name: "元ノートへの明示リンク" }).click();
  await expect(
    page.getByRole("heading", { name: "正式名称", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "マージを元に戻す" }).click();
  await expect(page.locator("[data-wiki-page-body]")).not.toContainText(
    "旧ノートの本文です。",
  );
  await expect(
    page.getByRole("button", { name: "マージをやり直す" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "マージをやり直す" }).click();
  await expect(page.locator("[data-wiki-page-body]")).toContainText(
    "旧ノートの本文です。",
  );
});
