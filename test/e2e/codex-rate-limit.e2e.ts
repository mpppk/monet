import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const createUnassignedThread = async (page: Page) => {
  const before = page.url();
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await expect(async () => {
    await row.hover();
    await row
      .getByRole("button", { name: /に新しいスレッド$/ })
      .click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/c\/.+/);
};

test.describe("選択中のエージェントごとの利用枠表示（#549）", () => {
  test("Claude Code と Codex の会話を切り替えると各サービスの利用枠が表示され、Codex の回答完了後に最新値に更新される", async ({
    page,
  }) => {
    await open(page);
    const main = page.getByRole("main");
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    const badge = main.getByTestId("rate-limit");

    // 1. Claude Code の会話で 1 回送信して、Claude Code の利用枠（62%）を観測する
    await createUnassignedThread(page);
    await box.fill("Claude の質問");
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "了解: Claude の質問",
    );
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("data-rate-limit-agent", "claude-code");
    await expect(badge).toContainText("62%");
    const claudeUrl = page.url();

    // 詳細に Claude Code のサービス名が表示される
    await badge.click();
    const dialog = main.getByRole("dialog", { name: "利用枠の詳細" });
    await expect(dialog).toContainText("Claude Code");
    await page.keyboard.press("Escape");

    // 2. 新しいスレッドを作り、Codex に切り替えると Codex の利用枠（25%）に切り替わる
    await createUnassignedThread(page);
    await main.getByRole("combobox", { name: "AI" }).selectOption("codex");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("data-rate-limit-agent", "codex");
    await expect(badge).toContainText("25%");
    const beforeCodexText = await badge.textContent();

    // 詳細に Codex のサービス名と枠が表示される
    await badge.click();
    await expect(dialog).toContainText("Codex");
    await expect(dialog).toContainText("5 時間枠: 25%");
    await expect(dialog).toContainText("7 日間枠: 40%");
    await page.keyboard.press("Escape");

    // 3. Codex の会話で回答完了すると、バッジの利用率とリセット時刻が最新値（32%）に更新される
    await box.fill("Codex の質問");
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "了解: Codex の質問",
    );
    await expect(badge).toContainText("32%");
    expect(await badge.textContent()).not.toBe(beforeCodexText);
    const codexUrl = page.url();

    // 4. SPA で会話を切り替えたとき、取得待ちの間に切り替え前の値が表示されないことを確認する
    let releaseLimits: (() => void) | undefined;
    let limitsHold: Promise<void> | undefined;
    await page.route("**/orpc/limits/get", async (route) => {
      if (limitsHold !== undefined) {
        await limitsHold;
      }
      await route.continue();
    });

    const nav = page.getByRole("navigation", { name: "スレッド一覧" });
    // Claude の会話へ切り替える（取得待ちの間は Codex の 32% が表示されない）
    limitsHold = new Promise<void>((resolve) => {
      releaseLimits = resolve;
    });
    await nav.getByRole("button", { name: /Claude の質問/ }).click();
    await expect(page).toHaveURL(claudeUrl);
    await expect(badge).toHaveCount(0);
    releaseLimits?.();
    limitsHold = undefined;
    await expect(badge).toHaveAttribute("data-rate-limit-agent", "claude-code");
    await expect(badge).toContainText("62%");

    // 5. Codex の利用枠取得に失敗したときは非表示になり、Claude Code の値も残らない
    await page.unroute("**/orpc/limits/get");
    await page.route("**/orpc/limits/get", async (route) => {
      const body = route.request().postData() ?? "";
      if (body.includes('"codex"')) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ json: null }),
        });
        return;
      }
      await route.continue();
    });
    await nav.getByRole("button", { name: /Codex の質問/ }).click();
    await expect(page).toHaveURL(codexUrl);
    // 少し待っても Claude Code の 62% は出ず、バッジは非表示のまま
    await page.waitForTimeout(400);
    await expect(badge).toHaveCount(0);
  });
});
