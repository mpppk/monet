import { expect, test } from "./fixtures.ts";

test("キャッシュの警告を確認し、話の途中で AI を切り替えて会話を続ける（#679）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const send = async (question: string) => {
    await input.fill(question);
    await input.press("Enter");
  };
  await expect(agent).toHaveValue("claude-code");
  await send("合言葉は青い灯台です");
  await expect(main.getByText("了解: 合言葉は青い灯台です")).toBeVisible();
  await expect(agent).toBeEnabled();
  const timer = main.getByTestId("prompt-cache");
  await expect(timer).toHaveAttribute("title", /TTL 1 時間/);
  await agent.selectOption("codex");
  const dialog = page.getByRole("dialog", { name: "Codex に切り替える" });
  await expect(dialog).toContainText(/キャッシュの残りは約 \d+ 分です/);
  await expect(dialog).toContainText("キャッシュなしで読み込む");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(agent).toHaveValue("claude-code");
  await expect(main.getByText("Codex に切り替えました")).toHaveCount(0);

  await agent.selectOption("codex");
  await dialog.getByRole("button", { name: "切り替える", exact: true }).click();
  await expect(main.getByText("Codex に切り替えました")).toBeVisible();
  await expect(agent).toHaveValue("codex");
  await expect(timer).toHaveCount(0);
  await send("引き継いだ合言葉を確認");
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。"),
  ).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.reload();
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(agent).toHaveValue("codex");
  await expect(main.getByText("Codex に切り替えました")).toBeVisible();
  await send("同じセッションを確認");
  await expect(main.getByText("前のセッションを再開しました。")).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.clock.setFixedTime(new Date(Date.now() + 2 * 60 * 60 * 1000));
  await agent.selectOption("claude-code");
  await expect(
    page.getByRole("dialog", { name: "Claude Code に切り替える" }),
  ).toHaveCount(0);
  await expect(main.getByText("Claude Code に切り替えました")).toBeVisible();
  await send("引き継いだ合言葉を確認");
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。").last(),
  ).toBeVisible();
  await expect(agent).toHaveValue("claude-code");
});
