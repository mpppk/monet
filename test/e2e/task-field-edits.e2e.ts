import { expect, test } from "./fixtures.ts";

test("タスク画面で説明を書き換えると、その欄だけが利用者の編集になる", async ({
  page,
}) => {
  const headers = { Authorization: "Bearer e2e-token" };
  const post = async (method: string, json: object) => {
    const response = await page.request.post(`/orpc/${method}`, {
      headers,
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };

  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const task = await post("tasks/create", { name: "リリース手順の同期" });
  const thread = await post("chats/create", { taskId: task.id });
  await page.goto(`/c/${thread.id}`);
  const chat = page.getByRole("region", { name: "メインのチャット" });
  const input = chat.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("同期の担当と内容を記録して");
  await input.press("Enter");
  await expect(
    chat.getByText("3 件中 3 件を更新しました", { exact: false }),
  ).toBeVisible();

  await page.goto(`/t/${task.id}`);
  const overview = page.getByRole("main");
  await expect(
    overview.getByText("外部のタスクから同期した説明"),
  ).toBeVisible();
  await overview.getByRole("button", { name: "編集", exact: true }).click();
  await overview
    .getByRole("textbox", { name: "説明", exact: true })
    .fill("担当者がリリース手順を確認する");
  await overview
    .getByRole("button", { name: "編集を終了", exact: true })
    .click();
  await expect(
    overview.getByText("担当者がリリース手順を確認する"),
  ).toBeVisible();

  const reader = await post("chats/create", { taskId: task.id });
  await page.goto(`/c/${reader.id}`);
  await input.fill("各欄を最後に書いた人を確認して");
  await input.press("Enter");
  await expect(chat.getByText("説明：task_screen / 名前なし")).toBeVisible();
  await expect(chat.getByText("進捗メモ：chat / todo-sync")).toBeVisible();
  await expect(chat.getByText("ゴール：chat / release-sync")).toBeVisible();
});
