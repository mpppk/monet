import { expect, type Page, test } from "./fixtures.ts";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};
test("別ノートの見出しを開き、参照件数を表示し、renameでリンクを更新する (#1039)", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "section-check",
  });
  const target = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "設計資料",
    aliases: [],
    body:
      "# 先頭\n" +
      "長い本文\n\n".repeat(60) +
      "## 認証方式\n本文\n## 詳細 {#auth}\n詳細本文",
  });
  const source = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "参照資料",
    aliases: [],
    body: `[認証方式](wiki:${target.id}#認証方式)\n[固定](wiki:${target.id}#auth)`,
  });
  await page.goto(`/t/${taskId}/wiki/${source.id}#token=e2e-token`);
  await page.getByRole("link", { name: "認証方式", exact: true }).click();
  const heading = page.getByRole("heading", { name: "認証方式", exact: true });
  await expect(heading).toBeVisible();
  await expect(heading).toHaveAttribute("data-section-highlighted", "");
  await heading.hover();
  await page
    .getByRole("button", { name: "認証方式へのリンクをコピー（見出し）" })
    .click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(
    `wiki:${target.id}#${encodeURIComponent("認証方式")}`,
  );
  await expect(
    page.getByRole("heading", { name: "詳細", exact: true }),
  ).toBeVisible();
  const sections = page.getByRole("region", {
    name: "セクション",
    exact: true,
  });
  await sections
    .getByRole("button", { name: /セクションのリンク・参照/ })
    .click();
  const rename = sections.getByRole("button", { name: "認証方式の名前を変更" });
  await expect(rename).toBeVisible();
  await expect(
    sections.getByText("1 件の参照", { exact: true }).first(),
  ).toBeVisible();
  await rename.click();
  await sections
    .getByRole("textbox", { name: "新しい見出し名" })
    .fill("認証の仕組み");
  await sections.getByRole("button", { name: "変更", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "認証の仕組み", exact: true }),
  ).toBeVisible();
  const updated = await api<{ body: string }>(page, "wiki/get", {
    id: source.id,
  });
  expect(updated.body).toContain(encodeURIComponent("認証の仕組み"));
  await page.screenshot({ path: info.outputPath("note-sections.png") });
  const row = sections.locator("div.rounded.border").filter({
    has: page.getByRole("button", { name: "認証の仕組みの名前を変更" }),
  });
  await row.getByText("参照元", { exact: true }).click();
  const excerpt = row.getByRole("button", { name: /認証の仕組み.*wiki:/ });
  await expect(excerpt).toBeVisible();
  await excerpt.click();
  await expect(
    page.getByRole("link", { name: "認証の仕組み", exact: true }),
  ).toHaveAttribute("data-section-highlighted", "");

  await page.goto(`/t/${taskId}/wiki/${source.id}#token=e2e-token`);
  await page.getByRole("link", { name: "認証の仕組み", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "認証の仕組み", exact: true }),
  ).toHaveAttribute("data-section-highlighted", "");
});
