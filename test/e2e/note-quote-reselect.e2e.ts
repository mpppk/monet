import { expect, type Locator, type Page, test } from "./fixtures.ts";

const selectText = (target: Locator, text: string) =>
  target.evaluate((root, needle) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes: { node: Node; start: number }[] = [];
    let all = "";
    for (
      let node = walker.nextNode();
      node !== null;
      node = walker.nextNode()
    ) {
      nodes.push({ node, start: all.length });
      all += node.textContent ?? "";
    }
    const at = all.indexOf(needle);
    if (at < 0) throw new Error(`text not found: ${needle}`);
    const locate = (offset: number, end: boolean) => {
      const found = nodes.findLast(({ node, start }) =>
        end
          ? start < offset && offset <= start + (node.textContent?.length ?? 0)
          : start <= offset,
      );
      if (found === undefined) throw new Error(`text not found: ${needle}`);
      return { node: found.node, offset: offset - found.start };
    };
    const from = locate(at, false);
    const to = locate(at + needle.length, true);
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }, text);

const hoverAndClick = async (row: Locator, button: Locator) => {
  await expect(async () => {
    await row.hover();
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
};

const setupTaskAndNote = async (page: Page, taskName: string) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page.getByRole("textbox", { name: "タスクの名前" }).fill(taskName);
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await page.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const envRow = tree
    .locator("li[data-environment-id]")
    .filter({ has: page.getByText(taskName, { exact: true }) })
    .locator(":scope > div.group")
    .first();
  await hoverAndClick(
    envRow,
    envRow.getByRole("button", { name: `環境「${taskName}」の Wiki を開く` }),
  );
  await expect(page).toHaveURL(/\/wiki$/);

  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("個人データ");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill(
      "本人以外にデータを渡す処理と、業務を外部に任せる処理の違いをまとめる。",
    );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "個人データ" })).toBeVisible();
  const wikiUrl = page.url();
  return { wikiUrl, tree };
};

test("ノートから開いたサイドチャットで複数の選択範囲と質問を一括送信できる（#1097）", async ({
  page,
}) => {
  const { wikiUrl, tree } = await setupTaskAndNote(page, "引用選び直し");

  // タスクにスレッドを作り、回答の用語から右側にノートペインを開く
  const taskRow = tree
    .locator("li[data-task-id]")
    .filter({ has: page.getByText("引用選び直し", { exact: true }) })
    .locator(":scope > div.group")
    .first();
  await hoverAndClick(
    taskRow,
    taskRow.getByRole("button", { name: /に新しいスレッド$/ }),
  );
  await expect(page).toHaveURL(/\/c\/.+/);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainComposer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await mainComposer.fill("個人データについて教えて");
  await mainComposer.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "個人データについて教えて",
  );

  const term = main
    .locator("[data-assistant-message] button[data-wiki-term]", {
      hasText: "個人データ",
    })
    .first();
  await term.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane.getByRole("heading", { name: "個人データ" })).toBeVisible();

  // チャット画面の右側で開いたノート: 箇所Aでサイドチャットを開き、入力途中で箇所Bを選び直す
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
  const paneBody = pane.locator("[data-wiki-page-body]");
  await selectText(paneBody, "本人以外にデータを渡す処理");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();

  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideQuestions = side.locator("[data-user-message]");
  const batch = side.getByRole("group", { name: "引用と質問" });
  const sendBatch = async (first: string, second: string) => {
    await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
      first,
    );
    const input = batch.getByRole("textbox", { name: "質問 2" });
    await expect(input).toBeFocused();
    await input.fill(second);
    await input.press("Enter");
    await expect(sideQuestions.last()).toContainText(first);
    await expect(sideQuestions.last()).toContainText(second);
  };
  const sideComposer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(side.locator("blockquote")).toHaveText(
    "本人以外にデータを渡す処理",
  );
  await sideComposer.fill("初回の質問本文");

  await selectText(paneBody, "業務を外部に任せる処理");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();

  // 同じサイドチャットの二つの引用をそれぞれ保持して送信する
  await expect(batch.locator("blockquote")).toHaveText([
    "本人以外にデータを渡す処理",
    "業務を外部に任せる処理",
  ]);
  await expect(sideQuestions).toHaveCount(0);
  await sendBatch("初回の質問本文", "初回の質問B");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(side.locator("blockquote")).toHaveText([
    "本人以外にデータを渡す処理",
    "業務を外部に任せる処理",
  ]);

  // 既存の会話がある状態でも、引用の選び直しが反映され、送信済みメッセージと引用が保持される
  await selectText(paneBody, "本人以外にデータを渡す処理");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(side.locator("blockquote").last()).toHaveText(
    "本人以外にデータを渡す処理",
  );
  await sideComposer.fill("2回目の質問本文");

  await selectText(paneBody, "違いをまとめる");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(side.locator("blockquote").last()).toHaveText("違いをまとめる");
  await sendBatch("2回目の質問本文", "2回目の質問B");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(side.locator("blockquote")).toHaveText([
    "本人以外にデータを渡す処理",
    "業務を外部に任せる処理",
    "本人以外にデータを渡す処理",
    "違いをまとめる",
  ]);

  // Wiki 画面へ移動し、ノート本文と Q&A の回答文の両方で引用の選び直しを確認する
  await page.goto(wikiUrl);
  await expect(page.getByRole("heading", { name: "個人データ" })).toBeVisible();
  const qas = page.getByRole("region", { name: "Q&A" }).getByRole("listitem");
  await expect(qas.first()).toBeVisible({ timeout: 10_000 });

  const wikiBody = page.locator("[data-wiki-page-body]");
  await selectText(wikiBody, "本人以外にデータを渡す処理");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();

  await expect(side.locator("blockquote").last()).toHaveText(
    "本人以外にデータを渡す処理",
  );
  await sideComposer.fill("Wiki本文からの質問");

  await selectText(wikiBody, "業務を外部に任せる処理");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(side.locator("blockquote").last()).toHaveText(
    "業務を外部に任せる処理",
  );
  await sendBatch("Wiki本文からの質問", "Wiki本文からの質問B");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });

  // Q&A の回答文を開き、回答文から箇所を選び直して引用が差し替わることを確認する
  await qas.first().getByRole("button", { name: "回答を開く" }).click();
  const qaAnswer = qas.first().locator("[data-wiki-qa]").last();
  await expect(qaAnswer).toContainText("文字の回答の要約");

  await selectText(qaAnswer, "文字の回答");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(side.locator("blockquote").last()).toHaveText("文字の回答");
  await sideComposer.fill("QA回答からの質問");

  await selectText(qaAnswer, "回答の要約");
  await expect(popup).toBeVisible();
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
  await expect(side.locator("blockquote").last()).toHaveText("回答の要約");
  await sendBatch("QA回答からの質問", "QA回答からの質問B");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const finalQuotes = side.locator("blockquote");
  await expect(finalQuotes).toHaveCount(8);
  await expect(finalQuotes.nth(6)).toHaveText("文字の回答");
  await expect(finalQuotes.nth(7)).toHaveText("回答の要約");
});

test("ノートの見たまま・Markdown編集モードの引用も一括送信する（#1097）", async ({
  page,
}) => {
  await setupTaskAndNote(page, "編集モードの引用");
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByRole("button", { name: "見たまま", exact: true }).click();
  const visual = page.locator("[data-note-edit-body]");
  await expect(visual).toBeVisible();
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await selectText(visual, "本人以外にデータを渡す処理");
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const batch = side.getByRole("group", { name: "引用と質問" });
  await side
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill("見たままの質問");
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const markdown = page.getByRole("textbox", { name: "本文（Markdown）" });
  await markdown.evaluate((node) => {
    const textarea = node as HTMLTextAreaElement;
    const text = "業務を外部に任せる処理";
    const offset = textarea.value.indexOf(text);
    textarea.focus();
    textarea.setSelectionRange(offset, offset);
  });
  for (const _ of "業務を外部に任せる処理")
    await markdown.press("Shift+ArrowRight");
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "見たままの質問",
  );
  const second = batch.getByRole("textbox", { name: "質問 2" });
  await second.fill("Markdownの質問");
  await second.press("Enter");
  await expect(side.locator("[data-user-message]").last()).toContainText(
    "見たままの質問",
  );
  await expect(side.locator("[data-user-message]").last()).toContainText(
    "Markdownの質問",
  );
  await expect(batch).toHaveCount(0);
});
