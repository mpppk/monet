import { expect, type Page, test } from "@playwright/test";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

test.describe("関連リンクのホバー・フォーカスプレビュー（#405）", () => {
  test("タスク概要とセッション詳細でホバー・フォーカスによりプレビューを表示し、キャッシュ・読み込み中・取得失敗・クリック遷移が正しく動く", async ({
    page,
  }) => {
    await open(page);

    // タスクと関連リンク（手入力表示名あり・遅延・取得失敗）を作成
    const taskRes = await page.request.post("/orpc/tasks/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { name: `リンクプレビュー検証-${Date.now()}` } },
    });
    expect(taskRes.ok()).toBe(true);
    const { json: task } = await taskRes.json();

    const okUrl = "https://example.com/design-guide";
    const slowUrl = "https://example.com/slow";
    const failUrl = "https://unreachable.invalid/fail";

    for (const link of [
      { url: okUrl, label: "手入力した設計リンク" },
      { url: slowUrl, label: "読み込みテスト" },
      { url: failUrl, label: "取得できないリンク" },
    ]) {
      const res = await page.request.post("/orpc/links/create", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: { taskId: task.id, ...link } },
      });
      expect(res.ok()).toBe(true);
    }

    // プレビュー API の呼び出し回数を監視（短時間の再表示でキャッシュを再利用するか確認）
    let previewRequestsForOk = 0;
    page.on("request", (req) => {
      if (
        req.url().includes("/orpc/links/preview") &&
        (req.postData() ?? "").includes(okUrl)
      ) {
        previewRequestsForOk += 1;
      }
    });

    await page.goto(`/t/${task.id}`);
    const list = page.getByRole("list", { name: "関連リンク" });
    await expect(list).toBeVisible();

    // 1. 手入力した表示名のリンクにホバーするとタイトルと概要が表示される
    const okLink = list.getByRole("link", { name: /手入力した設計リンク/ });
    await okLink.hover();
    const preview = page.getByRole("dialog", { name: "リンクのプレビュー" });
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("設計ガイドライン");
    await expect(preview).toContainText(
      "API の再試行ポリシーと冪等性キーの設計基準をまとめた公式ドキュメントです。",
    );
    expect(previewRequestsForOk).toBe(1);

    // ホバーを外して閉じ、短時間で再ホバーしてもキャッシュが使われ再リクエストされない
    await page.mouse.move(10, 10);
    await expect(preview).toHaveCount(0);
    await okLink.hover();
    await expect(preview).toContainText("設計ガイドライン");
    expect(previewRequestsForOk).toBe(1);

    // 2. 遅延リンクにフォーカスすると読み込み中の状態が出てから概要に変わる
    const slowLink = list.getByRole("link", { name: /読み込みテスト/ });
    await slowLink.focus();
    await expect(preview.getByText("読み込み中…")).toBeVisible();
    await expect(preview).toContainText("遅延読み込みページ");
    await expect(preview).toContainText("少し待ってから読み込まれる");

    // 3. 取得できないリンクにフォーカスすると「概要を取得できません」が出て、リンク自体は href を保ち開ける
    const failLink = list.getByRole("link", { name: /取得できないリンク/ });
    await failLink.focus();
    await expect(preview).toContainText("概要を取得できません");
    await expect(failLink).toHaveAttribute("href", failUrl);
    await expect(failLink).toHaveAttribute("target", "_blank");

    // Esc でプレビューを閉じられる
    await page.keyboard.press("Escape");
    await expect(preview).toHaveCount(0);

    // 4. セッション詳細の関連リンクでもホバー・フォーカスでプレビューできる
    const chatRes = await page.request.post("/orpc/chats/create", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { taskId: task.id } },
    });
    expect(chatRes.ok()).toBe(true);
    const { json: chat } = await chatRes.json();

    await page.goto(`/c/${chat.id}`);
    await page.getByRole("button", { name: "セッション詳細" }).click();
    const details = page.getByRole("complementary", { name: "セッション詳細" });
    const detailsLink = details
      .getByRole("list", { name: "関連リンク" })
      .getByRole("link", { name: "手入力した設計リンク" });
    await expect(detailsLink).toBeVisible();
    await detailsLink.focus();
    await expect(preview).toBeVisible();
    await expect(preview).toContainText("設計ガイドライン");
    await expect(preview).toContainText("冪等性キーの設計基準");
  });
});
