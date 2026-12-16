import { expect, test } from "./fixtures.ts";

test("最後の送信メッセージは 3 行以内かつ 20% 以内のみ固定し、幅や高さの変化で再判定する（#853）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const stop = main.getByRole("button", { name: "停止", exact: true });

  const openAndSend = async (text: string) => {
    const addBtn = main.getByRole("button", { name: "メッセージを追加" });
    if (await addBtn.isVisible().catch(() => false)) {
      await addBtn.click();
    }
    await box.fill(text);
    await box.press("Enter");
    await expect(stop).toHaveCount(0, { timeout: 15_000 });
  };

  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(/\/c\/.+/);

  // 1. 3 行以内の短文は固定される
  await openAndSend("1行目\n2行目\n3行目");
  const lastSticky = main.locator("[data-sticky-question]").last();
  await expect(lastSticky).toHaveAttribute("data-sticky-question", "true");
  await expect(lastSticky).toHaveCSS("position", "sticky");

  // 2. 4 行のメッセージは固定解除され、高さ制限・内部スクロールなしで全文が表示される
  await openAndSend("1行目\n2行目\n3行目\n4行目\n5行目\n6行目\n7行目\n8行目");
  const longQuestion = main.locator("[data-sticky-question]").last();
  await expect(longQuestion).toHaveAttribute("data-sticky-question", "false");
  await expect(longQuestion).toHaveCSS("position", "static");
  await expect(longQuestion).toHaveCSS("max-height", "none");
  await expect(longQuestion).toHaveCSS("overflow-y", "visible");

  // 3. 折り返しで 3 行→4 行に変わる文章を使い、幅の変更で再判定されることを確認
  const wrapText =
    "これはカラム幅を狭めると折り返しが増えて3行から4行以上になることを確認するための長めの確認メッセージです。幅を広くした状態では3行以内に収まり、狭くすると4行以上になります。";
  await openAndSend(wrapText);
  const wrapQuestion = main.locator("[data-sticky-question]").last();
  await expect(wrapQuestion).toHaveAttribute("data-sticky-question", "true");

  // カラムを狭めて 4 行以上に折り返すと固定が外れる
  await page.setViewportSize({ width: 520, height: 800 });
  await expect(wrapQuestion).toHaveAttribute("data-sticky-question", "false");
  await expect(wrapQuestion).toHaveCSS("position", "static");

  // 幅を戻すと再び固定される
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(wrapQuestion).toHaveAttribute("data-sticky-question", "true");
  await expect(wrapQuestion).toHaveCSS("position", "sticky");

  // 4. 3 行以内でも表示領域の高さが低くなり 20% を超えると固定が外れる
  await openAndSend("1行目\n2行目\n3行目");
  const threeLines = main.locator("[data-sticky-question]").last();
  await expect(threeLines).toHaveAttribute("data-sticky-question", "true");
  await page.setViewportSize({ width: 1280, height: 320 });
  await expect(threeLines).toHaveAttribute("data-sticky-question", "false");
  await expect(threeLines).toHaveCSS("position", "static");
});
