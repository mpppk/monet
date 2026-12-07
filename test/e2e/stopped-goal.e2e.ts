import { expect, test } from "./fixtures.ts";

test("停止したゴールのスレッドで普通に会話し、タスク概要からだけ再実行できる（#584）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const response = await page.request.post("/orpc/tasks/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: {
      json: {
        name: "リリース前の確認",
        nextAction: "要確認が必要なリリース手順を確認",
      },
    },
  });
  expect(response.ok()).toBe(true);
  const { json: task } = (await response.json()) as {
    json: { id: string; name: string };
  };
  await page.goto(`/t/${task.id}`);
  await page.getByRole("button", { name: "実行", exact: true }).click();
  await expect(
    page.getByText("どちらの方針で進めますか？", { exact: true }),
  ).toBeVisible();
  const original = page.url();
  await page
    .getByRole("button", { name: `「${task.name}」のタスク概要を開く` })
    .click();
  const state = page.getByTestId("goal-run-state");
  await expect(state).toHaveText("要確認");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(state).toHaveText("停止");

  await page.goto(original);
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const composer = page.getByTestId("open-composer");
  await expect(input.or(composer).first()).toBeVisible();
  if (await composer.isVisible()) await composer.click();
  await input.fill("方針A について、背景だけ教えてください");
  await input.press("Enter");
  const reply = page.locator("[data-assistant-message]").last();
  await expect(reply).toContainText(
    "了解: 方針A について、背景だけ教えてください",
  );
  await expect(reply).not.toContainText("ゴールを達成しました");
  await expect(page.getByText("Goal cleared:")).toHaveCount(0);
  await page
    .getByRole("button", { name: `「${task.name}」のタスク概要を開く` })
    .click();
  await expect(state).toHaveText("停止");
  await expect(
    page.getByRole("main").locator('[data-task-field="status"]'),
  ).toContainText("保留");
  await page.getByRole("button", { name: "再実行", exact: true }).click();
  await expect(page).not.toHaveURL(original);
  await expect(
    page.getByText("どちらの方針で進めますか？", { exact: true }),
  ).toBeVisible();
});
