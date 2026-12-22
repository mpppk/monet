import type { RateLimitSnapshot } from "../../src/chat/rate-limit.ts";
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

    // ワーカー内でサーバを共有するので、先に別のテストが進めた利用枠も基準にできるようにする
    const limitsRes = await page.request.post("/orpc/limits/get", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { agent: "codex" } },
    });
    expect(limitsRes.ok()).toBe(true);
    const { json: baseline } = (await limitsRes.json()) as {
      json: RateLimitSnapshot;
    };
    const utilization = (duration: number) =>
      Math.round(
        100 *
          (baseline.windows.find(
            (window) => window.windowDurationMins === duration,
          )?.utilization ?? -1),
      );
    const beforeFiveHours = utilization(300);
    const beforeSevenDays = utilization(10080);
    expect(beforeFiveHours).toBeGreaterThanOrEqual(25);
    expect(beforeSevenDays).toBeGreaterThanOrEqual(40);

    // 2. 新しいスレッドを作り、Codex に切り替えると Codex の利用枠に切り替わる
    await createUnassignedThread(page);
    await main.getByRole("combobox", { name: "AI" }).selectOption("codex");
    await expect(badge).toBeVisible();
    await expect(badge).toHaveAttribute("data-rate-limit-agent", "codex");
    await expect(badge).toContainText(`${beforeFiveHours}%`);
    const beforeCodexText = await badge.textContent();

    // 詳細に Codex のサービス名と枠が表示される
    await badge.click();
    await expect(dialog).toContainText("Codex");
    await expect(dialog).toContainText(`5 時間枠: ${beforeFiveHours}%`);
    await expect(dialog).toContainText(`7 日間枠: ${beforeSevenDays}%`);
    await page.keyboard.press("Escape");

    // 3. Codex の会話で回答完了すると、バッジの利用率とリセット時刻が最新値に更新される
    await box.fill("Codex の質問");
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "了解: Codex の質問",
    );
    await expect(badge).toContainText(`${Math.min(95, beforeFiveHours + 7)}%`);
    await expect(badge).not.toHaveText(beforeCodexText ?? "");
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
    // Claude の会話へ切り替える（取得待ちの間は Codex の利用枠が表示されない）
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

test("サイドチャットは初回送信前からAIに合った利用枠を表示する（#1009）", async ({
  page,
}, testInfo) => {
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { agent: "claude-code" } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=${TOKEN}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("利用枠の質問");
  await input.press("Enter");
  const answer = main.getByText("了解: 利用枠の質問", { exact: true });
  await expect(answer).toBeVisible();
  const mainBadge = main.getByTestId("rate-limit");
  await expect(mainBadge).toHaveAttribute(
    "data-rate-limit-agent",
    "claude-code",
  );
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideBadge = side.getByTestId("rate-limit");
  await expect(sideBadge).toHaveAttribute(
    "data-rate-limit-agent",
    "claude-code",
  );
  await expect(sideBadge).toHaveText((await mainBadge.textContent()) ?? "");
  await side
    .getByRole("combobox", { name: "AI", exact: true })
    .selectOption("codex");
  await expect(sideBadge).toHaveAttribute("data-rate-limit-agent", "codex");
  await expect(mainBadge).toHaveAttribute(
    "data-rate-limit-agent",
    "claude-code",
  );
  await sideBadge.click();
  await expect(
    side.getByRole("dialog", { name: "利用枠の詳細" }),
  ).toContainText("Codex");
  await page.keyboard.press("Escape");
  await expect(side.getByRole("dialog", { name: "利用枠の詳細" })).toHaveCount(
    0,
  );
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("利用枠の補足");
  await sideInput.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "利用枠の補足",
  );
  await expect(sideBadge).toHaveAttribute("data-rate-limit-agent", "codex");
  await page.screenshot({ path: testInfo.outputPath("side-rate-limit.png") });
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [sideWindow] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  const poppedBadge = sideWindow.getByTestId("rate-limit");
  await expect(poppedBadge).toHaveAttribute("data-rate-limit-agent", "codex");
  await poppedBadge.click();
  const details = sideWindow.getByRole("dialog", { name: "利用枠の詳細" });
  await expect(details).toContainText("Codex");
  await poppedBadge.press("Escape");
  await expect(details).toHaveCount(0);
  await sideWindow.close();
});
