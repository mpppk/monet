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

test("ノートのバックリンクから参照元へ移動でき、本文変更とサイドペインにも追従する（#1021）", async ({
  page,
}, info) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "バックリンク確認",
  });
  const target = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "認可方式",
    aliases: ["権限モデル"],
    body: "対象ノートの本文。",
  });
  const source = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "設計資料",
    aliases: [],
    body: "ここでは認可方式と権限モデルを扱います。 `認可方式`",
  });
  await api(page, "wiki/create", {
    taskId,
    title: "参照資料",
    aliases: [],
    body: `参照は[こちら](wiki:${target.id})です。`,
  });
  await page.goto(`/t/${taskId}/wiki/${target.id}#token=e2e-token`);
  const backlinks = page.getByRole("region", { name: "バックリンク" });
  await expect(
    backlinks.getByText("バックリンク（2件）", { exact: true }),
  ).toBeVisible();
  await backlinks.getByText("バックリンク（2件）", { exact: true }).click();
  const links = backlinks.getByRole("listitem");
  await expect(links).toHaveCount(2);
  await expect(links.filter({ hasText: "設計資料" })).toContainText("2箇所");
  await expect(
    links.filter({ hasText: "設計資料" }).locator("mark:visible"),
  ).toHaveText("認可方式");
  await expect(
    links.filter({ hasText: "参照資料" }).locator("mark"),
  ).toHaveText("こちら");
  await links
    .filter({ hasText: "設計資料" })
    .getByText("他1箇所", { exact: true })
    .click();
  await expect(
    links.filter({ hasText: "設計資料" }).locator("mark:visible"),
  ).toHaveText(["認可方式", "権限モデル"]);
  await page.screenshot({ path: info.outputPath("note-backlinks.png") });
  await backlinks.getByRole("button", { name: "設計資料" }).click();
  await expect(
    page.getByRole("heading", { name: "設計資料", exact: true }),
  ).toBeVisible();
  await api(page, "wiki/update", {
    id: source.id,
    title: "設計資料",
    aliases: [],
    body: "参照を削除しました。",
  });
  await page.goto(`/t/${taskId}/wiki/${target.id}#token=e2e-token`);
  await expect(
    backlinks.getByText("バックリンク（1件）", { exact: true }),
  ).toBeVisible();

  const chat = await api<{ id: string }>(page, "chats/create", { taskId });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  if (!(await box.isVisible())) {
    const opener = main.getByTestId("open-composer");
    await expect(box.or(opener).first()).toBeVisible();
    if (!(await box.isVisible())) await opener.click();
  }
  await box.fill("認可方式について");
  await box.press("Enter");
  const term = main.locator("button[data-wiki-term]", { hasText: "認可方式" });
  await expect(term).toBeVisible();
  await term.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  const panelLinks = pane.getByRole("region", { name: "バックリンク" });
  await expect(
    panelLinks.getByText("バックリンク（1件）", { exact: true }),
  ).toBeVisible();
  await panelLinks.getByText("バックリンク（1件）", { exact: true }).click();
  await expect(
    panelLinks.getByRole("button", { name: "参照資料" }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("side-backlinks.png") });
  await panelLinks.getByRole("button", { name: "参照資料" }).click();
  await expect(
    pane.last().getByRole("heading", { name: "参照資料" }),
  ).toBeVisible();
});
