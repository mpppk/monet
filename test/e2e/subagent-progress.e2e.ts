import { expect, type Page, test } from "@playwright/test";

const TOKEN = "e2e-token";

const openAndStartThread = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
};

const send = async (page: Page, text: string) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = page
    .getByRole("region", { name: "メインのチャット" })
    .getByTestId("open-composer");
  await expect(box.or(opener).first()).toBeVisible();
  if (!(await box.isVisible())) {
    await opener.click({ timeout: 3_000 }).catch(() => {});
  }
  await box.fill(text);
  await box.press("Enter");
};

const idle = async (page: Page) => {
  await expect(page.getByRole("button", { name: "生成を止める" })).toHaveCount(
    0,
    { timeout: 15_000 },
  );
};

test("並行するサブエージェントの実行状況をリアルタイムに表示し、完了後・再読み込み後も作業の経過から確認できる（#416）", async ({
  page,
}) => {
  await openAndStartThread(page);
  const main = page.getByRole("main");

  await send(page, "サブエージェント並行で確認して");

  const subA = main.locator('[data-subagent="sub-a:run:run-001"]');
  const subB = main.locator('[data-subagent="sub-b:run:run-002"]');

  // 両方の担当内容とエージェント名が表示され、片方が完了してももう片方は「実行中」のまま
  await expect(subA).toBeVisible();
  await expect(subB).toBeVisible();
  await expect(subA).toContainText("フロントエンドの実装を調査");
  await expect(subA).toContainText("Explore");
  await expect(subB).toContainText("バックエンドの API を確認");
  await expect(subB).toContainText("code-reviewer");

  await expect(subA).toHaveAttribute("data-subagent-status", "completed");
  await expect(subA).toContainText("完了");
  await expect(subB).toHaveAttribute("data-subagent-status", "running");
  await expect(subB).toContainText("実行中");

  // 回答完了後は「作業の経過」に畳まれ、展開すると最終状態を確認できる
  await idle(page);
  await expect(main).toContainText(
    "2 つのサブエージェントの調査結果をまとめました。",
  );
  const workProcess = main.locator("[data-work-process]");
  await expect(workProcess).toBeVisible();
  await workProcess.getByRole("button", { name: /作業の経過/ }).click();
  await expect(subA).toHaveAttribute("data-subagent-status", "completed");
  await expect(subA).toContainText("画面構成の整理が完了しました");
  await expect(subB).toHaveAttribute("data-subagent-status", "completed");
  await expect(subB).toContainText("API 仕様の確認が完了しました");

  // スレッドを開き直しても最終状態を確認できる
  await page.reload();
  await expect(main).toContainText(
    "2 つのサブエージェントの調査結果をまとめました。",
  );
  await main
    .locator("[data-work-process]")
    .getByRole("button", { name: /作業の経過/ })
    .click();
  await expect(subA).toHaveAttribute("data-subagent-status", "completed");
  await expect(subB).toHaveAttribute("data-subagent-status", "completed");
});

test("サブエージェントの失敗・停止・再開を他方と混同せずに表示する（#416）", async ({
  page,
}) => {
  await openAndStartThread(page);
  const main = page.getByRole("main");

  // 1) 失敗・停止・完了（進捗要約なし）が互いに影響せず表示される
  await send(page, "サブエージェント失敗停止のテスト");
  await idle(page);
  await main
    .locator("[data-work-process]")
    .last()
    .getByRole("button", { name: /作業の経過/ })
    .click();

  const failRow = main.locator('[data-subagent="sub-fail:run:run-010"]');
  const stopRow = main.locator('[data-subagent="sub-stop:run:run-011"]');
  const okRow = main.locator('[data-subagent="sub-ok:run:run-012"]');
  await expect(failRow).toHaveAttribute("data-subagent-status", "failed");
  await expect(failRow).toContainText("依存パッケージの互換性確認");
  await expect(failRow).toContainText("失敗");
  await expect(stopRow).toHaveAttribute("data-subagent-status", "stopped");
  await expect(stopRow).toContainText("長時間のベンチマーク実行");
  await expect(stopRow).toContainText("停止");
  await expect(okRow).toHaveAttribute("data-subagent-status", "completed");
  await expect(okRow).toContainText("ドキュメントの整合性確認");
  await expect(okRow).toContainText("完了");

  // 2) 同じサブエージェントを再開しても前回と混ざらず、古い遅延イベントで上書きされない
  await send(page, "サブエージェント再開のテスト");
  await idle(page);
  await main
    .locator("[data-work-process]")
    .last()
    .getByRole("button", { name: /作業の経過/ })
    .click();

  const run1 = main.locator('[data-subagent="sub-resume:run:run-001"]');
  const run2 = main.locator('[data-subagent="sub-resume:run:run-002"]');
  await expect(run1).toHaveAttribute("data-subagent-status", "completed");
  await expect(run1).toContainText("初回のコード調査");
  await expect(run2).toHaveAttribute("data-subagent-status", "completed");
  await expect(run2).toContainText("再開後の追加調査");
  await expect(run2).not.toContainText("遅れて届いた古い通知");
});
