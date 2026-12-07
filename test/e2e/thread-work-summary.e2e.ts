import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";
const post = async (
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<{ id: string }> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()).json;
};

const send = async (page: Page, text: string) => {
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const open = page.getByTestId("open-composer");
  if (await open.isVisible()) await open.click();
  await input.fill(text);
  await input.press("Enter");
};

test("別スレッドから、蓄積した作業サマリと元の会話へのリンクを読める（#581）", async ({
  page,
}) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const task = await post(page, "tasks/create", { name: "リリースの準備" });
  const investigation = await post(page, "chats/create", { taskId: task.id });
  const review = await post(page, "chats/create", { taskId: task.id });
  const otherTask = await post(page, "tasks/create", { name: "別タスク" });
  const other = await post(page, "chats/create", { taskId: otherTask.id });

  await page.goto(`/c/${other.id}`);
  await send(page, "別タスクにだけある作業");
  const reply = page.locator("[data-assistant-message]").last();
  await expect(reply).toContainText("別タスクにだけある作業");
  await page.goto(`/c/${investigation.id}`);
  await send(page, "ログを調べ、CI が失敗した原因を特定");
  await expect(reply).toContainText("CI が失敗した原因を特定");
  await send(
    page,
    "修正後に CI 通過を確認 https://github.com/example/project/pull/42",
  );
  await expect(reply).toContainText("修正後に CI 通過を確認");
  await page.goto(`/c/${review.id}`);
  await send(page, "同じタスクの作業サマリを読む");
  await expect(reply).toContainText("CI が失敗した原因を特定");
  await expect(reply).toContainText("修正後に CI 通過を確認");
  await expect(reply).not.toContainText("別タスクにだけある作業");
  const sourceLink = reply.getByRole("link", { name: "元の会話を開く" });
  await expect(sourceLink).toHaveAttribute(
    "href",
    new RegExp(`/c/${investigation.id}$`),
  );
  await expect(
    reply.getByRole("button", {
      name: "https://github.com/example/project/pull/42",
    }),
  ).toBeVisible();
  await sourceLink.click();
  await expect(page).toHaveURL(new RegExp(`/c/${investigation.id}$`));
  await expect(reply).toContainText("修正後に CI 通過を確認");
});
