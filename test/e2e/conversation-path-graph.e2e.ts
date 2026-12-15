import { expect, type Locator, test } from "./fixtures.ts";

const selectAnswerParagraph = async (answer: Locator) => {
  await answer
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
};

const askSelectionIn = async (area: Locator) => {
  await selectAnswerParagraph(area.locator("[data-assistant-message]").last());
  const popup = area.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menu", { name: "引用して続ける先" })
    .getByRole("menuitem", { name: "サイドチャットで質問" })
    .click();
};

test("会話の分岐とサイドカラムの経路をひとつのグラフで確認し、3つの入口から移動できる（#644）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const send = async (prompt: string) => {
    await composer.fill(prompt);
    await composer.press("Enter");
    await expect(main.locator("[data-assistant-message]").last()).toContainText(
      prompt,
    );
    await expect(
      main.getByRole("button", { name: "停止", exact: true }),
    ).toHaveCount(0);
  };

  // 環境付きタスクと Wiki ノート（認可・ロール）を作る
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  const taskDialog = page.getByRole("dialog", { name: "新しいタスク" });
  await taskDialog
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("分岐経路グラフ確認");
  await taskDialog
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await taskDialog.getByRole("button", { name: "作成" }).click();
  await expect(taskDialog).toBeHidden();
  await expect(page).toHaveURL(/\/t\/.+/);

  const envRow = tree
    .locator("li[data-environment-id]")
    .filter({ hasText: "分岐経路グラフ確認" })
    .locator(":scope > div.group");
  const taskRow = tree
    .locator("li[data-task-id]")
    .filter({ hasText: "分岐経路グラフ確認" });
  for (const [title, body] of [
    ["ロール", "認可 で使う権限のまとまり。"],
    ["認可", "ロール で決める。"],
  ] as const) {
    await envRow.hover();
    await envRow
      .getByRole("button", { name: "環境「分岐経路グラフ確認」の Wiki を開く" })
      .click();
    await expect(page).toHaveURL(/\/wiki$/);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, level: 2 }),
    ).toBeVisible();
  }

  // タスクに新しいスレッドを作成して最初のやり取りを送る
  const taskRowGroup = taskRow.locator(":scope > div.group");
  await taskRowGroup.hover();
  await taskRowGroup
    .getByRole("button", { name: "「分岐経路グラフ確認」に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const rootUrl = page.url();
  await send("認可 の方式を比べて");

  // 経路 1: 元の会話 → サイドチャット → ノート「認可」 → ノート「ロール」
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const notes = page.getByRole("complementary", { name: "ノート" });

  await askSelectionIn(main);
  await sideInput.fill("認可 とは");
  await sideInput.press("Enter");
  const sideTerm = side.locator(
    "[data-assistant-message] button[data-wiki-term]",
    { hasText: "認可" },
  );
  await expect(sideTerm.last()).toBeVisible({ timeout: 15_000 });
  await sideTerm.last().click();
  await expect(
    notes.getByRole("heading", { name: "認可", level: 2 }),
  ).toBeVisible();
  await notes
    .first()
    .locator("[data-wiki-page-body] button[data-wiki-term]", {
      hasText: "ロール",
    })
    .first()
    .click();
  await expect(notes).toHaveCount(2);

  // 経路 2: 元の会話から別のサイドチャットを開く（経路 1 は隠れる）
  await askSelectionIn(main);
  await expect(notes).toHaveCount(0);

  // 会話の分岐を作る: 元の会話 → 分岐A → 分岐Aの子
  const fork = () =>
    main
      .locator("[data-assistant-message]")
      .last()
      .getByRole("button", { name: "ここから分岐" });
  await fork().click();
  await page.getByRole("button", { name: "新しい分岐を作成" }).click();
  await send("分岐Aの方針");
  const branchAUrl = page.url();
  expect(branchAUrl).not.toBe(rootUrl);

  await fork().click();
  await send("分岐Aの深掘り");
  const branchAChildUrl = page.url();
  expect(branchAChildUrl).not.toBe(branchAUrl);

  const branchMenuTrigger = page.getByRole("button", {
    name: "会話を切り替える",
  });
  const dialog = page.getByRole("dialog", { name: "分岐・経路グラフ" });
  const graphList = dialog.getByRole("list", { name: "経路のグラフ" });

  // 入口 1: 右上の分岐選択メニューから開く → 表示中の会話（分岐Aの深掘り）が強調される
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
    .click();
  await expect(dialog).toBeVisible();

  // 分岐点に回答番号と抜粋があり、種別バッジで分岐・サイドチャット・Wikiノートを見分けられる
  const rootNode = graphList.locator('[data-graph-kind="root"]');
  const rootForkNode = graphList.locator('[data-graph-kind="fork"]', {
    hasText: "1 番目の回答「参照: 出典",
  });
  const branchANode = graphList.locator('[data-graph-kind="branch"]', {
    hasText: "分岐Aの方針",
  });
  const branchAForkNode = graphList.locator('[data-graph-kind="fork"]', {
    hasText: "2 番目の回答「了解: 分岐Aの方針」",
  });
  const branchAChildNode = graphList.locator('[data-graph-kind="branch"]', {
    hasText: "分岐Aの深掘り",
  });
  await expect(rootNode).toContainText("元の会話");
  await expect(rootForkNode).toBeVisible();
  await expect(branchAForkNode).toBeVisible();
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");
  await expect(branchAChildNode).toContainText("分岐");
  await expect(branchAChildNode).toContainText("現在地");

  // 各分岐点は分岐元の会話と同じ列、分岐先は右の列に表示される。
  const left = (node: Locator) =>
    node.evaluate((element) => element.getBoundingClientRect().left);
  const [rootX, rootForkX, branchAX, branchAForkX, branchAChildX] =
    await Promise.all([
      left(rootNode),
      left(rootForkNode),
      left(branchANode),
      left(branchAForkNode),
      left(branchAChildNode),
    ]);
  expect(rootForkX).toBe(rootX);
  expect(branchAX).toBeGreaterThan(rootForkX);
  expect(branchAForkX).toBe(branchAX);
  expect(branchAChildX).toBeGreaterThan(branchAForkX);

  const hiddenWikiRoll = graphList.locator('[data-graph-kind="wiki"]', {
    hasText: "ノート「ロール」",
  });
  await expect(hiddenWikiRoll).toContainText("Wikiノート");

  // 会話の分岐の線は、既存の非表示サイドカラム経路と同じ暗い実線（muted・幅 1.5）で描かれる
  const branchEdge = dialog
    .locator('svg path[data-edge-kind="branch"]')
    .first();
  const hiddenColumnEdge = dialog
    .locator('svg path[data-edge-kind="column"][data-edge-tone="muted"]')
    .first();
  const activeColumnEdge = dialog
    .locator('svg path[data-edge-kind="column"][data-edge-tone="active"]')
    .first();
  await expect(branchEdge).toHaveAttribute("data-edge-tone", "muted");
  await expect(branchEdge).toHaveAttribute("stroke-width", "1.5");
  await expect(hiddenColumnEdge).toHaveAttribute("stroke-width", "1.5");
  await expect(activeColumnEdge).toHaveAttribute("stroke-width", "2.5");
  const [branchClass, hiddenClass] = await Promise.all([
    branchEdge.getAttribute("class"),
    hiddenColumnEdge.getAttribute("class"),
  ]);
  expect(branchClass).toBe(hiddenClass);

  const filterButton = dialog.getByRole("button", { name: "表示フィルタ" });
  const showForkPoints = dialog.getByRole("checkbox", { name: "分岐点を表示" });
  const allThreads = dialog.getByRole("checkbox", {
    name: "タスクの全スレッドを表示",
  });
  const showArchived = dialog.getByRole("checkbox", {
    name: "アーカイブ済みのスレッドと分岐も表示する",
  });
  await expect(showForkPoints).toHaveCount(0);
  await filterButton.click();
  await expect(allThreads).toBeChecked();
  await expect(showForkPoints).toBeChecked();
  await expect(showArchived).not.toBeChecked();
  await showForkPoints.uncheck();
  await expect(graphList.locator('[data-graph-kind="fork"]')).toHaveCount(0);
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");

  // 分岐先のノード（分岐Aの方針）を選ぶとその会話を開く
  await branchANode.click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(branchAUrl);

  // 分岐点を選ぶと分岐元の該当回答へ移動して強調される
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
    .click();
  await expect(showForkPoints).toHaveCount(0);
  await filterButton.click();
  await expect(showForkPoints).not.toBeChecked();
  await showForkPoints.check();
  await expect(rootForkNode).toBeVisible();
  await rootForkNode.click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(rootUrl);
  await expect(main.locator("[data-message-id].ring-amber-400")).toBeVisible();

  // 分岐Aへ移ってから、元の会話配下の隠れたサイドカラム（ノート「ロール」）を選ぶと
  // 起点の会話（元の会話）と「ロール」までのカラム経路が開く
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
    .click();
  await filterButton.click();
  await showForkPoints.uncheck();
  await branchANode.click();
  await expect(page).toHaveURL(branchAUrl);

  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
    .click();
  await hiddenWikiRoll.click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(rootUrl);
  await expect(notes).toHaveCount(2);
  await expect(
    notes.last().getByRole("heading", { name: "ロール", level: 2 }),
  ).toBeVisible();

  // 入口 2: カラム上部の「経路」メニューから開く → 操作元のカラムが強調される
  await page.getByRole("button", { name: "別の経路に切り替える" }).click();
  await page.getByRole("menuitem", { name: "グラフで表示" }).click();
  await expect(dialog).toBeVisible();
  await filterButton.click();
  await expect(showForkPoints).not.toBeChecked();
  const sideChatNode = graphList
    .locator('[data-graph-kind="side-chat"]', { hasText: "会話「認可 とは」" })
    .first();
  await expect(sideChatNode).toHaveAttribute("aria-current", "location");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 入口 3: コマンドパレットの「分岐・経路グラフを表示」
  // サイドカラム（ノート「ロール」）を操作対象にしているときは、そのカラムを強調する
  await notes.last().getByRole("heading", { name: "ロール", level: 2 }).click();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await expect(dialog).toBeVisible();
  await filterButton.click();
  await expect(showForkPoints).not.toBeChecked();
  await expect(hiddenWikiRoll).toHaveAttribute("aria-current", "location");
  await showForkPoints.check();
  await expect(rootForkNode).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // メインのチャットを操作対象にしているときは、表示中の会話（元の会話）を強調する
  await main.locator("[data-assistant-message]").last().click();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await expect(dialog).toBeVisible();
  await expect(rootNode).toHaveAttribute("aria-current", "location");

  // 閉じたノートと送信済みのサイドチャットをグラフから開き直す（#806）。
  const openGraph = async () => {
    await branchMenuTrigger.click();
    await page
      .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
      .click();
    await expect(dialog).toBeVisible();
  };
  await page.keyboard.press("Escape");
  await notes.last().getByRole("button", { name: "ノートを閉じる" }).click();
  await openGraph();
  await expect(hiddenWikiRoll).toContainText("閉じた");
  const key = await hiddenWikiRoll.getAttribute("data-graph-node");
  await expect(dialog.locator(`[data-graph-edge="${key}"]`)).toHaveAttribute(
    "stroke-dasharray",
    /\d/,
  );
  await hiddenWikiRoll.click();
  await expect(dialog).toBeHidden();
  await expect(notes).toHaveCount(2);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await openGraph();
  await expect(sideChatNode).toContainText("閉じた");
  await sideChatNode.click();
  await expect(dialog).toBeHidden();
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "認可",
  );
  await openGraph();
  await expect(sideChatNode).not.toContainText("閉じた");

  // 同じタスクの別スレッドから、元のスレッドの分岐へ移動できる。
  await page.keyboard.press("Escape");
  await taskRowGroup.hover();
  await taskRowGroup
    .getByRole("button", { name: "「分岐経路グラフ確認」に新しいスレッド" })
    .click();
  await expect(page).not.toHaveURL(rootUrl);
  await send("別のスレッドの質問");
  await page.keyboard.press("ControlOrMeta+k");
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await filterButton.click();
  await expect(allThreads).toBeChecked();
  await expect(rootNode).toHaveCount(2);
  await expect(rootNode.first()).toHaveAttribute("aria-current", "location");
  await expect(rootForkNode).toBeVisible();
  await allThreads.uncheck();
  await expect(rootNode).toHaveCount(1);
  await expect(branchAChildNode).toHaveCount(0);
  await allThreads.check();
  await branchAChildNode.click();
  await expect(page).toHaveURL(branchAChildUrl);

  // 分岐と別スレッドをアーカイブし、デフォルトでは非表示・チェックで表示されることを確認する。
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "「分岐Aの深掘り」をアーカイブ" })
    .click();
  await expect(page).toHaveURL(rootUrl);

  const otherThreadRow = taskRow
    .locator("li")
    .filter({ hasText: "別のスレッドの質問" })
    .first();
  await otherThreadRow.hover();
  await otherThreadRow
    .getByRole("button", { name: /「.*別のスレッドの質問.*」をアーカイブ/ })
    .click();
  await expect(otherThreadRow).toHaveCount(0);

  await openGraph();
  await expect(rootNode).toHaveCount(1);
  await expect(branchAChildNode).toHaveCount(0);
  await filterButton.click();
  await expect(showArchived).not.toBeChecked();
  await showArchived.check();
  await expect(rootNode).toHaveCount(2);
  await expect(
    graphList.locator('[data-graph-kind="root"]', {
      hasText: "別のスレッドの質問",
    }),
  ).toContainText("アーカイブ済み");
  await expect(branchAChildNode).toBeVisible();
  await expect(branchAChildNode).toContainText("アーカイブ済み");
});
