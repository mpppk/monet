import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, test } from "@playwright/test";

const TOKEN = "e2e-token";
const AUTH_HEADERS = { Authorization: `Bearer ${TOKEN}` };

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const openCreateTaskDialog = async (page: Page) => {
  const sidebar = page.locator("#sidebar");
  await sidebar.getByRole("button", { name: "新しいタスク" }).click();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await expect(dialog).toBeVisible();
  return dialog;
};

const setAutoStartGoal = async (page: Page, enabled: boolean) => {
  const res = await page.request.post(
    "/orpc/preferences/setAutoStartGoalOnTaskCreate",
    {
      headers: AUTH_HEADERS,
      data: { json: { enabled } },
    },
  );
  expect(res.ok()).toBe(true);
};

test.describe("URL からのタスク作成と作成時のゴール自動開始（#402）", () => {
  test.afterEach(async ({ page }) => {
    // 他のテストに影響しないよう初期値（オフ）へ戻す
    await setAutoStartGoal(page, false);
  });

  test("Slack 依頼 URL から下書き（タイトル・説明・ゴール・関連リンク・環境）を生成し、編集してタスクを作成できる", async ({
    page,
  }) => {
    await setAutoStartGoal(page, false);
    await open(page);

    // 環境の候補として backend 環境を作成しておく
    const dir = mkdtempSync(path.join(tmpdir(), "monet-e2e-backend-"));
    const envRes = await page.request.post("/orpc/environments/create", {
      headers: AUTH_HEADERS,
      data: {
        json: {
          name: `backend-api-${Date.now()}`,
          description: "API サーバーとキャッシュ層を担当",
          directories: [dir],
        },
      },
    });
    expect(envRes.ok()).toBe(true);
    const { json: backendEnv } = await envRes.json();

    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

    const dialog = await openCreateTaskDialog(page);
    const slackUrl =
      "https://acme.slack.com/archives/C01234567/p1710000000123456";
    const titleInput = dialog.getByRole("textbox", { name: "タスクの名前" });
    await titleInput.fill(slackUrl);

    // URL の内容を読み取って下書きが入力される
    await expect(titleInput).toHaveValue(
      "キャッシュ期限を 5 分から 15 分に変更する",
      { timeout: 10_000 },
    );
    await expect(
      dialog.getByRole("textbox", { name: "タスクの説明" }),
    ).toHaveValue(/キャッシュの TTL を 5 分から 15 分/);
    await expect(
      dialog.getByRole("textbox", { name: "タスクのゴール" }),
    ).toHaveValue(
      "キャッシュ期限を 15 分に変更し、テストがすべて通る状態にする",
    );

    // 関連リンクに元の Slack URL と本文中の参考 PR が含まれる
    const linkList = dialog.getByRole("list", {
      name: "作成するタスクの関連リンク",
    });
    await expect(linkList).toContainText(slackUrl);
    await expect(linkList).toContainText(
      "https://github.com/example/backend/pull/42",
    );

    // 該当する環境が自動選択される
    const envSelect = dialog.getByRole("combobox", { name: "タスクの環境" });
    await expect(envSelect).toHaveValue(backendEnv.id);

    // 内容を編集してから作成
    const editedTitle = `TTL 15分変更-${Date.now()}`;
    await titleInput.fill(editedTitle);
    await dialog
      .getByRole("textbox", { name: "タスクのゴール" })
      .fill("キャッシュ期限を 15 分に変更し、全テストと負荷確認を通す");
    await dialog.getByRole("button", { name: "作成" }).click();

    await expect(dialog).toHaveCount(0);

    // タスク概要へ移動し、編集した内容と関連リンクが保存されている（オフなのでスレッドは増えない）
    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: editedTitle }),
    ).toBeVisible();
    await expect(main).toContainText("キャッシュの TTL を 5 分から 15 分");
    await expect(main).toContainText(
      "キャッシュ期限を 15 分に変更し、全テストと負荷確認を通す",
    );
    const savedLinks = main.getByRole("list", { name: "関連リンク" });
    await expect(savedLinks).toContainText("#dev-ops の依頼スレッド");
    await expect(savedLinks).toContainText("参考 PR #42");

    // オフ設定なのでゴールの実行は始まらない
    const match = page.url().match(/\/t\/([^/?#]+)/);
    expect(match).not.toBeNull();
    const taskId = match?.[1] ?? "";
    const runRes = await page.request.post("/orpc/tasks/goalRun", {
      headers: AUTH_HEADERS,
      data: { json: { id: taskId } },
    });
    expect((await runRes.json()).json).toBeNull();
  });

  test("リンク先を取得できないときも元の URL を関連リンクに残し、手入力で作成できる", async ({
    page,
  }) => {
    await setAutoStartGoal(page, false);
    await open(page);

    const dialog = await openCreateTaskDialog(page);
    const unreachableUrl = "https://unreachable.invalid/private-thread";
    const titleInput = dialog.getByRole("textbox", { name: "タスクの名前" });
    await titleInput.fill(unreachableUrl);

    await expect(
      dialog.getByText(
        "リンク先の内容を取得できませんでした。元の URL を関連リンクに残しているので、手入力で作成できます。",
      ),
    ).toBeVisible({ timeout: 10_000 });
    await expect(titleInput).toHaveValue("");
    await expect(
      dialog.getByRole("list", { name: "作成するタスクの関連リンク" }),
    ).toContainText(unreachableUrl);

    const manualTitle = `取得失敗からの手入力-${Date.now()}`;
    await titleInput.fill(manualTitle);
    await dialog.getByRole("button", { name: "作成" }).click();
    await expect(dialog).toHaveCount(0);

    const main = page.getByRole("main");
    await expect(
      main.getByRole("heading", { name: manualTitle }),
    ).toBeVisible();
    await expect(main.getByRole("list", { name: "関連リンク" })).toContainText(
      unreachableUrl,
    );
  });

  test("設定 → 一般 の「タスク作成時に作業を開始」の初期値はオフで、オンにするとゴール付き作成時に /goal が 1 回だけ始まり、ゴールが空なら開始しない", async ({
    page,
  }) => {
    await setAutoStartGoal(page, false);
    await open(page);

    // 設定 → 一般 を開き、初期値がオフであることを確認してオンにする
    await page
      .locator("#sidebar")
      .getByRole("button", { name: "設定" })
      .click();
    await page.getByRole("menuitem", { name: "一般" }).click();
    const settingsDialog = page.getByRole("dialog", { name: "一般" });
    const checkbox = settingsDialog.getByRole("checkbox", {
      name: "タスク作成時に作業を開始",
    });
    await expect(checkbox).not.toBeChecked();
    await checkbox.check();
    await expect(checkbox).toBeChecked();
    await settingsDialog.getByRole("button", { name: "閉じる" }).click();

    // リロード後もオンが保持される
    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
    await page
      .locator("#sidebar")
      .getByRole("button", { name: "設定" })
      .click();
    await page.getByRole("menuitem", { name: "一般" }).click();
    await expect(
      page
        .getByRole("dialog", { name: "一般" })
        .getByRole("checkbox", { name: "タスク作成時に作業を開始" }),
    ).toBeChecked();
    await page
      .getByRole("dialog", { name: "一般" })
      .getByRole("button", { name: "閉じる" })
      .click();

    // 1. ゴールありの手入力タスクを作成すると /goal が 1 回だけ始まりチャット画面へ遷移する
    const goalTaskTitle = `自動開始タスク-${Date.now()}`;
    const goalDialog = await openCreateTaskDialog(page);
    await goalDialog
      .getByRole("textbox", { name: "タスクの名前" })
      .fill(goalTaskTitle);
    await goalDialog
      .getByRole("textbox", { name: "タスクのゴール" })
      .fill("ゴール自動開始のテストを完了する");
    await goalDialog.getByRole("button", { name: "作成" }).click();
    await expect(goalDialog).toHaveCount(0);

    await expect(page).toHaveURL(/\/c\/[^/?#]+/, { timeout: 10_000 });
    await expect(
      page
        .getByRole("region", { name: "メインのチャット" })
        .getByText("/goal ゴール自動開始のテストを完了する"),
    ).toBeVisible({ timeout: 10_000 });

    // 2. URL から生成したゴール付きタスクでも同様に /goal が自動で始まる
    const urlDialog = await openCreateTaskDialog(page);
    const urlTitleInput = urlDialog.getByRole("textbox", {
      name: "タスクの名前",
    });
    await urlTitleInput.fill(
      "https://acme.slack.com/archives/C01234567/p1710000000999999",
    );
    await expect(urlTitleInput).toHaveValue(
      "キャッシュ期限を 5 分から 15 分に変更する",
      { timeout: 10_000 },
    );
    await urlDialog.getByRole("button", { name: "作成" }).click();
    await expect(urlDialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/c\/[^/?#]+/, { timeout: 10_000 });
    await expect(
      page
        .getByRole("region", { name: "メインのチャット" })
        .getByText(
          "/goal キャッシュ期限を 15 分に変更し、テストがすべて通る状態にする",
        ),
    ).toBeVisible({ timeout: 10_000 });

    // タスクに紐づくスレッドが 1 本だけであることを確認
    const tasksRes = await page.request.post("/orpc/tasks/list", {
      headers: AUTH_HEADERS,
      data: { json: {} },
    });
    const { json: taskList } = await tasksRes.json();
    const createdGoalTask = taskList.find(
      (t: { name: string }) => t.name === goalTaskTitle,
    );
    expect(createdGoalTask).toBeDefined();

    const chatsRes = await page.request.post("/orpc/chats/list", {
      headers: AUTH_HEADERS,
      data: { json: {} },
    });
    const { json: allChats } = await chatsRes.json();
    const goalTaskChats = allChats.filter(
      (c: { taskId: string | null }) => c.taskId === createdGoalTask.id,
    );
    expect(goalTaskChats).toHaveLength(1);

    // 2. ゴールが空の場合はオンでもタスクだけ作成しスレッドを作らない
    const emptyGoalTitle = `ゴール空タスク-${Date.now()}`;
    const emptyDialog = await openCreateTaskDialog(page);
    await emptyDialog
      .getByRole("textbox", { name: "タスクの名前" })
      .fill(emptyGoalTitle);
    await emptyDialog.getByRole("button", { name: "作成" }).click();
    await expect(emptyDialog).toHaveCount(0);

    await expect(page).toHaveURL(/\/t\/[^/?#]+/);
    await expect(
      page.getByRole("main").getByRole("heading", { name: emptyGoalTitle }),
    ).toBeVisible();
    const emptyTaskId = page.url().match(/\/t\/([^/?#]+)/)?.[1] ?? "";
    const emptyRunRes = await page.request.post("/orpc/tasks/goalRun", {
      headers: AUTH_HEADERS,
      data: { json: { id: emptyTaskId } },
    });
    expect((await emptyRunRes.json()).json).toBeNull();
  });

  test("ゴールの実行開始に失敗しても作成済みタスクを保持し、再試行でタスクや実行用スレッドを重複作成しない", async ({
    page,
  }) => {
    await setAutoStartGoal(page, true);
    await open(page);

    // runGoal を最初の 1 回だけ失敗させる
    let runGoalCalls = 0;
    await page.route("**/orpc/tasks/runGoal", async (route) => {
      runGoalCalls += 1;
      if (runGoalCalls === 1) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({
            json: {
              defined: false,
              code: "INTERNAL_SERVER_ERROR",
              status: 500,
              message: "テスト用の開始失敗",
            },
          }),
        });
        return;
      }
      await route.continue();
    });

    const retryTitle = `再試行タスク-${Date.now()}`;
    const dialog = await openCreateTaskDialog(page);
    await dialog
      .getByRole("textbox", { name: "タスクの名前" })
      .fill(retryTitle);
    await dialog
      .getByRole("textbox", { name: "タスクのゴール" })
      .fill("失敗後に安全に再試行して完了する");
    await dialog.getByRole("button", { name: "作成" }).click();

    // 失敗理由が表示され、ダイアログは閉じずにタスク保持と再試行ボタンが出る
    await expect(
      dialog.getByRole("alert").filter({ hasText: /テスト用の開始失敗/ }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "タスクを開く" }),
    ).toBeVisible();
    const retryButton = dialog.getByRole("button", {
      name: "作業の開始を再試行",
    });
    await expect(retryButton).toBeVisible();

    // 再試行すると同じタスクに対してゴールの実行が 1 回だけ始まる
    await retryButton.click();
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/c\/[^/?#]+/, { timeout: 10_000 });

    const tasksRes = await page.request.post("/orpc/tasks/list", {
      headers: AUTH_HEADERS,
      data: { json: {} },
    });
    const { json: taskList } = await tasksRes.json();
    const matchingTasks = taskList.filter(
      (t: { name: string }) => t.name === retryTitle,
    );
    expect(matchingTasks).toHaveLength(1);

    const chatsRes = await page.request.post("/orpc/chats/list", {
      headers: AUTH_HEADERS,
      data: { json: {} },
    });
    const { json: allChats } = await chatsRes.json();
    const matchingChats = allChats.filter(
      (c: { taskId: string | null }) => c.taskId === matchingTasks[0].id,
    );
    expect(matchingChats).toHaveLength(1);
  });
});
