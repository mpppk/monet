import { expect, test } from "./fixtures.ts";

test("ルーティンで実行する時を選び、次回の予定を確認できる（#726）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const open = async () => {
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "ルーティン", exact: true })
      .click();
  };
  await open();
  const dialog = page.getByRole("dialog", { name: "ルーティン", exact: true });
  await dialog.getByRole("button", { name: "新しいルーティン" }).click();
  const form = dialog.getByRole("form", { name: "ルーティンの設定" });
  await form
    .getByLabel("名前", { exact: true })
    .fill("30分おきに日次ノートを確認");
  await form
    .getByLabel("プロンプト", { exact: true })
    .fill("日次ノートを確認して");
  const frequency = form.getByRole("combobox", { name: /繰り返し/ });
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await frequency.selectOption("daily");
  await expect(form.getByRole("checkbox")).toHaveCount(7);
  await frequency.selectOption("weekly");
  await expect(form.getByRole("checkbox")).toHaveCount(0);
  await frequency.selectOption("half_hourly");
  await form.getByLabel("繰り返しの開始日時").fill("2030-01-01T10:15");
  await form.getByLabel("タイムゾーン", { exact: true }).fill("Asia/Tokyo");
  await expect(form.getByRole("checkbox", { checked: true })).toHaveCount(31);
  await form.getByRole("button", { name: "月〜金" }).click();
  for (let hour = 0; hour < 24; hour++) {
    await form
      .getByRole("checkbox", { name: `${hour}時`, exact: true })
      .uncheck();
  }
  const save = form.getByRole("button", { name: "保存", exact: true });
  await expect(save).toBeDisabled();
  for (const hour of [9, 11, 12, 13, 14, 15, 16, 17, 18]) {
    await form
      .getByRole("checkbox", { name: `${hour}時`, exact: true })
      .check();
  }
  await expect(form.getByText(/次回の予定時刻.*11:15/)).toBeVisible();
  await save.click();
  const saved = dialog.getByRole("button", {
    name: /30分おきに日次ノートを確認.*次回.*11:15/,
  });
  await expect(saved).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await open();
  await saved.click();
  await expect(
    form.getByRole("checkbox", { name: "土", exact: true }),
  ).not.toBeChecked();
  await expect(
    form.getByRole("checkbox", { name: "10時", exact: true }),
  ).not.toBeChecked();
  await expect(
    form.getByRole("checkbox", { name: "11時", exact: true }),
  ).toBeChecked();
  await expect(form.getByText(/次回の予定時刻.*11:15/)).toBeVisible();
});
