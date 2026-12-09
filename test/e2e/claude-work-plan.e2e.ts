import { expect, type Page, test } from "./fixtures.ts";

const start = async (page: Page, prompt: string) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill(prompt);
  await composer.press("Enter");
};

test("Claude の作業手順を生成中に更新し、完了後も一覧を開ける（#635）", async ({
  page,
}) => {
  const sidebar = page.getByRole("navigation", { name: "スレッド一覧" });
  // 別のテストが同じワーカーで先に作ったスレッドを再現する（#640）。
  await start(page, "作業の経過を見せて");
  await expect(
    sidebar.getByRole("button", { name: "作業の経過を見せて", exact: true }),
  ).toBeVisible();
  await start(page, "Claude の作業手順を表示して");
  const plan = page.getByRole("list", { name: "Claude の作業手順" });
  const first = plan.getByRole("listitem").nth(0);
  const second = plan.getByRole("listitem").nth(1);
  await expect(second).toHaveAttribute("data-work-plan-status", "pending");
  await expect(first).toHaveAttribute("data-work-plan-status", "in_progress");
  await expect(first).toContainText("資料を確認中");
  await expect(first.locator(".animate-spin")).toBeVisible();
  await expect(plan.getByText("参考リンクを追加")).toBeVisible();
  await expect(first).toHaveAttribute("data-work-plan-status", "completed");
  await expect(second).toHaveAttribute("data-work-plan-status", "in_progress");
  await expect(
    page.getByText("資料を確認し、議事録の要点をまとめました。"),
  ).toBeVisible();

  const work = page
    .getByRole("region", { name: "メインのチャット" })
    .locator("[data-work-process]")
    .getByRole("button", { name: /作業の経過/ });
  await expect(work).toHaveAttribute("aria-expanded", "false");
  await work.click();
  await expect(plan.getByRole("listitem")).toHaveCount(2);
  await expect(second).toContainText("議事録の要点をまとめる");
  await expect(plan.locator('[data-work-plan-status="completed"]')).toHaveCount(
    2,
  );
  await expect(plan.locator(".animate-spin")).toHaveCount(0);

  await page.reload();
  await work.click();
  await expect(second).toContainText("議事録の要点をまとめる");
  await expect(plan.locator('[data-work-plan-status="completed"]')).toHaveCount(
    2,
  );
});

test("生成を中断すると作業手順のローディングが止まる（#635）", async ({
  page,
}) => {
  await start(page, "Claude の作業手順を表示して、途中で停止");
  const plan = page.getByRole("list", { name: "Claude の作業手順" });
  await expect(plan.locator(".animate-spin")).toBeVisible();
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  const work = page
    .getByRole("region", { name: "メインのチャット" })
    .locator("[data-work-process]")
    .getByRole("button", { name: /作業の経過/ });
  await work.click();
  await expect(plan.getByLabel("途中まで実行")).toBeVisible();
  await expect(plan.locator(".animate-spin")).toHaveCount(0);
});

test("手順が無い回答には作業手順を表示しない（#635）", async ({ page }) => {
  await start(page, "こんにちは");
  await expect(page.getByText("了解: こんにちは")).toBeVisible();
  await expect(
    page.getByRole("list", { name: "Claude の作業手順" }),
  ).toHaveCount(0);
});
