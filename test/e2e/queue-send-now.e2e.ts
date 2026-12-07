import { expect, test } from "./fixtures.ts";

test("予約の2件目をすぐに送ると現在の回答が止まり、ほかの予約は元の順で送られる", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const created = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: {} },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()).json;
  await page.goto(`/c/${id}`);

  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const opener = main.getByTestId("open-composer");
  const send = async (text: string) => {
    await expect(input.or(opener).first()).toBeVisible();
    if (!(await input.isVisible())) await opener.click();
    await input.fill(text);
    await input.press("Enter");
  };

  await send("作業の経過をゆっくり");
  await expect(main.getByText("資料を確認します。")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await send("定例の確認");
  await send("急ぎの確認");
  await send("残りの作業");
  const panel = page.getByRole("region", { name: "予約したメッセージ" });
  const rows = panel.getByRole("listitem");
  await expect(rows).toHaveCount(3);

  const label = "今の回答を止めてすぐに送る";
  await rows.nth(1).getByRole("button", { name: "予約を編集" }).click();
  await expect(rows.nth(1).getByRole("button", { name: label })).toHaveCount(0);
  await rows.nth(1).getByRole("button", { name: "キャンセル" }).click();
  await panel.getByRole("button", { name: "マージ…" }).click();
  await expect(panel.getByRole("button", { name: label })).toHaveCount(0);
  await panel.getByRole("button", { name: "キャンセル" }).click();
  await rows.nth(1).getByRole("button", { name: label, exact: true }).click();

  await expect(
    main.getByText("了解: 残りの作業", { exact: true }),
  ).toBeVisible();
  await expect(main.locator("[data-user-message]")).toHaveText([
    "作業の経過をゆっくり",
    "急ぎの確認",
    "定例の確認",
    "残りの作業",
  ]);
  await expect(panel).toHaveCount(0);
  await main
    .getByRole("button", { name: /^回答を開く/ })
    .first()
    .click();
  await expect(main.getByRole("button", { name: /^作業の経過/ })).toHaveCount(
    0,
  );
  await expect(main.getByText("資料を確認します。")).toBeVisible();
  await expect(main.getByText("結論の 40 行目")).toHaveCount(0);
});
