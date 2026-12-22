import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const post = async <T = unknown>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()).json as T;
};

const send = async (page: Page, text: string) => {
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const openComposer = page.getByTestId("open-composer");
  if (await openComposer.isVisible()) await openComposer.click();
  await input.fill(text);
  await input.press("Enter");
};

test.describe("GitHub PR / Issue 状態アイコン", () => {
  test("タスクの関連リンク・セッション詳細・チャットメッセージで Open / Merged / Closed などの状態アイコンを表示する", async ({
    page,
  }) => {
    await open(page);

    const task = await post<{ id: string }>(page, "tasks/create", {
      name: `GitHub 状態アイコン検証-${Date.now()}`,
    });

    const links = [
      {
        url: "https://github.com/e2e-gh/repo/pull/1",
        label: "Open PR",
      },
      {
        url: "https://github.com/e2e-gh/repo/pull/2/files",
        label: "Merged PR",
      },
      {
        url: "https://github.com/e2e-gh/repo/pull/3",
        label: "Closed PR",
      },
      {
        url: "https://github.com/e2e-gh/repo/issues/10",
        label: "Open Issue",
      },
      {
        url: "https://github.com/e2e-gh/repo/issues/11",
        label: "Closed Issue",
      },
    ];
    let mergedLinkId = "";
    for (const link of links) {
      const created = await post<{ id: string }>(page, "links/create", {
        taskId: task.id,
        ...link,
      });
      if (link.label === "Merged PR") mergedLinkId = created.id;
    }
    // ピン留めした PR でも状態アイコンが出るか確認する
    await post(page, "links/setPinned", { id: mergedLinkId, pinned: true });

    let statusRequests = 0;
    page.on("request", (req) => {
      if (req.url().includes("/orpc/links/githubStatuses")) {
        statusRequests += 1;
      }
    });

    // 1. タスク概要の関連リンク一覧で状態アイコンが表示され、まとめて 1 回で取得される
    await page.goto(`/t/${task.id}`);
    const list = page.getByRole("list", { name: "関連リンク" });
    await expect(list).toBeVisible();

    await expect(
      list
        .getByRole("link", { name: /Open PR/ })
        .locator('[data-github-kind="pull"][data-github-status="open"]'),
    ).toBeVisible();
    await expect(
      list
        .getByRole("link", { name: /Merged PR/ })
        .locator('[data-github-kind="pull"][data-github-status="merged"]'),
    ).toBeVisible();
    await expect(
      list
        .getByRole("link", { name: /Closed PR/ })
        .locator('[data-github-kind="pull"][data-github-status="closed"]'),
    ).toBeVisible();
    await expect(
      list
        .getByRole("link", { name: /Open Issue/ })
        .locator('[data-github-kind="issue"][data-github-status="open"]'),
    ).toBeVisible();
    await expect(
      list
        .getByRole("link", { name: /Closed Issue/ })
        .locator('[data-github-kind="issue"][data-github-status="closed"]'),
    ).toBeVisible();
    expect(statusRequests).toBe(1);

    // 2. チャット画面のメッセージ本文（質問・回答）とセッション詳細の関連リンクでも表示される
    const chat = await post<{ id: string }>(page, "chats/create", {
      taskId: task.id,
    });
    await page.goto(`/c/${chat.id}`);
    await send(
      page,
      "確認: https://github.com/e2e-gh/repo/pull/2 と https://github.com/e2e-gh/repo/issues/10 と https://github.com/e2e-gh/repo/pull/4",
    );

    const userMessage = page.locator("[data-user-message]").last();
    await expect(
      userMessage.locator(
        '[data-github-kind="pull"][data-github-status="merged"]',
      ),
    ).toBeVisible();
    await expect(
      userMessage.locator(
        '[data-github-kind="issue"][data-github-status="open"]',
      ),
    ).toBeVisible();
    await expect(
      userMessage.locator(
        '[data-github-kind="pull"][data-github-status="draft"]',
      ),
    ).toBeVisible();

    const assistantMessage = page.locator("[data-assistant-message]").last();
    await expect(
      assistantMessage.locator(
        '[data-github-kind="pull"][data-github-status="merged"]',
      ),
    ).toBeVisible();
    await expect(
      assistantMessage.locator(
        '[data-github-kind="issue"][data-github-status="open"]',
      ),
    ).toBeVisible();
    await expect(
      assistantMessage.locator(
        '[data-github-kind="pull"][data-github-status="draft"]',
      ),
    ).toBeVisible();

    // 3. セッション詳細ドロワーの関連リンクにも表示される
    await page.getByRole("button", { name: "セッション詳細" }).click();
    const details = page.getByRole("complementary", { name: "セッション詳細" });
    const detailsList = details.getByRole("list", { name: "関連リンク" });
    await expect(
      detailsList
        .getByRole("link", { name: /Open PR/ })
        .locator('[data-github-kind="pull"][data-github-status="open"]'),
    ).toBeVisible();
    await expect(
      detailsList
        .getByRole("link", { name: /Merged PR/ })
        .locator('[data-github-kind="pull"][data-github-status="merged"]'),
    ).toBeVisible();
  });
});
