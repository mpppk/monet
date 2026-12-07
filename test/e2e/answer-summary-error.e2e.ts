import { expect, test } from "./fixtures.ts";

test("要約の失敗理由が画面に表示され、回答を読んで会話を続けられる", async ({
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

  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = main.getByTestId("open-composer");
  const send = async (text: string) => {
    await expect(input.or(opener).first()).toBeVisible();
    if (!(await input.isVisible())) await opener.click();
    await input.fill(text);
    await input.press("Enter");
  };

  await send("要約が上限に達する質問");
  const failure = main.getByText(
    "回答の要約に失敗しました。要約の生成がターン数の上限に達しました。",
  );
  await expect(failure).toBeVisible();
  const answer = main.getByText("了解: 要約が上限に達する質問", {
    exact: true,
  });
  await expect(answer).toBeVisible();
  await send("追加の確認");
  await expect(
    main.getByText("了解: 追加の確認", { exact: true }),
  ).toBeVisible();

  await page.reload();
  await expect(failure).toBeVisible();
  await expect(
    main.getByText("回答の要約に失敗しました。", { exact: false }),
  ).toHaveCount(1);
  await main.getByRole("button", { name: "回答を開く", exact: true }).click();
  await expect(answer).toBeVisible();
});
