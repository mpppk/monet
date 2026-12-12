import { expect, test } from "./fixtures.ts";

test("会話の create_task で start_work を指定し、設定をタスクごとに上書きできる（#660）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("main");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });

  const setAutoStartSetting = async (checked: boolean) => {
    await page
      .getByRole("complementary", { name: "サイドバー" })
      .getByRole("button", { name: "設定", exact: true })
      .click();
    await page.getByRole("menuitem", { name: "一般" }).click();
    const dialog = page.getByRole("dialog", { name: "一般" });
    await expect(dialog).toBeVisible();
    const checkbox = dialog.getByRole("checkbox", {
      name: "タスク作成時に作業を開始",
    });
    // 読み込み中は無効で未チェックに見え、uncheck は何もせずに終わる。
    // 設定値が反映されてから切り替え、保存の応答を待つ（#693）
    await expect(checkbox).toBeEnabled();
    if ((await checkbox.isChecked()) !== checked) {
      const saved = page.waitForResponse(
        "**/orpc/preferences/setStartGoalOnCreate",
      );
      await checkbox.setChecked(checked);
      expect((await saved).ok()).toBe(true);
    }
    await expect(checkbox).toBeChecked({ checked });
    await dialog.getByRole("button", { name: "閉じる" }).click();
    await expect(dialog).toBeHidden();
  };

  const openUnassigned = async () => {
    const unassignedRow = tree.locator("li[data-unassigned] > div.group");
    await unassignedRow.hover();
    await unassignedRow
      .getByRole("button", { name: "未所属に新しいスレッド" })
      .click();
    await expect(page).toHaveURL(/\/c\/.+/);
  };

  const sendPrompt = async (prompt: string) => {
    const composer = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await composer.fill(prompt);
    await composer.press("Enter");
  };

  const openTaskOverview = async (name: string) => {
    const row = tree
      .locator("li[data-task-id]")
      .filter({ hasText: name })
      .locator(":scope > div.group");
    await row.hover();
    await row.getByRole("button", { name: `「${name}」の概要を開く` }).click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
  };

  // 1. 「タスク作成時に作業を開始」がオンでも、start_work: false なら作業を始めない
  await setAutoStartSetting(true);
  await openUnassigned();
  await sendPrompt(
    "ツールで新しいタスクを作成して「起票だけのタスク」（作業は始めない）",
  );
  await expect(approval).toContainText('"start_work": false');
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  await expect(main).toContainText(
    "タスク「起票だけのタスク」を作成しました。",
  );
  await main
    .getByRole("button", { name: /タスク: 作成|作業の経過/ })
    .first()
    .click();
  await expect(main).toContainText(
    "start_work: false の指定により、作成時の作業開始は行っていません。",
  );

  await openTaskOverview("起票だけのタスク");
  await expect(main.locator("[data-auto-start-state]")).toHaveCount(0);
  const threads = page.getByRole("region", { name: "最近のスレッド" });
  await expect(threads).toContainText("まだスレッドがありません。");

  // 2. 「タスク作成時に作業を開始」がオフでも、start_work: true なら作業を始める
  await setAutoStartSetting(false);
  await openUnassigned();
  await sendPrompt(
    "ツールで新しいタスクを作成して「オフでも始めるタスク」（作業を始める）",
  );
  await expect(approval).toContainText('"start_work": true');
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  await expect(main).toContainText(
    "タスク「オフでも始めるタスク」を作成しました。",
  );
  await main
    .getByRole("button", { name: /タスク: 作成|作業の経過/ })
    .first()
    .click();
  await expect(main).toContainText(
    "start_work: true の指定により、作業の開始を受け付けました",
  );

  await openTaskOverview("オフでも始めるタスク");
  const notice = main.locator("[data-auto-start-state]");
  await expect(notice).toHaveAttribute("data-auto-start-state", "started", {
    timeout: 15_000,
  });
  await expect(notice).toContainText(
    "作成時に推奨アクション「オフでも始めるタスク の残りの作業を洗い出す」を新しいスレッドで始めました。",
  );
  await expect(
    threads.getByText(
      /^推奨アクション: オフでも始めるタスク の残りの作業を洗い出して/,
    ),
  ).toHaveCount(1);
});
