import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const send = async (page: Page, text: string) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = page.getByTestId("open-composer");
  await expect(box.or(opener)).toBeVisible();
  if (!(await box.isVisible())) await opener.click();
  await box.fill(text);
  await box.press("Enter");
};

const idle = (page: Page) =>
  expect(page.getByRole("button", { name: "停止", exact: true })).toHaveCount(
    0,
  );

test("自動コンパクションの開始予告と処理中を表示し、処理中もメッセージを送れる（#621）", async ({
  page,
}, testInfo) => {
  const created = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: {} },
  });
  const { id } = (await created.json()).json;
  await page.goto(`/c/${id}#token=${TOKEN}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const toggle = page.getByRole("button", { name: "会話の操作", exact: true });
  const turnOn = page.getByRole("menuitem", {
    name: "キャッシュ切れ5分前の自動コンパクションをオンにする",
  });
  const progress = main.getByText("自動コンパクション中", { exact: true });

  await toggle.click();
  await turnOn.click();
  await send(page, "自動コンパクションの処理中を確認する質問");
  await idle(page);

  const result = await page.request.post("/orpc/chats/get", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { id } },
  });
  const answer = (await result.json()).json.messages.at(-1);
  // E2E のサーバーは約 2.5 秒後に予約を実行する。ブラウザ側を期限の 9 分前に進め、分表示も確認する。
  await page.clock.setFixedTime(
    answer.metadata.claudeCode.promptCache.requestStartedAt + 51 * 60_000,
  );
  const countdown = main.getByText(
    "あと4分で自動コンパクションが開始されます",
    { exact: true },
  );
  await expect(countdown).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("monet-621-countdown.png"),
  });

  await expect(progress).toBeVisible();
  await expect(countdown).toBeHidden();
  await page.reload();
  await expect(progress).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("monet-621-running.png") });

  await send(page, "コンパクションの履歴を確かめて");
  await expect(progress).toBeHidden();
  await expect(main.getByText("要約前の履歴", { exact: true })).toBeVisible();
  await expect(
    main.getByText("自動コンパクション", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("monet-621-interrupted.png"),
  });
});
