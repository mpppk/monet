import { expect, type Locator, test } from "./fixtures.ts";

const hoverAndClick = async (row: Locator, button: Locator) => {
  await expect(async () => {
    await row.hover();
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
};

const askNoteNew = async (scope: Locator) => {
  await scope.getByRole("button", { name: "このノートについて質問" }).click();
  await scope
    .getByRole("menu", { name: "質問先を選択" })
    .getByRole("menuitem", { name: "新しいチャットで質問" })
    .click();
};

test("ノートのサイドチャットで edit_page / update_page した本文が回答完了を待たずに反映される（#646）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("サイド編集反映");
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await page.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const envRow = tree
    .locator("li[data-environment-id]")
    .filter({ has: page.getByText("サイド編集反映", { exact: true }) })
    .locator(":scope > div.group")
    .first();
  await hoverAndClick(
    envRow,
    envRow.getByRole("button", {
      name: "環境「サイド編集反映」の Wiki を開く",
    }),
  );
  await expect(page).toHaveURL(/\/wiki$/);

  const createNote = async (title: string, body: string) => {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  };

  await createNote("詳細事項", "変更前の本文です。");
  await createNote("用語解説", "基本の説明と関連する詳細事項を記載する。");

  // 1. メインに開いているノートのサイドチャットで edit_page し、回答完了前に反映されることを確認する
  const mainArticle = page.locator("article");
  await askNoteNew(mainArticle);
  const sideChat = page
    .getByRole("complementary", { name: "サイドチャット" })
    .last();
  const sideComposer = sideChat.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideComposer.fill(
    "Wiki を部分編集して続ける: 用語解説|基本の説明|メインの更新後説明",
  );
  await sideComposer.press("Enter");

  // 回答が継続中（停止ボタンが表示されていて完了テキストが未到着）の間にメイン本文が更新される
  await expect(mainArticle).toContainText("メインの更新後説明", {
    timeout: 10_000,
  });
  await expect(
    sideChat.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await expect(sideChat).not.toContainText("補足の確認が終わりました。");
  // 回答完了を待つ
  await expect(sideChat).toContainText("補足の確認が終わりました。", {
    timeout: 10_000,
  });
  await expect(
    sideChat.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();

  // 2. サイドチャット内の用語リンクから右側に「詳細事項」のノートペインを開く
  await sideComposer.fill("詳細事項について確認して");
  await sideComposer.press("Enter");
  const termInSide = sideChat
    .locator("[data-assistant-message] button[data-wiki-term]", {
      hasText: "詳細事項",
    })
    .first();
  await expect(termInSide).toBeVisible({ timeout: 10_000 });
  await termInSide.click();

  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane.getByRole("heading", { name: "詳細事項" })).toBeVisible();
  await expect(pane).toContainText("変更前の本文です。");

  // 右側のノートペインから「詳細事項」のサイドチャットを開く
  await askNoteNew(pane);
  const detailSide = page
    .getByRole("complementary", { name: "サイドチャット" })
    .last();
  await expect(detailSide).toContainText("詳細事項");
  const detailComposer = detailSide.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });

  // 3. edit_page による変更が回答完了を待たずに右側のノートペインへ反映される
  await detailComposer.fill(
    "Wiki を部分編集して続ける: 詳細事項|変更前の本文|edit_pageで更新した本文",
  );
  await detailComposer.press("Enter");

  await expect(pane).toContainText("edit_pageで更新した本文です。", {
    timeout: 10_000,
  });
  await expect(
    detailSide.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  await expect(detailSide).not.toContainText("補足の確認が終わりました。");
  await expect(detailSide).toContainText("補足の確認が終わりました。", {
    timeout: 10_000,
  });
  await expect(
    detailSide.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();

  // 4. update_page による全面更新も回答完了を待たずに右側のノートペインへ反映される
  await detailComposer.fill(
    "Wiki を全体更新して続ける: 詳細事項|update_pageで全面更新した本文です。",
  );
  await detailComposer.press("Enter");

  await expect(pane).toContainText("update_pageで全面更新した本文です。", {
    timeout: 10_000,
  });
  await expect(
    detailSide.getByRole("button", { name: "停止", exact: true }),
  ).toBeVisible();
  const lastAssistant = detailSide.locator("[data-assistant-message]").last();
  await expect(lastAssistant).not.toContainText("補足の確認が終わりました。");
  await expect(lastAssistant).toContainText("補足の確認が終わりました。", {
    timeout: 10_000,
  });
});
