import { expect, type Page, test } from "./fixtures.ts";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const r = await page.request.post("/orpc/" + path, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(r.ok(), await r.text()).toBe(true);
  return ((await r.json()) as { json: T }).json;
};
test("図の保存・複数ノート・固定版・見たまま編集 (#1007)", async ({
  page,
  context,
}, info) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const task = await api<{ id: string }>(page, "tasks/create", {
    name: "図の資料",
  });
  const a = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "A集計資料",
    aliases: [],
    body: "本文",
  });
  const b = await api<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "B",
    aliases: [],
    body: "",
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
  await composer.fill("可視化の確認: 棒");
  await composer.press("Enter");
  await expect(page.getByText("可視化の後の説明です。")).toBeVisible();
  await page.getByRole("button", { name: "図をノートに保存" }).click();
  await page
    .getByRole("combobox", { name: "保存先のノート" })
    .selectOption(a.id);
  await page.getByRole("button", { name: "ノートに追加", exact: true }).click();
  await expect(page.getByText("ノートに追加しました。")).toBeVisible();
  await page.getByRole("button", { name: "Markdown参照をコピー" }).click();
  await expect(page.getByText("Markdown参照をコピーしました。")).toBeVisible();
  const markdown = await page.evaluate(() => navigator.clipboard.readText());
  expect(markdown).toMatch(/!\[.+\]\(monet:visualization\/[\da-f-]+\)/);
  const id = /monet:visualization\/([\da-f-]+)/.exec(markdown)?.[1];
  expect(id).toBeDefined();
  await api(page, "wiki/update", {
    id: b.id,
    title: "B",
    aliases: [],
    body: `${markdown}\n\n${markdown.replace(")", "?revision=1)")}\n\n[Aのノート](wiki:${a.id})`,
  });
  await page.goto(`/t/${task.id}/wiki/${a.id}#token=e2e-token`);
  await expect(
    page.getByRole("figure", { name: "月ごとの集計" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByRole("button", { name: "見たまま", exact: true }).click();
  await expect(
    page.getByRole("figure", { name: "月ごとの集計" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "図のデータを編集" }).click();
  const field = page.getByRole("textbox", { name: "図のデータ" });
  const data = JSON.parse(await field.inputValue());
  data.title = "更新した集計";
  await field.fill(JSON.stringify(data));
  await page.getByRole("button", { name: "図を保存", exact: true }).click();
  await expect(
    page.getByRole("figure", { name: "更新した集計" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(
    page.getByRole("figure", { name: "更新した集計" }),
  ).toBeVisible();
  await page.goto(`/t/${task.id}/wiki/${b.id}#token=e2e-token`);
  await expect(
    page.getByRole("figure", { name: "更新した集計" }),
  ).toBeVisible();
  await expect(
    page.getByRole("figure", { name: "月ごとの集計" }),
  ).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "図を含めて書き出す" }).click();
  expect((await download).suggestedFilename()).toBe(
    "monet-note-visualizations.zip",
  );
  await page.screenshot({
    path: info.outputPath("visualization-resources.png"),
  });
  await page.getByRole("link", { name: "Aのノート" }).click();
  await expect(
    page.getByRole("heading", { name: "A集計資料", exact: true }),
  ).toBeVisible();
  const sideChat = await api<{ id: string }>(page, "chats/create", {
    taskId: task.id,
    agent: "claude-code",
  });
  await page.goto(`/c/${sideChat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const opener = main.getByTestId("open-composer");
  await expect(composer.or(opener).first()).toBeVisible();
  if (!(await composer.isVisible())) await opener.click();
  await composer.fill("A集計資料について");
  await composer.press("Enter");
  const term = main.locator("button[data-wiki-term]", { hasText: "A集計資料" });
  await expect(term).toBeVisible();
  await term.click();
  const side = page.getByRole("complementary", { name: "ノート" });
  await expect(
    side.getByRole("figure", { name: "更新した集計" }),
  ).toBeVisible();
  await side.getByRole("button", { name: "ノートを閉じる" }).click();
  await api(page, "chats/delete", { id: chat.id });
  await page.goto(`/t/${task.id}/wiki/${b.id}#token=e2e-token`);
  await page.reload();
  await expect(
    page.getByRole("figure", { name: "更新した集計" }),
  ).toBeVisible();
  await expect(
    page.getByRole("figure", { name: "月ごとの集計" }),
  ).toBeVisible();
});
