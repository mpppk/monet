import { expect, test } from "./fixtures.ts";

test("Claude Desktop でコンパクションした会話も、境界より前の回答から分岐して続けられる（#724）", async ({
  page,
}) => {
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
  const send = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
    await expect(main.getByText(`了解: ${text}`)).toBeVisible();
    await expect(
      main.getByRole("button", { name: "送信", exact: true }),
    ).toBeVisible();
  };
  // 最初の質問に「Desktop でコンパクション」を含む会話は、Claude Desktop で開くと
  // Desktop がコンパクションする（E2E の偽のセッション）
  await send("合言葉は青い灯台です。Desktop でコンパクションする会話");
  await send("設計を進めて");
  await page.getByRole("button", { name: "Claude Desktopで開く" }).click();
  const root = page.url();

  // 最初の回答（閉じている。コンパクションで鎖から外れた）から分岐して質問する
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await composer.fill("引き継いだ合言葉を確認");
  await composer.press("Enter");
  await expect(page).not.toHaveURL(root);

  // 分岐元のセッションは再開できないので、monet に保存した履歴を渡して新しいセッションで答える
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。"),
  ).toBeVisible();
  await expect(
    main
      .getByRole("status")
      .filter({ hasText: "この時点から再開できなかったため" }),
  ).toContainText("Claude Desktop などで会話をコンパクションすると");
  await expect(
    main
      .getByRole("alert")
      .filter({ hasText: "会話の再開位置を見つけられませんでした" }),
  ).toHaveCount(0);

  // 再読み込みしても、回答と案内が残る
  await page.reload();
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。"),
  ).toBeVisible();
  await expect(
    main
      .getByRole("status")
      .filter({ hasText: "この時点から再開できなかったため" }),
  ).toBeVisible();
});
