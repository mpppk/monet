import { expect, test } from "./fixtures.ts";

test("質問と回答の本文全体をコピーできる（#725）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const question = "コピーを確認します。\n二行目には **太字** を入れます。";
  const answer = `了解: ${question}`;
  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await composer.fill(question);
  await composer.press("Enter");
  await expect(main.getByText("太字", { exact: true })).toBeVisible();

  await main.getByRole("button", { name: "質問をコピー" }).click();
  await expect(main.getByText("コピーしました", { exact: true })).toBeVisible();
  expect(await clipboard()).toBe(question);

  await main.getByRole("button", { name: "回答をコピー" }).click();
  await expect(main.getByText("コピーしました", { exact: true })).toHaveCount(
    2,
  );
  expect(await clipboard()).toBe(answer);

  await page.evaluate(() => navigator.clipboard.writeText("コピー前"));
  await main.getByRole("button", { name: "回答を閉じる" }).click();
  await main.getByRole("button", { name: "回答をコピー" }).click();
  await expect.poll(clipboard).toBe(answer);
});
