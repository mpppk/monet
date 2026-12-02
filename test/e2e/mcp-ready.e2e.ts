import { expect, type Page, test } from "@playwright/test";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const openComposer = async (page: Page) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = page
    .getByRole("region", { name: "メインのチャット" })
    .getByTestId("open-composer");
  await expect(box.or(opener).first()).toBeVisible();
  if (!(await box.isVisible())) {
    await opener.click({ timeout: 3_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
};

const send = async (page: Page, text: string) => {
  await openComposer(page);
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill(text);
  await box.press("Enter");
};

test.describe("claude.ai コネクタの接続待機（#414）", () => {
  test("同じ会話の 2 通目でも、ターン開始時から claude.ai Slack コネクタのツールを直接呼び出せる", async ({
    page,
  }) => {
    await open(page);
    const created = await page.request.post("/orpc/chats/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: {} },
    });
    expect(created.ok()).toBe(true);
    const { json: chat } = await created.json();
    await page.goto(`/c/${chat.id}`);
    const main = page.getByRole("region", { name: "メインのチャット" });

    // 1 ターン目: 通常メッセージでセッションを開始（claude.ai Slack が接続済みとして記録される）
    await send(page, "会話の 1 通目です");
    await expect(main.getByText("了解: 会話の 1 通目です")).toBeVisible({
      timeout: 10_000,
    });

    // 2 ターン目（resume）: 起動直後は pending だが、接続完了を待ってから発話が渡されるため
    // 最初のツール呼び出しで直接 Slack コネクタのツールを実行できる
    await send(page, "Slack コネクタで返信してください");
    await expect(
      main.getByText("Slack コネクタを使って返信を送信しました。"),
    ).toBeVisible({ timeout: 10_000 });
    await expect(
      main.getByText("Slack コネクタが切断されているため送信できません。"),
    ).toHaveCount(0);

    // 「作業の経過」に最初のツールとして Slack コネクタのツール呼び出しが記録されている
    const progressToggle = main
      .getByRole("button", { name: /作業の経過/ })
      .last();
    await expect(progressToggle).toBeVisible();
    await progressToggle.click();
    await expect(
      main.getByText("mcp__claude_ai_Slack__slack_send_message", {
        exact: true,
      }),
    ).toBeVisible();
  });
});
