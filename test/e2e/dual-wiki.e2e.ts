import { tmpdir } from "node:os";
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

test.describe("環境の Wiki とタスク限定 Wiki の併用（#550）", () => {
  test("タスク設定で「両方」を選ぶと、両方の Wiki を開けて会話から同名ノートの参照・文脈に応じた作成・用語自動作成ができ、別タスクからは共有ノートのみ参照できる", async ({
    page,
  }) => {
    await open(page);
    const suffix = Date.now();
    const taskAName = `併用タスクA-${suffix}`;
    const taskBName = `共有確認タスクB-${suffix}`;

    const taskA = await apiPost<{
      id: string;
      environmentId: string;
      wikiId: string | null;
    }>(page, "tasks/create", { name: taskAName });
    const taskB = await apiPost<{
      id: string;
      environmentId: string;
      wikiId: string | null;
    }>(page, "tasks/create", {
      name: taskBName,
      environmentId: taskA.environmentId,
    });

    // 1. タスク A の設定で「環境の Wiki」「タスク限定 Wiki」「両方」から「両方」を選ぶ
    await page.goto(`/t/${taskA.id}#token=${TOKEN}`);
    const main = page.getByRole("main");
    await main.getByRole("button", { name: "タスクの設定" }).click();
    const settings = page.getByRole("dialog", { name: "タスクの設定" });
    await expect(
      settings.getByRole("radio", { name: "環境の Wiki" }),
    ).toBeChecked();
    await expect(
      settings.getByRole("radio", { name: "タスク限定 Wiki" }),
    ).toBeVisible();
    const bothRadio = settings.getByRole("radio", { name: "両方" });
    await bothRadio.check();
    await expect(bothRadio).toBeChecked();
    await expect(bothRadio).toBeEnabled();
    await settings.getByRole("button", { name: "閉じる" }).first().click();

    // 2. タスク概要から両方の Wiki を開け、それぞれに同名ノート「デプロイ手順」を作成できる
    const openWiki = main.getByRole("button", { name: "Wiki を開く" });
    const wikiMenu = main.getByRole("menu", { name: "Wiki を開く" });
    await expect(openWiki).toHaveCount(1);
    await openWiki.press("ArrowDown");
    await expect(
      wikiMenu.getByRole("menuitem", { name: "環境の Wiki" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/environment-wiki$/);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page
      .getByRole("textbox", { name: "ノートのタイトル" })
      .fill("デプロイ手順");
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("チーム全員で共有する標準のデプロイ手順です。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "デプロイ手順" }),
    ).toBeVisible();
    // ノートを開いた直後は既定でノート一覧が折りたたまれているため展開する（#845）
    await page.getByRole("button", { name: "ノート一覧を開く" }).click();
    const notesList = page.getByRole("navigation", { name: "ノート一覧" });
    await expect(notesList).toContainText("環境の Wiki");

    // 概要の編集モードからもタスク限定 Wiki を開ける
    await page.goto(`/t/${taskA.id}#token=${TOKEN}`);
    await main.getByRole("button", { name: "編集", exact: true }).click();
    await openWiki.click();
    await wikiMenu.getByRole("menuitem", { name: "タスク限定 Wiki" }).click();
    await expect(page).toHaveURL(/\/wiki$/);
    // Wiki 画面内の切り替えボタンも両方向に使える（#550）
    const switcher = page.getByRole("group", {
      name: "表示する Wiki の切り替え",
    });
    await switcher.getByRole("button", { name: "環境の Wiki" }).click();
    await expect(page).toHaveURL(/\/environment-wiki$/);
    await switcher.getByRole("button", { name: "タスク限定 Wiki" }).click();
    await expect(page).toHaveURL(/\/wiki$/);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page
      .getByRole("textbox", { name: "ノートのタイトル" })
      .fill("デプロイ手順");
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("このタスクだけの暫定デプロイメモです。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "デプロイ手順" }),
    ).toBeVisible();
    await expect(notesList).toContainText("タスク限定 Wiki");

    // 3. タスク A の会話で両方の Wiki の同名ノートを一覧でき、文脈に応じてそれぞれの Wiki に保存される
    const chat = await apiPost<{ id: string }>(page, "chats/create", {
      taskId: taskA.id,
    });
    await page.goto(`/c/${chat.id}#token=${TOKEN}`);
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });

    await box.fill("Wiki を一覧して");
    await box.press("Enter");
    const listReply = main.locator("[data-assistant-message]").last();
    await expect(listReply).toContainText("環境の Wiki のページ");
    await expect(listReply).toContainText("タスク限定 Wiki のページ");
    // 同名ノート「デプロイ手順」が両方のセクションに出る
    const listText = (await listReply.textContent()) ?? "";
    expect(listText.match(/デプロイ手順（id:/g)?.length).toBe(2);

    // 環境共通の手順 → 環境の Wiki へ作成
    await box.fill(
      "文脈で Wiki に書く: 共通リリース手順|全タスクで使うリリース手順",
    );
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "環境の Wiki の「共通リリース手順」に書きました。",
    );

    // タスク固有の判断メモ → タスク限定 Wiki へ作成
    await box.fill("文脈で Wiki に書く: 個別判断メモ|このタスク限りの判断記録");
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "タスク限定 Wiki の「個別判断メモ」に書きました。",
    );

    // 用語ノートの自動作成でも文脈ごとに作成先が分かれる
    await box.fill("「共通仕様書」と「暫定調査ログ」について教えて");
    await box.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      "「共通仕様書」と「暫定調査ログ」について教えて",
    );

    // 4. 両方の Wiki のノートを確認（環境の Wiki に共有ノート、タスク限定 Wiki に個別ノート）
    await expect(async () => {
      const envPages = await apiPost<{ title: string }[]>(page, "wiki/list", {
        taskId: taskA.id,
        environmentWiki: true,
      });
      const taskPages = await apiPost<{ title: string }[]>(page, "wiki/list", {
        taskId: taskA.id,
      });
      expect(envPages.map((p) => p.title)).toEqual(
        expect.arrayContaining([
          "デプロイ手順",
          "共通リリース手順",
          "共通仕様書",
        ]),
      );
      expect(envPages.map((p) => p.title)).not.toContain("個別判断メモ");
      expect(envPages.map((p) => p.title)).not.toContain("暫定調査ログ");
      expect(taskPages.map((p) => p.title)).toEqual(
        expect.arrayContaining([
          "デプロイ手順",
          "個別判断メモ",
          "暫定調査ログ",
        ]),
      );
      expect(taskPages.map((p) => p.title)).not.toContain("共通リリース手順");
    }).toPass({ timeout: 10_000 });

    // 5. 回答本文の用語リンクで両方の Wiki のノートを開け、所属 Wiki が表示される
    await expect(
      main.locator("button[data-wiki-term]", { hasText: "共通仕様書" }).first(),
    ).toBeVisible({ timeout: 15_000 });
    await main
      .locator("button[data-wiki-term]", { hasText: "共通仕様書" })
      .first()
      .click();
    const notePane = page.getByRole("complementary", { name: "ノート" });
    await expect(notePane).toContainText("環境の Wiki");
    await expect(notePane).toContainText("共通仕様書");

    // 6. 同じ環境の別タスク B からは共有ノートを参照でき、タスク限定 Wiki のノートは見えない
    await page.goto(`/t/${taskB.id}/wiki#token=${TOKEN}`);
    await expect(
      notesList.getByRole("button", { name: "共通リリース手順" }),
    ).toBeVisible();
    await expect(
      notesList.getByRole("button", { name: "共通仕様書" }),
    ).toBeVisible();
    await expect(
      notesList.getByRole("button", { name: "個別判断メモ" }),
    ).toHaveCount(0);
    await expect(
      notesList.getByRole("button", { name: "暫定調査ログ" }),
    ).toHaveCount(0);
  });
});

test("Wiki が一つなら概要から直接開き、利用できる Wiki がなければボタンを出さない（#576）", async ({
  page,
}) => {
  await open(page);
  const environment = await apiPost<{ id: string }>(
    page,
    "environments/create",
    {
      name: "Wiki なしの環境",
      directories: [tmpdir()],
      wikiId: null,
    },
  );
  const shared = await apiPost<{ id: string }>(page, "tasks/create", {
    name: "環境の Wiki のみ",
  });
  const scoped = await apiPost<{ id: string }>(page, "tasks/create", {
    name: "タスク限定 Wiki のみ",
    environmentId: environment.id,
  });
  const openWiki = page
    .getByRole("main")
    .getByRole("button", { name: "Wiki を開く" });
  await page.goto(`/t/${shared.id}#token=${TOKEN}`);
  await openWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${shared.id}/wiki$`));

  await page.goto(`/t/${scoped.id}#token=${TOKEN}`);
  await expect(
    page.getByRole("heading", { name: "タスク限定 Wiki のみ" }),
  ).toBeVisible();
  await expect(openWiki).toHaveCount(0);
  await apiPost(page, "tasks/setWikiMode", { id: scoped.id, wikiMode: "task" });
  await page.reload();
  await openWiki.click();
  await expect(page).toHaveURL(new RegExp(`/t/${scoped.id}/wiki$`));
});
