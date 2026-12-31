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

test("分岐・経路グラフを左ペインに表示し、ホバーでメインパネルに全種別プレビュー、クリック後もグラフを維持できる（#644・#863）", async ({
  page,
}) => {
  // CI では 20 秒前後かかり、重いテストと並ぶと既定の 30 秒を超える
  test.setTimeout(60_000);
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

  // 経路 2: 元の会話から別の未送信サイドチャット（下書き）を開く（経路 1 は隠れる）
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
  const graphPane = page.getByRole("region", { name: "分岐・経路グラフ" });
  const graphList = graphPane.getByRole("list", { name: "経路のグラフ" });
  const preview = page.locator("[data-graph-preview]");
  const backToListButton = page.getByRole("button", {
    name: "タスク一覧に切り替え",
  });

  // サイドバーを閉じた状態から入口 1（右上の分岐選択メニュー）で開くと、サイドバーが自動で開いて左ペインにグラフが出る
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect(page.locator("#sidebar")).toBeHidden();
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "分岐・経路グラフを表示", exact: true })
    .click();
  await expect(page.locator("#sidebar")).toBeVisible();
  await expect(graphPane).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "分岐・経路グラフ" }),
  ).toHaveCount(0);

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
  const sideChatNode = graphList
    .locator('[data-graph-kind="side-chat"]', { hasText: "会話「認可 とは」" })
    .first();
  const draftSideChatNode = graphList
    .locator('[data-graph-kind="side-chat"]', { hasText: "についての質問" })
    .first();
  const hiddenWikiRoll = graphList.locator('[data-graph-kind="wiki"]', {
    hasText: "ノート「ロール」",
  });

  await expect(rootNode).toContainText("元の会話");
  await expect(rootForkNode).toBeVisible();
  await expect(branchAForkNode).toBeVisible();
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");
  await expect(branchAChildNode).toContainText("分岐");
  await expect(branchAChildNode).toContainText("現在地");
  await expect(hiddenWikiRoll).toContainText("Wikiノート");

  // 各分岐点は分岐元の会話と同じ列、分岐先は右の列に表示される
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

  // 会話の分岐の線は、既存の非表示サイドカラム経路と同じ暗い実線（muted・幅 1.5）で描かれる
  const branchEdge = graphPane
    .locator('svg path[data-edge-kind="branch"]')
    .first();
  const hiddenColumnEdge = graphPane
    .locator('svg path[data-edge-kind="column"][data-edge-tone="muted"]')
    .first();
  const activeColumnEdge = graphPane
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

  // --- ホバープレビュー検証（全ノード種別・下書き保持・URL不変・markRead/select不発） ---
  await composer.fill("入力中の下書きを失わない");
  let mutatedDuringHover = false;
  const onRequest = (req: { url: () => string }) => {
    const url = req.url();
    if (
      url.includes("/orpc/chats/markRead") ||
      url.includes("/orpc/chats/select")
    ) {
      mutatedDuringHover = true;
    }
  };
  page.on("request", onRequest);

  // 1) 元の会話 (root) のホバープレビュー
  await rootNode.hover();
  await expect(preview).toBeVisible();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "root");
  await expect(preview).toContainText("認可 の方式を比べて");
  await expect(page).toHaveURL(branchAChildUrl);

  // 2) 分岐 (branch) のホバープレビュー
  await branchANode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "branch");
  await expect(preview).toContainText("分岐Aの方針");
  await expect(page).toHaveURL(branchAChildUrl);

  // 3) 分岐点 (fork) のホバープレビュー（該当回答が強調される）
  await branchAForkNode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "fork");
  await expect(
    preview.locator('[data-preview-highlighted="true"]'),
  ).toContainText("了解: 分岐Aの方針");
  await expect(page).toHaveURL(branchAChildUrl);

  // 4) サイドチャット (送信済み・未送信下書き) のホバープレビュー
  await sideChatNode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "side-chat");
  await expect(preview).toContainText("認可 とは");

  await draftSideChatNode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "side-chat");
  await expect(preview).toContainText(
    "まだ送信されていないサイドチャット（下書き）",
  );

  // 5) Wiki ノート (wiki) のホバープレビュー
  await hiddenWikiRoll.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "wiki");
  await expect(
    preview.getByRole("heading", { name: "ロール", level: 2 }),
  ).toBeVisible();
  await expect(preview).toContainText("認可 で使う権限のまとまり。");

  // Esc でカーソルをノード上に残したままプレビューだけを閉じる（#1034）。
  await page.keyboard.press("Escape");
  await expect(preview).toHaveCount(0);
  await page.waitForTimeout(400);
  await expect(preview).toHaveCount(0);
  await expect(graphPane).toBeVisible();
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");
  await expect(page).toHaveURL(branchAChildUrl);
  await expect(composer).toHaveValue("入力中の下書きを失わない");

  // 同じノードに入り直せば再表示でき、×で閉じても選択は変わらない。
  await page.mouse.move(5, 5);
  await hiddenWikiRoll.hover();
  const dismiss = preview.getByRole("button", { name: "プレビューを閉じる" });
  await dismiss.click();
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(branchAChildUrl);
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");

  // 閉じるボタンにフォーカスした Enter は移動ではなく閉じる操作になる。
  await draftSideChatNode.hover();
  await dismiss.focus();
  await page.keyboard.press("Enter");
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(branchAChildUrl);

  // 入力欄と IME にフォーカスがある場合は既存のキー操作を優先する。
  await composer.focus();
  await branchANode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "branch");
  await composer.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(preview).toBeVisible();
  await expect(composer).toHaveValue("入力中の下書きを失わない");
  await expect(page).toHaveURL(branchAChildUrl);

  // マウスをグラフ領域の外へ離すとプレビューが消え、元の会話と入力中の下書きがそのまま残る
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(branchAChildUrl);
  await expect(composer).toHaveValue("入力中の下書きを失わない");
  expect(mutatedDuringHover).toBe(false);
  page.off("request", onRequest);
  await composer.fill("");

  // フィルタ操作
  const filterButton = graphPane.getByRole("button", { name: "表示フィルタ" });
  const showForkPoints = graphPane.getByRole("checkbox", {
    name: "分岐点を表示",
  });
  const allThreads = graphPane.getByRole("checkbox", {
    name: "タスクの全スレッドを表示",
  });
  const showArchived = graphPane.getByRole("checkbox", {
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

  // クリック後も左ペインはグラフを表示したまま、現在地表示が移動先へ追従する
  await branchANode.hover();
  const jump = preview.getByRole("button", {
    name: /クリックまたはEnterで移動/,
  });
  await jump.hover();
  await page.waitForTimeout(400);
  await jump.click();
  await expect(graphPane).toBeVisible();
  await expect(preview).toHaveCount(0);
  await expect(page).toHaveURL(branchAUrl);
  await expect(branchANode).toHaveAttribute("aria-current", "location");
  await expect(branchANode).toContainText("現在地");

  // プレビューヘッダーへフォーカスを移す必要なく Enter でも移動できる。
  await page.evaluate(() => {
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await rootNode.hover();
  await expect(preview).toHaveAttribute("data-graph-preview-kind", "root");
  await page.keyboard.press("Enter");
  await expect(preview).toHaveCount(0);
  await expect(graphPane).toBeVisible();
  await expect(page).toHaveURL(rootUrl);
  await expect(rootNode).toHaveAttribute("aria-current", "location");
  await branchANode.click();
  await expect(page).toHaveURL(branchAUrl);

  // 分岐点を選ぶと分岐元の該当回答へ移動して強調され、左ペインはグラフのまま
  await showForkPoints.check();
  await expect(rootForkNode).toBeVisible();
  await rootForkNode.click();
  await expect(graphPane).toBeVisible();
  await expect(page).toHaveURL(rootUrl);
  await expect(main.locator("[data-message-id].ring-amber-400")).toBeVisible();

  // 分岐Aへ移ってから、元の会話配下の隠れたサイドカラム（ノート「ロール」）を選ぶと
  // 起点の会話（元の会話）と「ロール」までのカラム経路が開き、グラフは開いたまま現在地が「ロール」になる
  await branchANode.click();
  await expect(page).toHaveURL(branchAUrl);
  await hiddenWikiRoll.click();
  await expect(graphPane).toBeVisible();
  await expect(page).toHaveURL(rootUrl);
  await expect(notes).toHaveCount(2);
  await expect(
    notes.last().getByRole("heading", { name: "ロール", level: 2 }),
  ).toBeVisible();
  await expect(hiddenWikiRoll).toHaveAttribute("aria-current", "location");

  // 右端にスクロールしていてもプレビューはパネル全体を覆い、離れると元の位置に戻る（#895）。
  const stack = page.locator("[data-column-stack]").first();
  const offset = await stack.evaluate((el) => {
    el.scrollLeft = el.scrollWidth;
    return el.scrollLeft;
  });
  expect(offset).toBeGreaterThan(0);
  await rootNode.hover();
  await expect(preview).toContainText("認可 の方式を比べて");
  expect(await preview.boundingBox()).toEqual(await stack.boundingBox());
  await page.mouse.move(5, 5);
  await expect(preview).toHaveCount(0);
  expect(await stack.evaluate((el) => el.scrollLeft)).toBe(offset);
  await expect(notes).toHaveCount(2);

  // ヘッダーの「タスク一覧に切り替え」で通常の左ペインへ戻せる
  await backToListButton.click();
  await expect(graphPane).toHaveCount(0);
  await expect(tree).toBeVisible();

  // 入口 2: カラム上部の「経路」メニューから開く → 操作元のカラムが強調される
  await page.getByRole("button", { name: "別の経路に切り替える" }).click();
  await page.getByRole("menuitem", { name: "グラフで表示" }).click();
  await expect(graphPane).toBeVisible();
  await expect(sideChatNode).toHaveAttribute("aria-current", "location");
  await backToListButton.click();

  // 入口 3: コマンドパレットの「分岐・経路グラフを表示」
  // サイドカラム（ノート「ロール」）を操作対象にしているときは、そのカラムを強調する
  await notes.last().getByRole("heading", { name: "ロール", level: 2 }).click();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await expect(graphPane).toBeVisible();
  await expect(hiddenWikiRoll).toHaveAttribute("aria-current", "location");
  await backToListButton.click();

  // メインのチャットを操作対象にしているときは、表示中の会話（元の会話）を強調する
  await main.locator("[data-assistant-message]").last().click();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(palette).toBeVisible();
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await expect(graphPane).toBeVisible();
  await expect(rootNode).toHaveAttribute("aria-current", "location");

  // 閉じたノートと送信済みのサイドチャットをグラフから開き直す（#806）
  await notes.last().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(hiddenWikiRoll).toContainText("閉じた");
  const key = await hiddenWikiRoll.getAttribute("data-graph-node");
  await expect(graphPane.locator(`[data-graph-edge="${key}"]`)).toHaveAttribute(
    "stroke-dasharray",
    /\d/,
  );
  await hiddenWikiRoll.click();
  await expect(graphPane).toBeVisible();
  await expect(notes).toHaveCount(2);

  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(sideChatNode).toContainText("閉じた");
  await sideChatNode.click();
  await expect(graphPane).toBeVisible();
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "認可",
  );
  await expect(sideChatNode).not.toContainText("閉じた");

  // スレッド以外の画面（タスク概要）へ移動したら自動で通常のスレッド一覧へ戻る
  await page
    .getByRole("button", { name: "「分岐経路グラフ確認」のタスク概要を開く" })
    .click();
  await expect(page).toHaveURL(/\/t\/.+/);
  await expect(graphPane).toHaveCount(0);
  await expect(tree).toBeVisible();

  // 同じタスクの別スレッドから、元のスレッドの分岐へ移動できる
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
  const threadOrder = () =>
    rootNode.evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-graph-node")),
    );
  await expect(rootNode).toHaveCount(2);
  const beforeSelection = await threadOrder();
  await branchAChildNode.click();
  await expect(page).toHaveURL(branchAChildUrl);
  await expect(graphPane).toBeVisible();
  await expect(branchAChildNode).toHaveAttribute("aria-current", "location");
  await expect.poll(threadOrder).toEqual(beforeSelection);

  // グラフから親だけをアーカイブしても、閲覧中の子はそのまま残る（#976）。
  await graphPane
    .getByRole("button", { name: /この分岐をアーカイブ（分岐Aの方針/ })
    .click();
  await expect(branchANode).toContainText("アーカイブ済み");
  await expect(page).toHaveURL(branchAChildUrl);
  await graphPane
    .getByRole("button", { name: /この分岐を復元（分岐Aの方針/ })
    .click();
  await expect(branchANode).not.toContainText("アーカイブ済み");
  await graphPane
    .getByRole("button", {
      name: /このスレッドをアーカイブ（別のスレッドの質問/,
    })
    .click();
  await expect(rootNode).toHaveCount(1);
  await expect(page).toHaveURL(branchAChildUrl);
  if (!(await showArchived.isVisible())) await filterButton.click();
  await showArchived.check();
  await graphPane
    .getByRole("button", { name: /このスレッドを復元（別のスレッドの質問/ })
    .click();
  await showArchived.uncheck();
  await expect(rootNode).toHaveCount(2);

  // 分岐と別スレッドをアーカイブし、デフォルトでは非表示・チェックで表示されることを確認する
  await branchMenuTrigger.click();
  await page
    .getByRole("button", { name: "「分岐Aの深掘り」をアーカイブ" })
    .click();
  await expect(page).toHaveURL(rootUrl);

  await backToListButton.click();
  const otherThreadRow = taskRow
    .locator("li")
    .filter({ hasText: "別のスレッドの質問" })
    .first();
  await otherThreadRow.hover();
  await otherThreadRow
    .getByRole("button", { name: /「.*別のスレッドの質問.*」をアーカイブ/ })
    .click();
  await expect(otherThreadRow).toHaveCount(0);

  await page
    .getByRole("button", { name: "分岐・経路グラフに切り替え" })
    .click();
  await expect(graphPane).toBeVisible();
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

test("引用を保って初回から別の AI に分岐し、親は元の AI のまま（#872）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  const row = page.locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("合言葉は青い灯台です");
  await box.press("Enter");
  await expect(main.getByText("了解: 合言葉は青い灯台です")).toBeVisible();
  await askSelectionIn(main);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("引き継いだ合言葉を確認");
  const picker = side.getByRole("combobox", { name: "AI", exact: true });
  await picker.selectOption("codex");
  await expect(picker).toHaveValue("codex");
  await expect(input).toHaveValue("引き継いだ合言葉を確認");
  await expect(side.locator("blockquote")).toContainText("青い灯台");
  await input.press("Enter");
  await expect(
    side.getByText("新しいセッションに青い灯台を引き継ぎました。"),
  ).toBeVisible();
  await expect(picker).toHaveValue("codex");
  await expect(
    main.getByRole("combobox", { name: "AI", exact: true }),
  ).toHaveValue("claude-code");
});

test("全スレッドを表示中のグラフからタスクのスレッドを追加・再利用する（#897）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const task = await post("tasks/create", { name: "設計" });
  const chat = await post("chats/create", { taskId: task.id });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("検討事項");
  await composer.press("Enter");
  await expect(page.locator("[data-assistant-message]").last()).toContainText(
    "検討事項",
  );
  const open = page.getByRole("button", { name: "分岐・経路グラフに切り替え" });
  const pane = page.getByRole("region", { name: "分岐・経路グラフ" });
  const add = pane.getByRole("button", { name: "スレッドを追加" });
  await open.click();
  await pane.getByRole("button", { name: "表示フィルタ" }).click();
  const all = pane.getByRole("checkbox", { name: "タスクの全スレッドを表示" });
  await all.uncheck();
  await expect(add).toHaveCount(0);
  await all.check();
  await add.click();
  await expect(pane).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(chat.id));
  await expect(composer).toBeFocused();
  const url = page.url();
  const chats = await post("chats/list", {});
  expect(chats).toContainEqual(
    expect.objectContaining({ id: url.split("/c/")[1], taskId: task.id }),
  );
  await open.click();
  await add.click();
  await expect(pane).toHaveCount(0);
  await expect(composer).toBeFocused();
  await expect(page).toHaveURL(url);
  const unassigned = await post("chats/create", { taskId: null });
  await page.goto(`/c/${unassigned.id}`);
  await open.click();
  await expect(pane).toBeVisible();
  await expect(add).toHaveCount(0);
});

for (const scoped of [true, false]) {
  const scope = scoped ? "タスク限定ノート" : "スレッド限定ノート";
  test(`分岐・経路グラフで${scope}を作成する（#968）`, async ({ page }) => {
    const post = async (path: string, json: Record<string, unknown>) =>
      (
        await (
          await page.request.post("/orpc/" + path, {
            headers: { Authorization: "Bearer e2e-token" },
            data: { json },
          })
        ).json()
      ).json;
    const taskId = scoped
      ? (await post("tasks/create", { name: "設計" })).id
      : null;
    const chat = await post("chats/create", { taskId });
    await page.goto("/c/" + chat.id + "#token=e2e-token");
    await page
      .getByRole("button", { name: "分岐・経路グラフに切り替え" })
      .click();
    const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
    if (scoped) {
      await graph.getByRole("button", { name: "表示フィルタ" }).click();
      await graph
        .getByRole("checkbox", { name: "タスクの全スレッドを表示" })
        .uncheck();
    }
    const add = graph.getByRole("button", { name: "ノートを追加" });
    await add.click();
    const dialog = page.getByRole("dialog", { name: scope + "を追加" });
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    const node = graph.locator('[data-graph-kind="wiki"]');
    await expect(node).toHaveCount(0);
    await add.click();
    await dialog.getByLabel("ノートのタイトル").fill("作業記録");
    await dialog.getByLabel("本文（Markdown）").fill("確認した内容");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    const note = page.getByRole("complementary", { name: "ノート" });
    await expect(note).toContainText(scope);
    await expect(note).toContainText("確認した内容");
    await expect(node).toContainText("作業記録");
    await note.getByRole("button", { name: "ノートを閉じる" }).click();
    await node.click();
    await expect(note).toContainText("確認した内容");
  });
}

test("最近閉じたノートを1件だけ非表示にしてもタスク概要から開き直せる（#965）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post(`/orpc/${path}`, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  const { id: taskId } = await post("tasks/create", { name: "植物の観察" });
  const chat = await post("chats/create", { taskId });
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  const open = button("分岐・経路グラフに切り替え");
  await open.click();
  await button("表示フィルタ").click();
  await page
    .getByRole("checkbox", { name: "タスクの全スレッドを表示" })
    .uncheck();
  await button("表示フィルタ").click();

  const note = page.getByRole("complementary", { name: "ノート" });
  const nodes = page.locator('[data-graph-kind="wiki"]');
  for (const [title, body] of [
    ["観察記録", "新芽が出た。"],
    ["作業メモ", "観察記録 を確認する。"],
  ] as const) {
    await button("ノートを追加").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("ノートのタイトル").fill(title);
    await dialog.getByLabel("本文（Markdown）").fill(body);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(note).toContainText(body);
    await button("ノートを閉じる").click();
  }
  await expect(nodes).toHaveCount(2);
  await page
    .getByRole("button", { name: /観察記録.*を履歴から非表示/ })
    .click();
  await expect(note).toHaveCount(0);
  await expect(nodes).toHaveCount(1);
  await button("タスク一覧に切り替え").click();
  await open.click();
  await expect(nodes).toHaveCount(1);
  await expect(nodes).toContainText("作業メモ");
  await nodes.click();
  await expect(note).toContainText("観察記録 を確認する。");
  await page.goto(`/t/${taskId}`);
  await page
    .getByRole("button", { name: /観察記録/ })
    .first()
    .click();
  await expect(note.last()).toContainText("新芽が出た。");
});

test("閲覧・編集しているノートを保ってパレットからタスクのグラフを開く（#987）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post(`/orpc/${path}`, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  const { id: taskId } = await post("tasks/create", { name: "設計" });
  const parent = await post("chats/create", { taskId });
  await page.goto(`/c/${parent.id}#token=e2e-token`);
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("設計候補");
  await composer.press("Enter");
  await expect(page.locator("[data-assistant-message]").last()).toContainText(
    "設計候補",
  );
  const note = await post("wiki/create", {
    taskId,
    title: "検討メモ",
    aliases: [],
    body: "設計案の比較",
  });
  await page.goto(`/t/${taskId}/wiki/${note.id}#token=e2e-token`);
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  const openGraph = async () => {
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    await palette.getByRole("combobox").fill("分岐・経路グラフ");
    await palette
      .getByRole("option", { name: /分岐・経路グラフを表示/ })
      .click();
    await expect(graph.locator('[aria-current="location"]')).toContainText(
      "検討メモ",
    );
    await expect(graph).toContainText("設計候補");
  };
  await expect(page.getByRole("heading", { name: "検討メモ" })).toBeVisible();
  await openGraph();
  await page.getByRole("button", { name: "タスク一覧に切り替え" }).click();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const md = page.getByRole("textbox", { name: "本文（Markdown）" });
  await md.fill("調査中の内容。");
  await openGraph();
  await expect(md).toHaveValue("調査中の内容。");
  await expect(
    page.getByRole("button", { name: "編集", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await graph
    .locator('[data-graph-kind="root"]')
    .filter({ hasText: "設計候補" })
    .click();
  await expect(page).toHaveURL(new RegExp("/c/" + parent.id));
});

test("ノート起点の経路を左グラフでたどり、閉じたノートと質問の下書きを復元できる（#1061）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post(`/orpc/${path}`, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  const { id: taskId } = await post("tasks/create", { name: "経路タスク" });
  const create = (title: string, body: string) =>
    post("wiki/create", { taskId, title, aliases: [], body });
  await create("次段資料", "第三段の本文");
  await create("別資料", "質問から開く本文");
  await create("参照資料", "次段資料 を参照する。");
  const root = await create("起点資料", "参照資料 を参照する。");
  await page.goto(`/t/${taskId}/wiki/${root.id}#token=e2e-token`);
  await page.getByRole("heading", { name: "起点資料", exact: true }).waitFor();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  const current = graph.locator('[aria-current="location"]');
  const node = (label: string) =>
    graph.locator("[data-graph-node]").filter({ hasText: label });
  await expect(current).toContainText("起点資料");
  await page
    .locator("[data-wiki-page-body] button[data-wiki-term]", {
      hasText: "参照資料",
    })
    .hover();
  await page
    .getByRole("dialog", { name: "用語の説明" })
    .getByRole("button", { name: "サイドパネルで開く" })
    .click();
  const notes = page.getByRole("complementary", { name: "ノート" });
  const b = notes.filter({
    has: page.getByRole("heading", { name: "参照資料", exact: true }),
  });
  await expect(b).toBeVisible();
  await b.locator("button[data-wiki-term]", { hasText: "次段資料" }).click();
  const c = notes.filter({
    has: page.getByRole("heading", { name: "次段資料", exact: true }),
  });
  await expect(c).toBeVisible();
  await expect(current).toContainText("次段資料");
  await c.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(node("次段資料")).toBeVisible();
  await node("次段資料").hover();
  await expect(page.locator("[data-graph-preview]")).toContainText(
    "第三段の本文",
  );
  await page.keyboard.press("Enter");
  await expect(c).toBeVisible();
  await b.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("入力途中の質問");
  await expect(current).toContainText("参照資料");
  await expect(node("次段資料")).toBeVisible();
  await node("次段資料").click();
  await expect(c).toBeVisible();
  await graph.locator('[data-graph-kind="side-chat"]').click();
  await expect(input).toHaveValue("入力途中の質問");
  await input.fill("別資料 について");
  await input.press("Enter");
  const term = side.locator("[data-assistant-message] button[data-wiki-term]", {
    hasText: "別資料",
  });
  await expect(term.last()).toBeVisible({ timeout: 15000 });
  await term.last().click();
  await expect(current).toContainText("別資料");
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`/wiki/${root.id}`));
  await expect(graph.locator('[data-graph-kind="side-chat"]')).toContainText(
    "別資料 について",
  );
});

test("別スレッドの表示・非表示・閉じたカラムの経路をグラフで移動しても両方の下書きを維持する（#1063）", async ({
  page,
}) => {
  const post = async (path: string, json: Record<string, unknown>) =>
    (
      await (
        await page.request.post("/orpc/" + path, {
          headers: { Authorization: "Bearer e2e-token" },
          data: { json },
        })
      ).json()
    ).json;
  await page.setViewportSize({ width: 1280, height: 800 });
  const task = await post("tasks/create", { name: "経路の保存確認" });
  const a = await post("chats/create", { taskId: task.id });
  const noteRoot = await post("wiki/create", {
    taskId: task.id,
    title: "経路ノート起点",
    aliases: [],
    body: "起点の本文",
  });
  await page.goto(`/c/${a.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  const notes = page.getByRole("complementary", { name: "ノート" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const openGraph = () =>
    page.getByRole("button", { name: "分岐・経路グラフに切り替え" }).click();
  const send = async (prompt: string) => {
    await input.fill(prompt);
    await input.press("Enter");
    await expect(
      main.getByText(`了解: ${prompt}`, { exact: true }),
    ).toBeVisible();
  };
  const addNote = async (title: string) => {
    await graph.getByRole("button", { name: "ノートを追加" }).click();
    const dialog = page.getByRole("dialog", { name: "タスク限定ノートを追加" });
    await dialog.getByLabel("ノートのタイトル").fill(title);
    await dialog.getByLabel("本文（Markdown）").fill(`${title}の本文`);
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      notes.getByRole("heading", { name: title, level: 2 }),
    ).toBeVisible();
  };
  const byNode = (title: string) =>
    graph.locator("[data-graph-node]", { hasText: title });
  await send("経路Aの確認");
  await openGraph();
  await addNote("経路Aノート1");
  await addNote("経路Aノート2");
  await notes.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(byNode("経路Aノート2")).toContainText("閉じた");
  await askSelectionIn(main);
  await sideInput.fill("Aの保存された質問");
  const aDraft = graph.locator('[data-graph-kind="side-chat"]');
  await expect(aDraft).toBeVisible();
  const aDraftKey = await aDraft.getAttribute("data-graph-node");
  await graph.getByRole("button", { name: "スレッドを追加" }).click();
  await expect(graph).toHaveCount(0);
  await expect(page).not.toHaveURL(new RegExp(a.id));
  await send("経路Bの確認");
  const bUrl = page.url();
  await openGraph();
  await addNote("経路Bノート");
  await input.fill("Bの下書き");
  await expect(byNode("経路Aノート1")).toBeVisible();
  await expect(byNode("経路Aノート2")).toContainText("閉じた");
  await expect(
    graph.locator(`[data-graph-node="${aDraftKey}"]`),
  ).toHaveAttribute("data-graph-remembered-path", "true");
  await expect(
    graph.locator(`[data-graph-node="${aDraftKey}"]`),
  ).not.toHaveAttribute("aria-current", "location");
  await byNode("経路Aノート2").focus();
  await byNode("経路Aノート2").hover();
  const preview = page.locator("[data-graph-preview]");
  await expect(preview).toContainText("経路Aノート2の本文");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/c/${a.id}$`));
  await expect(
    notes.getByRole("heading", { name: "経路Aノート2", level: 2 }),
  ).toBeVisible();
  await expect(byNode("経路Aノート2")).toHaveAttribute(
    "aria-current",
    "location",
  );
  await expect(byNode("経路Aノート2")).not.toContainText("閉じた");
  await notes.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(byNode("経路Aノート2")).toContainText("閉じた");
  await graph.locator(`[data-graph-node="${aDraftKey}"]`).click();
  await expect(sideInput).toHaveValue("Aの保存された質問");
  await byNode("経路Bノート").click();
  await expect(page).toHaveURL(bUrl);
  await expect(input).toHaveValue("Bの下書き");
  await expect(
    notes.getByRole("heading", { name: "経路Bノート", level: 2 }),
  ).toBeVisible();
  await expect(byNode("経路Bノート")).toHaveAttribute(
    "aria-current",
    "location",
  );
  await graph.getByRole("button", { name: "表示フィルタ" }).click();
  const all = graph.getByRole("checkbox", { name: "タスクの全スレッドを表示" });
  await all.uncheck();
  await expect(byNode("経路Aノート1")).toHaveCount(0);
  await all.check();
  await expect(byNode("経路Aノート1")).toBeVisible();

  // ページの再読み込みをせず、Wiki のノート起点グラフからも同じ経路をたどる。
  await graph.getByRole("button", { name: "表示フィルタ" }).click();
  await page
    .getByRole("button", { name: "「経路の保存確認」のタスク概要を開く" })
    .click();
  await page.getByRole("button", { name: "Wiki を開く", exact: true }).click();
  await page
    .getByRole("navigation", { name: "ノート一覧" })
    .getByRole("button", { name: /経路ノート起点/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`/wiki/${noteRoot.id}$`));
  const noteUrl = page.url();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("分岐・経路グラフ");
  await palette.getByRole("option", { name: /分岐・経路グラフを表示/ }).click();
  await expect(graph.locator('[aria-current="location"]')).toContainText(
    "経路ノート起点",
  );
  await expect(byNode("経路Aノート1")).toBeVisible();
  await expect(byNode("経路Bノート")).toBeVisible();
  await expect(byNode("経路Aノート2")).toContainText("閉じた");
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await sideInput.fill("ノート起点の未送信下書き");
  await byNode("経路Aノート2").focus();
  await byNode("経路Aノート2").hover();
  await expect(preview).toContainText("経路Aノート2の本文");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/c/${a.id}$`));
  await expect(
    notes.getByRole("heading", { name: "経路Aノート2", level: 2 }),
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(noteUrl);
  await expect(sideInput).toHaveValue("ノート起点の未送信下書き");
});
