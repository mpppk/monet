import { CODEX_WRITER_FIXTURE_MODEL } from "../helpers/codex-writer-fixture.ts";
import { expect, test } from "./fixtures.ts";

test("Codex の最初の回答でキャッシュを書き込むと残り時間と内訳を表示する（#682）", async ({
  page,
}, testInfo) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { agent: "codex", model: CODEX_WRITER_FIXTURE_MODEL } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const question = "キャッシュの書き込みを確認";
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill(question);
  await composer.press("Enter");
  await expect(
    main.getByText(`Codex の回答: ${question}`, { exact: true }),
  ).toBeVisible();

  const timer = main.getByTestId("prompt-cache");
  await expect(timer).toHaveAttribute("aria-label", /残り時間: 約/);
  await expect(timer).toHaveAttribute("title", /30 分を目安/);
  const sidebar = page.getByRole("navigation", { name: "スレッド一覧" });
  const threadRow = sidebar.locator("div.group").filter({
    has: page.getByRole("button", { name: question, exact: true }),
  });
  await expect(
    threadRow.getByRole("img", { name: /^キャッシュの残り/ }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "セッション詳細", exact: true })
    .click();
  const details = page.getByRole("complementary", { name: "セッション詳細" });
  const table = details.getByRole("table", {
    name: "最後のリクエストのプロンプトキャッシュ",
  });
  await expect(table.getByRole("row")).toHaveText([
    "読み込み0",
    "書き込み1,536",
    "キャッシュなし512",
  ]);
  await testInfo.attach("書き込み直後の残り時間と内訳", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
