import { expect, test } from "./fixtures.ts";

test("同じスレッドでルーティンを4回実行し、折りたたんだ履歴から1回目を開く", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "ルーティン", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "ルーティン", exact: true });
  await dialog.getByRole("button", { name: "新しいルーティン" }).click();
  await dialog.getByLabel("名前", { exact: true }).fill("更新の確認");
  const prompt = dialog.getByRole("textbox", {
    name: "プロンプト",
    exact: true,
  });
  const destination = dialog.getByRole("combobox", { name: "実行先" });
  await expect(destination).toHaveValue("new");
  await destination.selectOption("continue");
  const links = dialog.getByRole("link", { name: "スレッドを開く" });
  for (const [i, text] of [
    "前回の変更",
    "今回の変更",
    "追加の確認",
    "最後の確認",
  ].entries()) {
    await prompt.fill(text);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    if (!i)
      await expect(dialog.getByText("実行履歴はありません。")).toBeVisible();
    await dialog.getByRole("button", { name: "今すぐ実行" }).click();
    await expect(dialog.getByText("成功", { exact: true })).toHaveCount(i + 1, {
      timeout: 10000,
    });
    if (i < 3)
      await expect(dialog.getByText(/以前の実行を表示/)).toHaveCount(0);
  }
  const history = dialog.getByRole("region", { name: "実行履歴" });
  const visible = history.getByRole("article");
  await expect(visible).toHaveCount(3);
  await history.getByText("以前の実行を表示（1件）").click();
  await expect(visible).toHaveCount(4);
  const times = await history
    .locator("time")
    .evaluateAll((nodes) => nodes.map((n) => n.getAttribute("datetime")));
  expect(times).toEqual([...times].sort().reverse());
  await history.getByText("以前の実行を折りたたむ").click();
  await expect(visible).toHaveCount(3);
  await history.getByText("以前の実行を表示（1件）").click();
  await expect(links).toHaveCount(4);
  expect(await links.first().getAttribute("href")).toBe(
    await links.last().getAttribute("href"),
  );
  await links.last().click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("前回の変更", { exact: true })).toBeVisible();
  await expect(main.getByText("今回の変更", { exact: true })).toBeVisible();
  await expect(
    main.getByText("了解: 前回の変更", { exact: true }),
  ).toBeVisible();
});
