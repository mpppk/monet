import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const apiPost = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { json: T }).json;
};

test.describe("Wiki ノート一覧の折りたたみ（#845）", () => {
  test("ノートを開いた時は既定で折りたたまれており、開閉と状態保持ができる", async ({
    page,
  }) => {
    await open(page);
    const task = await apiPost<{ id: string }>(page, "tasks/create", {
      name: `ノート一覧折りたたみ-${Date.now()}`,
    });
    const noteA = await apiPost<{ id: string }>(page, "wiki/create", {
      taskId: task.id,
      title: "設計方針",
      aliases: ["architecture"],
      body: "設計方針の本文です。",
    });
    await apiPost<{ id: string }>(page, "wiki/create", {
      taskId: task.id,
      title: "運用手順",
      aliases: [],
      body: "運用手順の本文です。",
    });

    const noteListAside = page.locator("#wiki-note-list");
    const notesNav = page.getByRole("navigation", { name: "ノート一覧" });
    const openListButton = page.getByRole("button", {
      name: "ノート一覧を開く",
    });
    const collapseListButton = page.getByRole("button", {
      name: "ノート一覧を折りたたむ",
    });

    // 1. ノート未選択の Wiki 一覧画面ではノート一覧が表示されており、折りたたみボタンは出ない
    await page.goto(`/t/${task.id}/wiki#token=${TOKEN}`);
    await expect(noteListAside).toBeVisible();
    await expect(
      notesNav.getByRole("button", { name: /設計方針/ }),
    ).toBeVisible();
    await expect(openListButton).toHaveCount(0);
    await expect(collapseListButton).toHaveCount(0);

    // 2. ノートを開くと既定では左側のノート一覧が折りたたまれている
    await notesNav.getByRole("button", { name: /設計方針/ }).click();
    await expect(page).toHaveURL(new RegExp(`/t/${task.id}/wiki/${noteA.id}$`));
    await expect(page.getByRole("heading", { name: "設計方針" })).toBeVisible();
    await expect(noteListAside).toBeHidden();
    await expect(openListButton).toBeVisible();
    await expect(openListButton).toHaveAttribute("aria-expanded", "false");

    // 3. 「ノート一覧を開く」を押すと一覧が展開され、検索やノート切り替えができる
    await openListButton.click();
    await expect(noteListAside).toBeVisible();
    await expect(openListButton).toHaveCount(0);
    await expect(collapseListButton).toBeVisible();
    await expect(collapseListButton).toHaveAttribute("aria-expanded", "true");

    await page.getByRole("textbox", { name: "Wiki を検索" }).fill("運用");
    await expect(
      notesNav.getByRole("button", { name: "運用手順" }),
    ).toBeVisible();
    await expect(
      notesNav.getByRole("button", { name: /設計方針/ }),
    ).toHaveCount(0);

    // 4. 展開状態で別ノートへ移動・再読み込みしても展開状態が維持される
    await notesNav.getByRole("button", { name: "運用手順" }).click();
    await expect(page.getByRole("heading", { name: "運用手順" })).toBeVisible();
    await expect(noteListAside).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "運用手順" })).toBeVisible();
    await expect(noteListAside).toBeVisible();
    await expect(collapseListButton).toBeVisible();

    // 5. 「ノート一覧を折りたたむ」を押すと折りたたまれ、再読み込み後も維持される
    await collapseListButton.click();
    await expect(noteListAside).toBeHidden();
    await expect(openListButton).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "運用手順" })).toBeVisible();
    await expect(noteListAside).toBeHidden();
    await expect(openListButton).toBeVisible();

    // 6. 編集モード中でもノート一覧を開閉できる
    await page.getByRole("button", { name: "編集", exact: true }).click();
    await expect(
      page.getByRole("textbox", { name: "ノートのタイトル" }),
    ).toBeVisible();
    await expect(openListButton).toBeVisible();
    await openListButton.click();
    await expect(noteListAside).toBeVisible();
    await collapseListButton.click();
    await expect(noteListAside).toBeHidden();
  });
});
