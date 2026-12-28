import path from "node:path";
import { version } from "../../src/version.ts";
import { CODEX_WRITER_FIXTURE_MODEL } from "../helpers/codex-writer-fixture.ts";
import {
  expect,
  type Locator,
  type Page,
  storedFilter,
  test,
} from "./fixtures.ts";

const TOKEN = "e2e-token";

const unreadCount = async (page: Page, titles: string[]) => {
  const response = await page.request.post("/orpc/chats/list", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: {} },
  });
  expect(response.ok()).toBe(true);
  const { json } = (await response.json()) as {
    json: { title: string; unreadToken?: string }[];
  };
  return json.filter((chat) => titles.includes(chat.title) && chat.unreadToken)
    .length;
};

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

/**
 * 今開いている画面のタスク（無ければ未所属）に、サイドバーの行の操作で新しいスレッドを作る。
 * タスクの概要・Wiki（`/t/<id>`）ならそのタスク、スレッドならその所属先。
 */
const newChat = async (page: Page) => {
  const before = page.url();
  const path = new URL(before).pathname;
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const taskId = /^\/t\/([^/]+)/.exec(path)?.[1];
  const owner =
    taskId !== undefined
      ? tree.locator(`li[data-task-id="${taskId}"]`)
      : path.startsWith("/c/")
        ? tree
            .locator("li[data-task-id], li[data-unassigned]")
            .filter({ has: page.locator('[aria-current="page"]') })
            .last()
        : tree.locator("li[data-unassigned]");
  const row = owner.locator(":scope > div.group");
  await hoverAndClick(
    row,
    row.getByRole("button", { name: /に新しいスレッド$/ }),
  );
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/c\/.+/);
};

/**
 * 行にマウスを乗せて、乗せている間だけ出るボタンを押す。
 * 左ペインが描き直されて行が動くと、マウスが外れてボタンが隠れるので、乗せ直してやり直す。
 */
const hoverAndClick = async (row: Locator, button: Locator) => {
  await expect(async () => {
    await row.hover();
    await button.click({ timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
};

const send = async (page: Page, text: string) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await openComposer(page);
  await box.fill(text);
  await box.press("Enter");
};

/**
 * メインの入力欄が閉じていれば、「メッセージを追加」で開く（#272）。
 * 読むために開いた会話では入力欄を閉じている。
 */
const openComposer = async (page: Page) => {
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = page
    .getByRole("region", { name: "メインのチャット" })
    .getByTestId("open-composer");
  // 会話を読み込み終えて、入力欄か「メッセージを追加」が出るまで待つ
  await expect(box.or(opener).first()).toBeVisible();
  // 入力欄が自分で開くこともある（分岐の起点を選んだときなど）ので、間に合わなくてもよい
  if (!(await box.isVisible())) {
    await opener.click({ timeout: 3_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
};

/** サイドチャットの入力欄が閉じていれば開く（#272）。 */
const openSideComposer = async (side: Locator) => {
  const box = side.getByRole("textbox", { name: "サイドチャットのメッセージ" });
  const opener = side.getByTestId("open-composer");
  await expect(box.or(opener).first()).toBeVisible();
  // 入力欄が自分で開くこともある（分岐の起点を選んだときなど）ので、間に合わなくてもよい
  if (!(await box.isVisible())) {
    await opener.click({ timeout: 3_000 }).catch(() => {});
  }
  await expect(box).toBeVisible();
};

/** モデル選択のボタン（#183）。`data-model` に選択中のモデル ID を持つ。 */
const modelButton = (scope: Page | Locator) =>
  scope.getByRole("button", { name: /^モデル: / });

/** モデルを選ぶ。最初の階層に無ければ「その他のモデル」から選ぶ。 */
const pickModel = async (scope: Page | Locator, name: string) => {
  await modelButton(scope).click();
  const menu = scope.getByRole("menu", { name: "モデル", exact: true });
  const item = menu.getByRole("menuitemradio", { name, exact: true });
  if ((await item.count()) === 0) {
    await menu.getByRole("menuitem", { name: "その他のモデル" }).click();
  }
  await item.click();
};

/** 「このノートについて質問」メニューから「新しいチャットで質問」を選ぶ（#557）。 */
const askNoteNew = async (scope: Page | Locator) => {
  await scope.getByRole("button", { name: "このノートについて質問" }).click();
  await scope
    .getByRole("menu", { name: "質問先を選択" })
    .getByRole("menuitem", { name: "新しいチャットで質問" })
    .click();
};

const askNoteContinue = async (scope: Page | Locator) => {
  await scope.getByRole("button", { name: "このノートについて質問" }).click();
  await scope
    .getByRole("menuitem", { name: "前の会話に続ける", exact: true })
    .click();
};

/** 生成が終わるまで待つ（入力欄を閉じていれば、「メッセージを追加」が生成中でなくなるまで。#272）。 */
const idle = (page: Page) =>
  expect(
    page
      .getByRole("button", { name: "送信", exact: true })
      .or(page.locator('[data-testid="open-composer"]:not([data-busy])'))
      .first(),
  ).toBeVisible({ timeout: 15_000 });

test("トークンを URL から消し、送信した発話に回答がストリーミングされる", async ({
  page,
}) => {
  await open(page);
  await expect(page).not.toHaveURL(/token=/);
  await newChat(page);
  await send(page, "こんにちは");
  await expect(page.getByText("了解: こんにちは")).toBeVisible();
  await idle(page);
  // 使用量とタイトル。入出力トークン数は出さない（#184）
  await expect(page.getByText(/\$0\.0010・/).first()).toBeVisible();
  await expect(page.getByText(/トークン/)).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .getByText("こんにちは"),
  ).toBeVisible();
});

test("ヘッダとサイドバーで省略されたスレッド名にホバーすると全文を読める（#579、#833）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "短いスレッド名");
  await idle(page);
  await newChat(page);
  const longTitle =
    "本番環境へのリリース手順と障害時の切り戻し手順について、担当者と確認項目を整理する".repeat(
      2,
    );
  const id = new URL(page.url()).pathname.split("/").at(-1);
  const response = await page.request.post("/orpc/chats/rename", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { id, title: longTitle } },
  });
  expect(response.ok()).toBe(true);
  await page.reload();
  await page.setViewportSize({ width: 980, height: 800 });
  const header = page.getByRole("main").locator(":scope > header");
  const title = header.locator(".truncate").filter({ hasText: longTitle });
  const tooltip = header.locator('[role="tooltip"]');
  await expect(tooltip).toHaveCount(1);
  await expect(tooltip).toBeHidden();
  await title.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveText(longTitle);

  const sidebar = page.getByRole("navigation", { name: "スレッド一覧" });
  const longLabel = sidebar.getByText(longTitle, { exact: true });
  await longLabel.hover();
  await expect(tooltip).toBeHidden();
  const sidebarTooltip = page
    .getByRole("tooltip")
    .filter({ hasText: longTitle });
  await expect(sidebarTooltip).toBeVisible();
  await page.mouse.move(900, 500);
  await expect(sidebarTooltip).toHaveCount(0);
  await longLabel.hover();
  await expect(sidebarTooltip).toBeVisible();
  await longLabel.click();
  await expect(sidebarTooltip).toHaveCount(0);
  await sidebar.getByText("短いスレッド名", { exact: true }).hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await page.setViewportSize({ width: 2300, height: 800 });
  await expect(tooltip).toHaveCount(0);
  await page.setViewportSize({ width: 980, height: 800 });
  await expect(tooltip).toHaveCount(1);
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByRole("button", { name: "短いスレッド名", exact: true })
    .click();
  await header.getByText("短いスレッド名", { exact: true }).hover();
  await expect(tooltip).toHaveCount(0);
});

test("サイドバーで省略されたタスク名にホバーすると全文を読める", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "短いタスク名");
  const longName =
    "本番環境へのリリース手順と障害時の切り戻し手順について、担当者と確認項目を整理するタスク".repeat(
      2,
    );
  await createTask(page, longName);

  const longLabel = taskRow(page, longName).getByText(longName, {
    exact: true,
  });
  const taskTooltip = page.getByRole("tooltip").filter({ hasText: longName });
  await longLabel.hover();
  await expect(taskTooltip).toBeVisible();
  await page.mouse.move(900, 500);
  await expect(taskTooltip).toHaveCount(0);
  await longLabel.hover();
  await expect(taskTooltip).toBeVisible();
  await longLabel.click();
  await expect(taskTooltip).toHaveCount(0);

  await taskRow(page, "短いタスク名")
    .getByText("短いタスク名", { exact: true })
    .hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("質問の本文の URL をリンクにし、長い URL は吹き出しの幅で折り返す（#399）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const chat = page.getByRole("region", { name: "メインのチャット" });
  const question = chat.locator("[data-user-message]").last();

  // 日本語の文中の複数の URL。括弧や句読点はリンクに含めない
  await send(
    page,
    "仕様はhttps://example.com/specを見て。比較（https://example.org/a）と\nhttps://example.net/b.",
  );
  await idle(page);
  const links = question.getByRole("link");
  await expect(links).toHaveCount(3);
  await expect(links.nth(0)).toHaveAttribute(
    "href",
    "https://example.com/spec",
  );
  await expect(links.nth(1)).toHaveAttribute("href", "https://example.org/a");
  await expect(links.nth(2)).toHaveAttribute("href", "https://example.net/b");
  // チャットを開いたまま、新しいタブで開く
  await expect(links.nth(0)).toHaveAttribute("target", "_blank");
  // 本文と改行はそのまま
  await expect(question).toContainText(
    "仕様はhttps://example.com/specを見て。比較（https://example.org/a）と\nhttps://example.net/b.",
    { useInnerText: true },
  );

  // 開き直してもリンクになる
  await page.reload();
  await expect(
    chat.locator("[data-user-message]").last().getByRole("link"),
  ).toHaveCount(3);

  // 長い URL だけを送っても、吹き出しがカラムからはみ出さない。狭くしても折り返して全文を読める
  const longUrl = `https://example.com/${"very-long-path-segment-".repeat(20)}end`;
  await send(page, longUrl);
  await idle(page);
  const bubble = chat
    .locator("[data-user-message]")
    .last()
    .locator(".rounded-2xl");
  await expect(bubble.getByRole("link")).toHaveAttribute("href", longUrl);
  const fits = async () => {
    const [box, column] = await Promise.all([
      bubble.boundingBox(),
      chat.boundingBox(),
    ]);
    const overflow = await bubble.evaluate(
      (element) => element.scrollWidth - element.clientWidth,
    );
    return (
      box !== null &&
      column !== null &&
      box.x >= column.x &&
      box.x + box.width <= column.x + column.width &&
      overflow <= 0
    );
  };
  expect(await fits()).toBe(true);
  await page.setViewportSize({ width: 700, height: 800 });
  await expect.poll(fits).toBe(true);
  await expect(bubble).toContainText(longUrl);
});
test("開いているページに起動トークンが渡されたら認証する", async ({
  browser,
}) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto("/");
  await expect(
    page.getByText("アクセス用のトークンがありません"),
  ).toBeVisible();
  await page.evaluate((token) => {
    window.location.hash = `token=${token}`;
  }, TOKEN);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(page).not.toHaveURL(/token=/);
  await newChat(page);
  await send(page, "PWA で再起動");
  await expect(page.getByText("了解: PWA で再起動")).toBeVisible();
  await context.close();
});

test("保存済みの回答に含まれる Cosense リンクをキーボードで開ける", async ({
  page,
  context,
}) => {
  await context.route("https://cosen.se/**", (route) =>
    route.fulfill({ body: "Cosense" }),
  );
  await open(page);
  await newChat(page);
  await send(page, "参照先は [/Nota/日本語 ページ#1]");
  const link = page.getByRole("link", {
    name: "[/Nota/日本語 ページ#1]",
    exact: true,
  });
  const url = `https://cosen.se/Nota/${encodeURIComponent("日本語 ページ#1")}`;
  await expect(link).toHaveAttribute("href", url);
  await idle(page);
  await page.reload();
  const opened = page.waitForEvent("popup");
  await link.press("Enter");
  await expect(await opened).toHaveURL(url);
});

test("生成中にリロードしても、同じ会話が開いて続きが表示される", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "ゆっくり数えて");
  await expect(page.locator("main")).toContainText("3");
  await page.reload();
  await expect(page.locator("main")).toContainText("40", { timeout: 15_000 });
  await idle(page);
});

test("閉じた回答で省略された要約の全文を読める（#701）", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 820 });
  await open(page);
  await newChat(page);
  await send(page, "要約が長くなる質問");
  await idle(page);
  await send(page, "短い要約になる質問");
  await idle(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await main.getByRole("button", { name: "回答を閉じる", exact: true }).click();
  const long = main.getByRole("button", { name: /^回答を開く: 再送が発生/ });
  const short = main.getByRole("button", { name: /^回答を開く: 要約（/ });
  const tooltip = page.getByRole("tooltip");

  await long.hover();
  await expect(tooltip).toContainText("最後に照合手順を確認します。");
  await expect(long).toHaveAttribute("aria-expanded", "false");
  await short.hover();
  await expect(tooltip).toHaveCount(0);

  await long.focus();
  await expect(tooltip).toBeVisible();
  await long.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await long.click();
  await expect(long).toHaveCount(0);
  await expect(main.getByText("了解: 要約が長くなる質問")).toBeVisible();
});

test("回答を質問ごとに開閉でき、生成中の開閉状態を保つ", async ({ page }) => {
  await open(page);
  await newChat(page);
  // ヘッダーにも会話の名前（最初の質問）が出るので、チャットの中だけを見る
  const main = page.getByRole("region", { name: "メインのチャット" });
  // 閉じた回答は要約を出すので、名前は「回答を開く: <要約>」になる
  const toggles = main.getByRole("button", { name: /^回答を(開く|閉じる)/ });
  const firstAnswer = main.getByText("了解: 最初の質問");
  await send(page, "最初の質問");
  await idle(page);
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "true");

  await send(page, "ゆっくり数えて");
  const streaming = main.locator("[data-assistant-message]").last();
  await expect(streaming).toContainText("3");
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "false");
  await expect(firstAnswer).toBeHidden();
  // 閉じた回答には、「回答を開く」の代わりに回答のあとに作られた要約を出す
  await expect(toggles.first()).toHaveAccessibleName(
    "回答を開く: 要約（9 文字の回答）",
  );
  await expect(main.getByText("最初の質問", { exact: true })).toBeVisible();
  await expect(toggles.last()).toHaveAttribute("aria-expanded", "true");
  await toggles.last().press("Space");
  await expect(streaming).toBeHidden();
  await expect(streaming).toContainText("10");
  await expect(toggles.last()).toHaveAttribute("aria-expanded", "false");
  await expect(main.getByRole("button", { name: "停止" })).toBeVisible();
  await toggles.last().press("Enter");
  await expect(streaming).toBeVisible();
  await expect(streaming).toContainText("10");
  await idle(page);

  await toggles.first().click();
  await expect(firstAnswer).toBeVisible();
  await expect(
    main
      .locator("[data-assistant-message]")
      .first()
      .getByText(/\$0\.0010・/),
  ).toBeVisible();
  await toggles.last().click();
  await expect(streaming).toBeHidden();
  await page.reload();
  await expect(toggles.first()).toHaveAttribute("aria-expanded", "false");
  // 保存した要約は、読み込み直しても出る
  await expect(toggles.first()).toHaveAccessibleName(
    "回答を開く: 要約（9 文字の回答）",
  );
  await expect(toggles.last()).toHaveAttribute("aria-expanded", "true");
  await expect(toggles.last()).toHaveText("回答を閉じる");
  await expect(firstAnswer).toBeHidden();
  await expect(streaming).toBeVisible();
});

test("ルーティンの今すぐ実行で別のタスクの関連リンクと説明を更新できる（#713）", async ({
  page,
}, testInfo) => {
  test.setTimeout(45_000);
  await open(page);
  await createTask(page, "外部 TODO の同期先");
  const taskUrl = page.url();
  const taskId = new URL(taskUrl).pathname.split("/").at(-1);
  const openRoutines = async () => {
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "ルーティン", exact: true })
      .click();
    return page.getByRole("dialog", { name: "ルーティン" });
  };

  const dialog = await openRoutines();
  await dialog.getByRole("button", { name: "新しいルーティン" }).click();
  await dialog
    .getByRole("textbox", { name: "名前", exact: true })
    .fill("外部 TODO を取り込む");
  await dialog
    .getByRole("textbox", { name: "プロンプト" })
    .fill(`ルーティンの同期テスト: ${taskId}`);
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.getByRole("button", { name: "今すぐ実行" }).click();

  const history = dialog.getByRole("region", { name: "実行履歴" });
  await expect(history).toContainText("手動実行");
  await expect(history).toContainText("承認待ち");
  await testInfo.attach("ルーティンの手動実行と承認待ち", {
    body: await dialog.screenshot(),
    contentType: "image/png",
  });
  await history.getByRole("link", { name: "スレッドを開く" }).click();
  const cards = page.getByRole("region", { name: "ツール実行の承認" });
  for (const label of ["関連リンクを追加", "関連リンクを編集", "進捗を更新"]) {
    const card = cards.filter({ hasText: label });
    await expect(card).toContainText("外部 TODO の同期先");
    await card.getByRole("button", { name: "許可", exact: true }).click();
  }
  await expect(
    page.getByText("同期が完了しました。", { exact: true }),
  ).toBeVisible();
  await idle(page);
  await page.goto(taskUrl);
  await expect(
    page.getByRole("link", { name: /^外部の TODO https:/ }),
  ).toHaveAttribute("href", "https://example.com/todo");
  await expect(
    page.getByText("外部の TODO と同期済み", { exact: true }),
  ).toBeVisible();
  await testInfo.attach("同期先のタスクに反映された説明と関連リンク", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("承認カードで許可・拒否でき、承認待ちがタブタイトルに出る", async ({
  page,
}) => {
  await open(page);
  await newChat(page);

  await send(page, "承認が必要な操作をして");
  const card = page.getByRole("region", { name: "ツール実行の承認" });
  await expect(card).toContainText("touch e2e.txt");
  await page.getByRole("button", { name: "回答を閉じる" }).click();
  await expect(card).toBeVisible();
  await expect(page).toHaveTitle(/承認待ち/);
  await card.getByRole("button", { name: "許可" }).click();
  await idle(page);
  await expect(page.getByText("許可されました")).toBeHidden();
  await page.getByRole("button", { name: "回答を開く" }).click();
  await expect(page.getByText("許可されました")).toBeVisible();
  await expect(page.getByText("Bash の実行を許可しました")).toBeVisible();
  await idle(page);
  await expect(page).toHaveTitle("monet");

  await send(page, "もう一度承認が必要な操作をして");
  const second = page.getByRole("region", { name: "ツール実行の承認" });
  await second.getByRole("button", { name: "拒否" }).click();
  await page
    .getByRole("textbox", { name: "拒否する理由" })
    .fill("今回はやめて");
  await second.getByRole("button", { name: "拒否する" }).click();
  await expect(page.getByText("拒否されました", { exact: true })).toBeVisible();
  await expect(page.getByText("今回はやめて")).toBeVisible();
});

test("Claude の選択肢つきの質問に、選んで答えるか、答えずに閉じられる（#422）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);

  await send(page, "選択肢で質問して");
  const card = page.getByRole("region", { name: "Claude からの質問" });
  await expect(card).toContainText("どの言語で書きますか？");
  await expect(card).toContainText("型を付けて書く");
  await expect(page).toHaveTitle(/承認待ち/);
  const submit = card.getByRole("button", { name: "回答する" });
  // すべての質問に答えるまで送れない
  await expect(submit).toBeDisabled();
  await card.getByRole("radio", { name: /TypeScript/ }).check();
  await expect(submit).toBeDisabled();
  await card.getByRole("checkbox", { name: /ログ/ }).check();
  await card.getByRole("checkbox", { name: /その他/ }).check();
  await card
    .getByRole("textbox", {
      name: "「どの機能を入れますか？」の答え（その他）",
    })
    .fill("通知");
  await submit.click();
  await expect(
    page.getByText(
      "答え: どの言語で書きますか？=TypeScript / どの機能を入れますか？=ログ, 通知",
    ),
  ).toBeVisible();
  await idle(page);
  await expect(card).toContainText("→ TypeScript");
  await expect(card).toContainText("→ ログ, 通知");
  // 読み込み直しても答えが残る
  await page.reload();
  await expect(
    page.getByRole("region", { name: "Claude からの質問" }),
  ).toContainText("→ ログ, 通知");

  // 答えずに閉じると、未回答として Claude に返す
  await send(page, "もう一度選択肢で質問して");
  const second = page
    .getByRole("region", { name: "Claude からの質問" })
    .filter({ has: page.getByRole("button", { name: "答えずに閉じる" }) });
  await second.getByRole("button", { name: "答えずに閉じる" }).click();
  await expect(
    page.getByText("答えはありませんでした（dismissed）"),
  ).toBeVisible();
  await idle(page);

  // 質問中にチャットで送ると、質問は未回答で返り、送ったメッセージがあとに続く
  await send(page, "三度目も選択肢で質問して");
  await expect(
    page.getByRole("button", { name: "答えずに閉じる" }),
  ).toBeVisible();
  await send(page, "質問には答えずに別の話");
  // 予約が送られると前の回答は閉じるので、見えているかではなく記録されたかを確かめる
  // （回答の終わりと予約の送信が速いと、表示を確かめる前に閉じることがある）
  await expect(
    page.getByText("答えはありませんでした（replied_in_chat）"),
  ).toBeAttached();
  // 予約は回答が終わってから送られる（サーバが送ったのを読み直して受け取る）
  await expect(page.getByText("了解: 質問には答えずに別の話")).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByRole("button", { name: "答えずに閉じる" }),
  ).toBeHidden();
});

test("monet の画面がアクティブな間は承認待ちを通知せず、アクティブでなければタブが 2 つあっても 1 回だけ通知する（#350）", async ({
  page,
  context,
}) => {
  // 通知の許可済みのブラウザと、フォーカスがあるかを差し替える
  await context.addInitScript(() => {
    const w = window as unknown as {
      __notices: string[];
      __focused: boolean;
      Notification: unknown;
    };
    w.__notices = [];
    w.__focused = true;
    w.Notification = class {
      static permission = "granted";
      static requestPermission = async () => "granted";
      constructor(title: string) {
        w.__notices.push(title);
      }
    };
    document.hasFocus = () => w.__focused;
  });
  await open(page);
  const other = await context.newPage();
  await open(other);
  const notices = async () =>
    (
      await Promise.all(
        [page, other].map((p) =>
          p.evaluate(
            () => (window as unknown as { __notices: string[] }).__notices,
          ),
        ),
      )
    ).flat();
  const setFocused = (focused: boolean) =>
    Promise.all(
      [page, other].map((p) =>
        p.evaluate((value) => {
          (window as unknown as { __focused: boolean }).__focused = value;
          window.dispatchEvent(new Event(value ? "focus" : "blur"));
        }, focused),
      ),
    );

  await newChat(page);
  // 画面がアクティブな間に承認待ちになっても、どちらのタブも通知しない
  await send(page, "承認が必要な操作をして");
  const card = page.getByRole("region", { name: "ツール実行の承認" });
  await expect(card).toBeVisible();
  await expect(other).toHaveTitle(/承認待ち/);
  await page.waitForTimeout(1500);
  expect(await notices()).toEqual([]);
  await card.getByRole("button", { name: "許可" }).click();
  await idle(page);
  await expect(other).toHaveTitle("monet");

  // ほかのアプリに切り替えて（どちらのタブにもフォーカスが無い）承認待ちになると、1 回だけ通知する
  await setFocused(false);
  await page.waitForTimeout(500);
  await send(page, "もう一度承認が必要な操作をして");
  await expect(other).toHaveTitle(/承認待ち/);
  await expect.poll(notices).toEqual(["monet: ツールの承認待ち"]);
  await page.waitForTimeout(1500);
  expect(await notices()).toHaveLength(1);
  // 画面に戻ってから許可する（回答完了の通知（#495）を、ほかのテストのタブに残さない）
  await setFocused(true);
  await page
    .getByRole("region", { name: "ツール実行の承認" })
    .getByRole("button", { name: "許可" })
    .click();
  await idle(page);
  await other.close();
});

test("monet を開いていてアクティブでなければ、回答完了をブラウザの通知で 1 回だけ出し、クリックでそのスレッドを開く（#495）", async ({
  page,
  context,
}) => {
  // 通知の許可済みのブラウザと、フォーカスがあるかを差し替える。出した通知はクリックできるように残す
  await context.addInitScript(() => {
    type Shown = {
      title: string;
      body: string;
      onclick: ((event: { preventDefault: () => void }) => void) | null;
      close: () => void;
    };
    const w = window as unknown as {
      __shown: Shown[];
      __focused: boolean;
      Notification: unknown;
    };
    w.__shown = [];
    w.__focused = true;
    w.Notification = class {
      static permission = "granted";
      static requestPermission = async () => "granted";
      onclick: Shown["onclick"] = null;
      constructor(title: string, options?: { body?: string }) {
        const shown: Shown = {
          title,
          body: options?.body ?? "",
          onclick: null,
          close: () => {},
        };
        w.__shown.push(shown);
        // onclick は作ったあとに設定されるので、設定したものを記録に写す
        Object.defineProperty(this, "onclick", {
          set: (handler: Shown["onclick"]) => {
            shown.onclick = handler;
          },
        });
      }
      close() {}
    };
    document.hasFocus = () => w.__focused;
  });
  await open(page);
  const other = await context.newPage();
  await open(other);
  const shown = async () =>
    (
      await Promise.all(
        [page, other].map((p) =>
          p.evaluate(() =>
            (
              window as unknown as {
                __shown: { title: string; body: string }[];
              }
            ).__shown.map(({ title, body }) => ({ title, body })),
          ),
        ),
      )
    ).flat();
  const setFocused = (focused: boolean) =>
    Promise.all(
      [page, other].map((p) =>
        p.evaluate((value) => {
          (window as unknown as { __focused: boolean }).__focused = value;
          window.dispatchEvent(new Event(value ? "focus" : "blur"));
        }, focused),
      ),
    );

  // 画面がアクティブな間に回答が終わっても、通知しない
  await newChat(page);
  await send(page, "通知しない回答");
  await idle(page);
  await page.waitForTimeout(2500);
  expect(await shown()).toEqual([]);

  // 回答の途中でほかのスレッドに移り、ほかのアプリに切り替える。回答が終わると 1 回だけ通知する
  await send(page, "ゆっくり数えて");
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  const answered = page.url();
  await newChat(page);
  expect(page.url()).not.toBe(answered);
  await setFocused(false);
  await expect
    .poll(shown, { timeout: 20_000 })
    .toEqual([
      { title: "Monet · 回答が完了しました", body: expect.any(String) },
    ]);
  await page.waitForTimeout(2500);
  expect(await shown()).toHaveLength(1);

  // 通知をクリックすると、通知を出したタブで、回答が終わったスレッドを開く
  const clicked = await Promise.all(
    [page, other].map((p) =>
      p.evaluate(() => {
        const [notice] = (
          window as unknown as {
            __shown: {
              onclick: ((event: { preventDefault: () => void }) => void) | null;
            }[];
          }
        ).__shown;
        if (notice?.onclick == null) return false;
        notice.onclick({ preventDefault: () => {} });
        return true;
      }),
    ),
  );
  const target = clicked[0] === true ? page : other;
  expect(clicked.filter(Boolean)).toHaveLength(1);
  await expect(target).toHaveURL(answered);
  await expect(
    target.getByRole("region", { name: "メインのチャット" }),
  ).toContainText("ゆっくり数えて");
  await other.close();
});

test("回答の中のタスク名を、そのタスクへのリンク（破線の下線）にする（#363）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "リンク先のタスク");
  const taskUrl = new URL(page.url()).pathname;
  await newChat(page);
  await send(page, "タスクへのリンクを書いて");
  await idle(page);
  const answer = page.locator("[data-assistant-message]").last();
  const link = answer.locator("a[data-task-link]");
  await expect(link).toHaveCount(1);
  await expect(link).toHaveText("リンク先のタスク");
  // 新しいタブでも開けるよう、href はタスクの画面のパス
  await expect(link).toHaveAttribute("href", taskUrl);
  // ほかの下線（点線）と見分けられる破線の下線
  expect(
    await link.evaluate((el) => getComputedStyle(el).textDecorationStyle),
  ).toBe("dashed");
  // 存在しないタスクはリンクにせず文字だけ、コードの中は書き換えない
  await expect(answer).toContainText("消したタスクは 消えたタスク です。");
  await expect(answer.locator("code")).toContainText("(task:");

  // 修飾キー付きのクリック（新しいタブで開く）は、アプリで移らずにブラウザに任せる。
  // 新しいタブが開くかはブラウザ（ヘッドレスの環境）次第なので、既定の動作を止めていないことを確かめる
  for (const modifier of ["ctrlKey", "metaKey", "shiftKey"] as const) {
    const prevented = await link.evaluate((element, key) => {
      let result = false;
      const record = (event: Event) => {
        result = event.defaultPrevented;
        // 実際には移らない（テストのページを保つ）
        event.preventDefault();
      };
      window.addEventListener("click", record, { once: true });
      element.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          button: 0,
          [key]: true,
        }),
      );
      return result;
    }, modifier);
    expect(prevented).toBe(false);
    await expect(page).toHaveURL(/\/c\/.+/);
  }

  // 押すと、アプリの中でそのタスクの画面に移る
  await link.click();
  await expect(page).toHaveURL(taskUrl);
  await expect(
    page.getByRole("heading", { name: "リンク先のタスク", level: 1 }),
  ).toBeVisible();
});

test("タグを作ってタスクに自動・手動で割り当て、左ペインで絞り込み・まとめ、カンバンで絞り込める（#361）", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const openTags = async () => {
    await sidebar.getByRole("button", { name: "設定", exact: true }).click();
    await page.getByRole("menuitem", { name: "タグ" }).click();
    return page.getByRole("dialog", { name: "タグ" });
  };

  // 設定の「タグ」で作る。同じタイトルは作れない
  let dialog = await openTags();
  await expect(
    dialog.getByRole("checkbox", {
      name: "タスクを作ったときに、合うタグを AI で自動で割り当てる",
    }),
  ).toBeChecked();
  for (const [title, description] of [
    ["障害調査", "障害の原因を調べるタスク"],
    ["性能改善", "速くするタスク"],
  ] as const) {
    await dialog
      .getByRole("textbox", { name: "新しいタグのタイトル" })
      .fill(title);
    await dialog
      .getByRole("textbox", { name: "新しいタグの説明" })
      .fill(description);
    await dialog.getByRole("button", { name: "追加" }).click();
    await expect(
      dialog.getByRole("textbox", { name: `タグ「${title}」のタイトル` }),
    ).toBeVisible();
  }
  await dialog
    .getByRole("textbox", { name: "新しいタグのタイトル" })
    .fill("障害調査");
  await dialog.getByRole("button", { name: "追加" }).click();
  await expect(dialog.getByRole("alert")).toHaveText(
    "同じタイトルのタグがすでにあります。",
  );
  await dialog.getByRole("button", { name: "閉じる" }).last().click();

  // タスクを作ると、合うタグが自動で付く（作成は待たない）。合うタグが無ければ付かない
  await createTask(page, "ログインの障害調査");
  const tags = page.getByRole("list", { name: "付いているタグ" });
  await expect(tags).toContainText("障害調査", { timeout: 15_000 });
  await expect(tags.getByLabel("自動")).toHaveCount(1);
  await createTask(page, "検索の性能改善");
  await expect(tags).toContainText("性能改善", { timeout: 15_000 });
  await createTask(page, "タグ検証の雑務");
  // タスクを切り替えても、説明の欄は 1 つだけ（兄弟の key が重なっていた不具合）
  await expect(
    page.getByRole("textbox", { name: "説明", exact: true }),
  ).toHaveCount(1);
  await page.waitForTimeout(1500);
  await expect(
    page.getByText("タグはありません。", { exact: true }),
  ).toBeVisible();

  // タスク詳細で手で付ける（自動の印は付かない）
  await page.getByRole("button", { name: "タグを編集" }).click();
  await page.getByRole("checkbox", { name: "障害調査" }).check();
  await expect(tags).toContainText("障害調査");
  await expect(tags.getByLabel("自動")).toHaveCount(0);

  // 左ペインの行にタグを出す
  await expect(taskRow(page, "ログインの障害調査").first()).toContainText(
    "障害調査",
  );

  // 左ペインをタグで絞り込む
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await openFilterForm(page);
  await addFilterRule(filter, "タグ", "障害調査");
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: タグ = 障害調査）",
  );
  await expect(taskRow(page, "ログインの障害調査")).toHaveCount(1);
  await expect(taskRow(page, "タグ検証の雑務")).toHaveCount(1);
  await expect(taskRow(page, "検索の性能改善")).toHaveCount(0);
  await filter.getByRole("button", { name: "条件なしに戻す" }).click();

  // タグごとにまとめる。複数のタグを持つタスクはそれぞれのタグの下に出す
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "タグごと" });
  await page.keyboard.press("Escape");
  const group = (title: string) =>
    page.locator(`li[data-tag-group="${title}"]`);
  await expect(group("障害調査")).toContainText("ログインの障害調査");
  await expect(group("障害調査")).toContainText("タグ検証の雑務");
  await expect(group("性能改善")).toContainText("検索の性能改善");
  await expect(group("性能改善")).not.toContainText("ログインの障害調査");
  // タグごとにまとめているときは、見出しでタグが分かるので、タスクの行（ピン留めを含む）にタグを出さない（#378）
  const treeTags = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("[data-task-tags]");
  await openTaskMenu(page, "ログインの障害調査", "ピン留め");
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .locator(":scope > ul > li[data-task-pinned]"),
  ).toContainText("ログインの障害調査");
  await expect(treeTags).toHaveCount(0);
  await expect.poll(() => currentGrouping(page)).toBe("tag");
  await page.reload();
  await expect(group("性能改善")).toContainText("検索の性能改善");
  await openFilterForm(page);
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "環境ごと" });
  await page.keyboard.press("Escape");
  await expect(group("性能改善")).toHaveCount(0);
  // 環境ごとにまとめると、行にタグを出す（ピン留めの行にも）
  await expect(treeTags.filter({ hasText: "障害調査" })).not.toHaveCount(0);
  await expect(taskRow(page, "検索の性能改善")).toContainText("性能改善");
  await openTaskMenu(page, "ログインの障害調査", "ピン留めを解除");

  // カンバンをタグで絞り込み、URL に残す
  await openTaskList(page);
  await expect(card(page, "検索の性能改善")).toContainText("性能改善");
  await page
    .getByRole("combobox", { name: "タグ" })
    .selectOption({ label: "障害調査" });
  await expect(page).toHaveURL(/\/tasks\?tag=/);
  await expect(card(page, "ログインの障害調査")).toBeVisible();
  await expect(card(page, "検索の性能改善")).toHaveCount(0);
  await page.reload();
  await expect(card(page, "ログインの障害調査")).toBeVisible();
  await expect(card(page, "検索の性能改善")).toHaveCount(0);
  await page
    .getByRole("combobox", { name: "タグ" })
    .selectOption({ label: "すべて" });

  // タグを消すと、すべてのタスクから外れる（後のテストに残さない）
  dialog = await openTags();
  for (const title of ["障害調査", "性能改善"]) {
    await dialog
      .getByRole("button", { name: `タグ「${title}」を削除` })
      .click();
    await dialog.getByRole("button", { name: "削除する" }).click();
    await expect(
      dialog.getByRole("textbox", { name: `タグ「${title}」のタイトル` }),
    ).toHaveCount(0);
  }
  await dialog.getByRole("button", { name: "閉じる" }).last().click();
  await expect(
    card(page, "検索の性能改善").locator("[data-task-tags]"),
  ).toHaveCount(0);
});

test("左ペインのタグの行から、そのタグを付けた新しいタスクを作れる（#395）", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const openTags = async () => {
    await sidebar.getByRole("button", { name: "設定", exact: true }).click();
    await page.getByRole("menuitem", { name: "タグ" }).click();
    return page.getByRole("dialog", { name: "タグ" });
  };
  let tagDialog = await openTags();
  for (const title of ["行から作るA", "行から作るB"]) {
    await tagDialog
      .getByRole("textbox", { name: "新しいタグのタイトル" })
      .fill(title);
    await tagDialog.getByRole("button", { name: "追加" }).click();
    await expect(
      tagDialog.getByRole("textbox", { name: `タグ「${title}」のタイトル` }),
    ).toBeVisible();
  }
  await tagDialog.getByRole("button", { name: "閉じる" }).last().click();
  // タグのグループが出るよう、それぞれのタグが自動で付くタスクを作っておく
  const tags = page.getByRole("list", { name: "付いているタグ" });
  await createTask(page, "行から作るAの種");
  await expect(tags).toContainText("行から作るA", { timeout: 15_000 });
  await createTask(page, "行から作るBの種");
  await expect(tags).toContainText("行から作るB", { timeout: 15_000 });

  // タグごとにまとめる
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await openFilterForm(page);
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "タグごと" });
  await page.keyboard.press("Escape");
  const group = (title: string) =>
    page.locator(`li[data-tag-group="${title}"]`);
  const addTo = (title: string) =>
    rowAction(
      treeRow(page, `タグ「${title}」を付けて新しいタスクを追加`),
      `タグ「${title}」を付けて新しいタスクを追加`,
    );
  // 「タグなし」の行には出さない
  await expect(
    page.getByRole("button", { name: /^タグ「タグなし」/ }),
  ).toHaveCount(0);

  // A の行から作ると、ダイアログで付くタグが分かり、作ったタスクに手動のタグとして付く
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await addTo("行から作るA");
  await expect(dialog.getByText("付けるタグ", { exact: true })).toBeVisible();
  await expect(dialog.locator('[data-tag="行から作るA"]')).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("Aの行の新規");
  await dialog
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);
  await expect(tags).toContainText("行から作るA");
  await expect(tags.getByLabel("自動")).toHaveCount(0);
  await expect(group("行から作るA")).toContainText("Aの行の新規");
  await expect(group("行から作るB")).not.toContainText("Aの行の新規");

  // キャンセルすると作らない
  await addTo("行から作るB");
  await dialog.getByRole("textbox", { name: "タスクの名前" }).fill("作らない");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(taskRow(page, "作らない")).toHaveCount(0);

  // 別のタグの行から作ると、そのタグが付く。あとで普通に作ると、タグは付かない
  await addTo("行から作るB");
  await expect(dialog.locator('[data-tag="行から作るB"]')).toBeVisible();
  await dialog
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("Bの行の新規");
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);
  await expect(tags).toContainText("行から作るB");
  await expect(group("行から作るB")).toContainText("Bの行の新規");
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await expect(dialog.locator("[data-tag]")).toHaveCount(0);
  await dialog.getByRole("button", { name: "キャンセル" }).click();

  // 後のテストに残さない
  await openFilterForm(page);
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "環境ごと" });
  await page.keyboard.press("Escape");
  tagDialog = await openTags();
  for (const title of ["行から作るA", "行から作るB"]) {
    await tagDialog
      .getByRole("button", { name: `タグ「${title}」を削除` })
      .click();
    await tagDialog.getByRole("button", { name: "削除する" }).click();
    await expect(
      tagDialog.getByRole("textbox", { name: `タグ「${title}」のタイトル` }),
    ).toHaveCount(0);
  }
  await tagDialog.getByRole("button", { name: "閉じる" }).last().click();
});

test("正常に終わった回答は作業の経過を畳み、最終回答を出す。中断やツールで終わった回答は畳まない（#300）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const chat = page.getByRole("region", { name: "メインのチャット" });
  const answer = chat.locator("[data-assistant-message]").last();
  const work = answer.locator("[data-work-process]");
  const toggle = work.getByRole("button", { name: /^作業の経過/ });

  // 途中のコメント → ツール → 途中のコメント → ツール → 2 ブロックの最終回答
  await send(page, "作業の経過を見せて");
  await idle(page);
  await expect(work).toHaveCount(1);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toContainText("コメント 2・Read 1・Grep 1");
  // 最終回答の全ブロックが出ていて、途中のコメントとツールは隠れている
  await expect(answer.getByRole("heading", { name: "結論" })).toBeVisible();
  await expect(
    answer.getByText("補足: 管理者のロールは admin です。"),
  ).toBeVisible();
  await expect(answer.getByText("資料を確認します。")).toBeHidden();
  await expect(answer.getByText("続けて設定も見ます。")).toBeHidden();
  // 開くと、途中のコメントとツールの実行を確かめられる
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(answer.getByText("資料を確認します。")).toBeVisible();
  await expect(answer.getByText("続けて設定も見ます。")).toBeVisible();
  await expect(work).toContainText("Read");
  await expect(work).toContainText("Grep");
  // 最終回答は作業の経過のあとに出す
  expect(
    await answer.evaluate((root) => {
      const process = root.querySelector("[data-work-process]");
      const heading = [...root.querySelectorAll("h2")].find(
        (h) => h.textContent === "結論",
      );
      return (
        process !== null &&
        heading !== undefined &&
        (process.compareDocumentPosition(heading) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0
      );
    }),
  ).toBe(true);

  // 開き直しても同じ基準で畳む
  await page.reload();
  await expect(work).toHaveCount(1);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(answer.getByRole("heading", { name: "結論" })).toBeVisible();
  await expect(answer.getByText("資料を確認します。")).toBeHidden();

  // ツールの実行が無い回答は、本文全体をそのまま出す
  await send(page, "ふつうの質問");
  await idle(page);
  await expect(answer.getByText("了解: ふつうの質問")).toBeVisible();
  await expect(work).toHaveCount(0);

  // ツールの実行のあとに本文が無いときは畳まず、そこまでの出力を出す
  await send(page, "作業の経過（ツールで終わる）");
  await idle(page);
  await expect(work).toHaveCount(0);
  await expect(answer.getByText("資料を確認します。")).toBeVisible();
  await expect(answer).toContainText("Read");

  // 生成中は途中のコメントとツールを出し、停止したら畳まない（開き直しても）
  await send(page, "作業の経過をゆっくり");
  await expect(answer.getByText("資料を確認します。")).toBeVisible();
  await expect(answer).toContainText("結論の 2 行目");
  await expect(work).toHaveCount(0);
  await chat.getByRole("button", { name: "停止" }).click();
  await idle(page);
  await expect(work).toHaveCount(0);
  await expect(answer.getByText("資料を確認します。")).toBeVisible();
  await page.reload();
  await expect(answer).toContainText("結論の 2 行目");
  await expect(work).toHaveCount(0);
  await expect(answer.getByText("資料を確認します。")).toBeVisible();
});

test("停止・再生成・編集", async ({ page }) => {
  await open(page);
  await newChat(page);

  // 停止（ヘッダーの利用枠のリセット時刻に数字が出るので、チャットの中だけを見る）
  const chat = page.getByRole("region", { name: "メインのチャット" });
  await send(page, "ゆっくり数えて");
  await expect(chat).toContainText("2");
  await page.getByRole("button", { name: "停止" }).click();
  await idle(page);
  // 入力欄の下の利用枠のリセット時刻（例: 10:40）にも数字が出るので、回答の中だけを見る
  await expect(
    chat.locator("[data-assistant-message]").last(),
  ).not.toContainText("40");

  // 再生成
  await send(page, "一回目");
  await expect(page.getByText("了解: 一回目")).toBeVisible();
  await idle(page);
  await page.getByRole("button", { name: "再生成" }).click();
  await idle(page);
  await expect(page.getByText("了解: 一回目")).toHaveCount(1);

  // 編集（それより後ろは消える）
  const message = page.locator("main .group").filter({ hasText: "一回目" });
  await message.hover();
  await message.getByRole("button", { name: "この発話を編集" }).click();
  await page.getByRole("textbox", { name: "発話を編集" }).fill("書き換えた");
  await page.getByRole("button", { name: "送信", exact: true }).first().click();
  await expect(page.getByText("了解: 書き換えた")).toBeVisible();
  await idle(page);
  await expect(page.getByText("了解: 一回目")).toHaveCount(0);
});

test("スレッドの切り替え・名前変更・削除", async ({ page }) => {
  await open(page);
  await newChat(page);
  await send(page, "一つ目の会話");
  const firstAnswer = page.getByText("了解: 一つ目の会話");
  await expect(firstAnswer).toBeVisible();
  await idle(page);
  await newChat(page);
  await expect(firstAnswer).toHaveCount(0);
  await send(page, "二つ目の会話");
  await expect(page.getByText("了解: 二つ目の会話")).toBeVisible();
  await idle(page);

  const list = page.getByRole("navigation", { name: "スレッド一覧" });
  await list.getByText("一つ目の会話").click();
  await expect(firstAnswer).toBeVisible();

  const item = list
    .locator("li:not(:has(li))")
    .filter({ hasText: "一つ目の会話" });
  await item.hover();
  await item.getByRole("button", { name: /の名前を変える/ }).click();
  await page
    .getByRole("textbox", { name: "スレッドの名前" })
    .fill("名前を変えた");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(list.getByText("名前を変えた")).toBeVisible();

  const renamed = list
    .locator("li:not(:has(li))")
    .filter({ hasText: "名前を変えた" });
  await renamed.hover();
  await renamed.getByRole("button", { name: /を削除$/ }).click();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(list.getByText("名前を変えた")).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

/** 入力欄に画像ファイルを貼り付ける（クリップボードの画像だけを貼った状態）。 */
const pasteImage = (page: Page, init: { width: number; height: number }) =>
  page
    .getByRole("textbox", { name: "メッセージ" })
    .evaluate(async (textarea, { width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext("2d");
      if (context === null) throw new Error("no 2d context");
      context.fillStyle = "#00d";
      context.fillRect(0, 0, width, height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/png"),
      );
      if (blob === null) throw new Error("toBlob failed");
      const data = new DataTransfer();
      data.items.add(new File([blob], "pasted.png", { type: "image/png" }));
      textarea.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, init);

test("画像を添付して送れる（選択・貼り付け・縮小・取り消し・拡大）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const attachments = page.getByRole("list", { name: "添付する画像" });
  const fileInput = page.getByTestId("image-input");
  const fixture = path.join(
    import.meta.dirname,
    "..",
    "fixtures",
    "images",
    "red-7.png",
  );

  // 対応していない形式はエラー
  await fileInput.setInputFiles({
    name: "note.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("hello"),
  });
  await expect(page.getByRole("alert")).toContainText("PNG・JPEG・GIF・WebP");

  // ファイル選択で添付し、取り消せる
  await fileInput.setInputFiles(fixture);
  await expect(attachments.getByRole("img")).toHaveCount(1);
  await page.getByRole("button", { name: "画像を削除（red-7.png）" }).click();
  await expect(attachments).toHaveCount(0);

  // 選択と貼り付けで 2 枚。大きい画像は長辺 1568px に縮小される
  await fileInput.setInputFiles(fixture);
  await pasteImage(page, { width: 3000, height: 2000 });
  await expect(attachments.getByRole("img")).toHaveCount(2);
  const pasted = attachments.getByRole("img", { name: "pasted.png" });
  await expect
    .poll(() => pasted.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBe(1568);

  // 送信前でも選んだ画像を拡大でき、閉じると入力中の本文と添付が残る（#666）
  const draft = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await draft.fill("これは？");
  const preview = attachments.getByRole("button", {
    name: "画像を拡大（pasted.png）",
  });
  const pastedSource = await pasted.getAttribute("src");
  await preview.click();
  const dialog = page.getByRole("dialog", { name: "pasted.png" });
  await expect(dialog.getByRole("img", { name: "pasted.png" })).toHaveAttribute(
    "src",
    pastedSource ?? "",
  );
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(preview).toBeFocused();
  await expect(draft).toHaveValue("これは？");
  await expect(attachments.getByRole("img")).toHaveCount(2);

  await send(page, "これは？");
  await expect(page.getByText("画像 2 枚: これは？")).toBeVisible();
  await idle(page);
  await expect(attachments).toHaveCount(0);

  // 送った発話に画像が表示され、クリックで拡大できる。リロードしても残る
  await page.reload();
  await page.getByRole("button", { name: "画像を拡大（red-7.png）" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("img", { name: "red-7.png" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("本文の Slack のリンクに、サーバ経由で読み込んだ Slack のマークを付け、読み込めなければラベルだけにする（#297）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const answer = page.locator("[data-assistant-message]").last();
  // 本文の外部リンクは、開く前に確かめるボタンとして出る
  const link = answer.getByRole("button", { name: "dev の議論" });
  const icon = link.locator('[data-link-service="slack"] img');

  await send(
    page,
    "[dev の議論](https://example.slack.com/archives/C1/p1700000000000100)",
  );
  await expect(link).toBeVisible();
  await idle(page);
  await expect(icon).toHaveAttribute("src", "/service-icons/slack.png");
  await expect
    .poll(() => icon.evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0);
  // アイコンは読み上げない（リンクのラベルを読み上げる）
  await expect(link).toHaveAccessibleName("dev の議論");

  // 読み込めなければ（オフラインなど）、アイコンを出さずにラベルだけにする
  await page.route("**/service-icons/slack.png", (route) =>
    route.fulfill({ status: 503, body: "" }),
  );
  await page.reload();
  await expect(link).toBeVisible();
  await expect(link.locator('[data-link-service="slack"]')).toHaveCount(0);
  await expect(link).toHaveAccessibleName("dev の議論");
  await page.unroute("**/service-icons/slack.png");
});

test("画像だけでも送れて、タイトルは「画像」になる", async ({ page }) => {
  await open(page);
  await newChat(page);
  await pasteImage(page, { width: 100, height: 100 });
  await expect(
    page.getByRole("list", { name: "添付する画像" }).getByRole("img"),
  ).toHaveCount(1);
  await page.getByRole("button", { name: "送信", exact: true }).click();
  await expect(page.getByText("画像 1 枚:")).toBeVisible();
  await idle(page);
  await expect(
    page.getByRole("navigation", { name: "スレッド一覧" }).getByText("画像", {
      exact: true,
    }),
  ).toBeVisible();
});

/** サイドバーのツリー（環境 → タスク → スレッド）。 */
const sidebarTree = (page: Page) =>
  page.getByRole("navigation", { name: "スレッド一覧" });

/** 行（環境・タスク・未所属）を、行の操作（ホバーで出る）の名前で見分ける。has に渡せるよう相対で書く。 */
const rowMatching = (page: Page, actionLabel: string) =>
  page
    .locator("div.group")
    .filter({ has: page.locator(`[aria-label="${actionLabel}"]`) });

/** ツリーの行。 */
const treeRow = (page: Page, actionLabel: string) =>
  sidebarTree(page).locator(rowMatching(page, actionLabel));

const taskRow = (page: Page, name: string) =>
  treeRow(page, `「${name}」の概要を開く`);

/** 環境の行（「新しいタスク」の操作はタスクが無くても出る）。 */
const environmentRow = (page: Page, name: string) =>
  treeRow(page, `環境「${name}」に新しいタスク`);

/** タスクの行と、その下のスレッド。 */
const taskItem = (page: Page, name: string) =>
  sidebarTree(page)
    .locator("li")
    .filter({ has: rowMatching(page, `「${name}」の概要を開く`) })
    .last();

/** 画面上部のヘッダーにある、会話の切り替え（#234）。 */
const branchMenu = (page: Page) => {
  const trigger = page.getByRole("button", { name: "会話を切り替える" });
  const popup = page.getByRole("dialog", { name: "会話" });
  const rows = popup.locator("button[data-branch-row]");
  const open = async () => {
    if (!(await popup.isVisible())) await trigger.click();
    await expect(popup).toBeVisible();
  };
  const close = async () => {
    if (await popup.isVisible()) await popup.press("Escape");
    await expect(popup).toHaveCount(0);
  };
  return {
    trigger,
    popup,
    open,
    close,
    /** 会話の名前（作った順）。分岐した会話は「名前（分岐元 から分岐）」。 */
    expectLabels: async (labels: string[]) => {
      await open();
      await expect
        .poll(() =>
          rows.evaluateAll((buttons) =>
            buttons.map((button) => button.getAttribute("aria-label")),
          ),
        )
        .toEqual(labels);
      await close();
    },
    expectCount: async (count: number) => {
      await open();
      await expect(rows).toHaveCount(count);
      await close();
    },
    /** 開いている会話。 */
    expectCurrent: async (label: string) => {
      await open();
      await expect(
        popup.locator('button[data-branch-row][aria-current="true"]'),
      ).toHaveAttribute("aria-label", label);
      await close();
    },
    select: async (label: string) => {
      await open();
      await popup.getByRole("button", { name: label, exact: true }).click();
      await expect(popup).toHaveCount(0);
    },
    /** メインはそのままで、サイドで開く。name は分岐元を含まない会話の名前。 */
    openSide: async (name: string) => {
      await open();
      await popup
        .getByRole("button", { name: `「${name}」をサイドで開く` })
        .click();
      await expect(popup).toHaveCount(0);
    },
  };
};

/** 環境の行と、その下のタスク。 */
const environmentItem = (page: Page, name: string) =>
  sidebarTree(page)
    .locator("li")
    .filter({ has: rowMatching(page, `環境「${name}」に新しいタスク`) })
    .first();

/** 「未所属のスレッド」の行と、その下のスレッド。 */
const unassignedItem = (page: Page) =>
  sidebarTree(page)
    .locator("li")
    .filter({ has: rowMatching(page, "未所属に新しいスレッド") })
    .first();

/** 行にホバーして、行の操作を押す。 */
const rowAction = async (row: ReturnType<typeof treeRow>, label: string) => {
  await hoverAndClick(
    row,
    row.getByRole("button", { name: label, exact: true }),
  );
};

/** 「未所属のスレッド」の行から新しいスレッドを作る。 */
const newUnassignedChat = async (page: Page) => {
  const before = page.url();
  await rowAction(
    treeRow(page, "未所属に新しいスレッド"),
    "未所属に新しいスレッド",
  );
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/c\/.+/);
};

/** タスクの概要を開く。 */
const openTask = async (page: Page, name: string) => {
  await rowAction(taskRow(page, name), `「${name}」の概要を開く`);
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  await editTask(page);
};

/** 環境の Wiki のページ一覧を開く。 */
const openWiki = async (page: Page, environment: string) => {
  await rowAction(
    environmentRow(page, environment),
    `環境「${environment}」の Wiki を開く`,
  );
  await expect(page).toHaveURL(/\/wiki$/);
};

/** 環境の行のメニュー（歯車）を開いて項目を選ぶ。 */
const openEnvironmentMenu = async (page: Page, name: string, item: string) => {
  await rowAction(environmentRow(page, name), `環境「${name}」のメニュー`);
  await page.getByRole("menuitem", { name: item }).click();
};

/** タスクの行のメニュー（歯車）を開いて項目を選ぶ。 */
const openTaskMenu = async (page: Page, name: string, item: string) => {
  await rowAction(taskRow(page, name), `「${name}」のメニュー`);
  await page.getByRole("menuitem", { name: item }).click();
};

/** タスクを、同じ名前の新しい環境（と Wiki）で作る。 */
/**
 * タスクの概要を編集モードにする（#375。概要は閲覧モードで開く）。すでに編集モードなら何もしない。
 * createTask・openTask は、続けて入力できるよう編集モードにする。閲覧モードは #375 のテストで確かめる。
 */
const editTask = async (page: Page) => {
  const main = page.getByRole("main");
  const finish = main.getByRole("button", { name: "編集を終了" });
  const edit = main.getByRole("button", { name: "編集", exact: true });
  await expect(edit.or(finish).first()).toBeVisible();
  if (await edit.isVisible()) await edit.click();
  await expect(finish).toBeVisible();
};

/** タスクの概要の「編集を終了」で閲覧モードに戻る（待っている変更は保存される）。 */
const finishEditing = async (page: Page) => {
  const main = page.getByRole("main");
  await main.getByRole("button", { name: "編集を終了" }).click();
  await expect(
    main.getByRole("button", { name: "編集", exact: true }),
  ).toBeVisible();
};

const createTask = async (page: Page, name: string) => {
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page.getByRole("textbox", { name: "タスクの名前" }).fill(name);
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await page.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);
  await expect(taskRow(page, name)).toBeVisible();
  await editTask(page);
};

/**
 * 左ペインのフィルタパネルを開き、条件の編集フォームを展開する（#535）。
 * パネルを開いた直後はフォームを閉じているので、条件・並び順などを触る前に使う。
 */
const openFilterForm = async (page: Page) => {
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  if (!(await filter.isVisible())) {
    await page.getByRole("button", { name: /^フィルタ/ }).click();
  }
  const toggle = filter.getByRole("button", { name: "条件を編集" });
  if ((await toggle.getAttribute("aria-expanded")) !== "true") {
    await toggle.click();
  }
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
};

/**
 * 左ペインのタスクのまとめ方を、フィルタパネルの「まとめ方」で変えて閉じる（#537）。
 * まとめ方は適用中の絞り込みの設定に含まれる。
 */
const setGrouping = async (
  page: Page,
  label: "環境ごと" | "タグごと" | "まとめない",
) => {
  await openFilterForm(page);
  await page
    .getByRole("dialog", { name: "絞り込み" })
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label });
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "絞り込み" })).toHaveCount(0);
};

/** 適用中のまとめ方（DB に保存した絞り込みの状態から読む。#537）。 */
const currentGrouping = async (page: Page) =>
  (await storedFilter(page))?.grouping ?? "environment";

const waitForSavedFilter = async (page: Page, name: string) => {
  await expect
    .poll(async () =>
      (await storedFilter(page))?.saved.map((item) => item.name),
    )
    .toContain(name);
};

/** 絞り込み（#256）に条件を足す。button は「条件を追加」か「グループに条件を追加」。 */
const addFilterRule = async (
  scope: Locator,
  field: string,
  value: string,
  operator: "=" | "≠" = "=",
) => {
  await scope.getByRole("button", { name: "条件を追加", exact: true }).click();
  await setFilterRule(
    scope.locator("[data-filter-rule]").last(),
    field,
    value,
    operator,
  );
};

const setFilterRule = async (
  rule: Locator,
  field: string,
  value: string,
  operator: "=" | "≠" = "=",
) => {
  await rule
    .getByRole("combobox", { name: "項目" })
    .selectOption({ label: field });
  await rule
    .getByRole("combobox", { name: "比較" })
    .selectOption({ label: operator });
  await rule
    .getByRole("combobox", { name: "値" })
    .selectOption({ label: value });
};

/** タスク一覧のカンバンの列（#195）。 */
const column = (page: Page, label: string) =>
  page.getByRole("region", { name: new RegExp(`^${label}`) });

/** タスク一覧のカンバンのカード（#195）。 */
const card = (page: Page, name: string) =>
  page
    .locator("[data-task-card]")
    .filter({ has: page.getByRole("button", { name, exact: true }) });

/**
 * カンバンのカードを別の列へドラッグする（#195）。
 * 列が長いと、dragTo は押したあとで移動先の列を画面に入れようとスクロールする。Chromium は
 * ドラッグを始めるときに押した位置の要素を取り直すので、スクロールでずれた先の別のカードを運んだり、
 * 何も運ばなかったりする。移動先はカードと同じ高さの点にして、スクロールせずに届くようにする（#693）。
 */
const dragCardTo = async (page: Page, name: string, status: string) => {
  const source = card(page, name);
  const target = column(page, status);
  await source.scrollIntoViewIfNeeded();
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (from === null || to === null) {
    throw new Error(`カード「${name}」か列「${status}」が表示されていません`);
  }
  // 列は同じ行に並び、高さもそろうので、カードと同じ高さの点は移動先の列の中にある
  await source.dragTo(target, {
    targetPosition: { x: to.width / 2, y: from.y + from.height / 2 - to.y },
  });
};

/** コマンドパレットからタスク一覧を開く（#946）。 */
const openTaskList = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("カンバン");
  await palette.getByRole("option", { name: "タスク一覧" }).click();
  await expect(page).toHaveURL(/\/tasks$/);
};

test("コマンドパレットからカンバンを開ける（#946）", async ({ page }) => {
  await page.goto("/#token=e2e-token");
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await expect(page.getByRole("menuitem", { name: "タスク一覧" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await openTaskList(page);
});

/** 設定の「一般」を開く。 */
const openGeneralSettings = async (page: Page) => {
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  return page.getByRole("dialog", { name: "一般" });
};

/** タスクの更新イベントの自動送信（#313）を切り替える。 */
const setTaskEvents = async (page: Page, enabled: boolean) => {
  const general = await openGeneralSettings(page);
  const toggle = general.getByRole("checkbox", {
    name: "タスクの更新イベントを送る",
  });
  // 読み込み中は未チェックに見えるため、設定値が反映されてから切り替える。
  await expect(toggle).toBeEnabled();
  await toggle.setChecked(enabled);
  // チェックは先に変わる。スキル欄が再び有効になるまで保存を待つ。
  await expect(
    general.getByRole("textbox", { name: "呼び出すスキル（任意）" }),
  ).toBeEnabled();
  await expect(toggle).toBeChecked({ checked: enabled });
  await general.getByRole("button", { name: "閉じる" }).click();
};

/**
 * 「タスク作成時に作業を開始」（#402）を切り替える。
 * 読み込み中のチェックボックスは無効で未チェックに見え、uncheck は何もせずに終わる。
 * そのままテストを終えると、同じワーカーのあとのテストでもオンのまま残り、
 * タスクを作るとスレッドが増える（#693）。設定値が反映されてから切り替え、保存の応答を待つ。
 */
const setStartWorkOnCreate = async (page: Page, enabled: boolean) => {
  const general = await openGeneralSettings(page);
  const toggle = general.getByRole("checkbox", {
    name: "タスク作成時に作業を開始",
  });
  await expect(toggle).toBeEnabled();
  if ((await toggle.isChecked()) !== enabled) {
    const saved = page.waitForResponse(
      "**/orpc/preferences/setStartGoalOnCreate",
    );
    await toggle.setChecked(enabled);
    expect((await saved).ok()).toBe(true);
  }
  await expect(toggle).toBeChecked({ checked: enabled });
  await general.getByRole("button", { name: "閉じる" }).click();
};

/** 開いているタスクの概要から、タスク管理スレッド（#391）を開く。 */
const openManagerThread = async (page: Page) => {
  await page
    .getByRole("main")
    .getByRole("button", { name: "タスク管理スレッドを開く" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
};

test("タスク管理スレッドはタスクごとにあり、更新イベントはそのタスクのスレッドに順に届く。通常のスレッドの一覧には出ない（#313・#391）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "イベント元A");
  await createTask(page, "イベント元B");
  // まだイベントが無ければ、タスク管理スレッドは無い
  await expect(
    page.getByRole("button", { name: "タスク管理スレッドを開く" }),
  ).toHaveCount(0);

  const general = await openGeneralSettings(page);
  const section = general.getByRole("region", { name: "タスク管理スレッド" });
  const toggle = section.getByRole("checkbox", {
    name: "タスクの更新イベントを送る",
  });
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(
    section.getByRole("textbox", { name: "呼び出すスキル（任意）" }),
  ).toBeEnabled();
  await expect(toggle).toBeChecked();
  // 状態の変更を AI に依頼する設定は無くなった（#391）
  await expect(
    section.getByRole("checkbox", { name: "進捗の状態の変更を AI に依頼する" }),
  ).toHaveCount(0);
  await general.getByRole("button", { name: "閉じる" }).click();

  // A: カンバンで状態を変える → タスク画面で進捗メモを変える（自動保存）。B: 状態を変える
  await openTaskList(page);
  await dragCardTo(page, "イベント元A", "進行中");
  await expect(column(page, "進行中")).toContainText("イベント元A");
  await openTask(page, "イベント元A");
  await page.getByRole("textbox", { name: "進捗メモ" }).fill("同期が終わる");
  await expectProgressSaved(page);
  await openTask(page, "イベント元B");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "保留" });
  await expectProgressSaved(page);

  // タスク管理スレッドは、左ペインのスレッド一覧（未所属を含む）にも、タスクの最近のスレッドにも出ない
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  await expect(nav.getByText(/タスク管理スレッド/)).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "最近のスレッド" }),
  ).not.toContainText("タスク管理スレッド");

  // A のスレッドには、A の 2 つのイベントが順に届き、それぞれ回答がある
  await openTask(page, "イベント元A");
  await openManagerThread(page);
  const questions = page.locator("[data-user-message]");
  await expect(questions).toHaveCount(2, { timeout: 15_000 });
  await idle(page);
  await expect(questions.nth(0)).toContainText("[monet:task-event]");
  await expect(questions.nth(0)).toContainText("イベント元A");
  await expect(questions.nth(0)).toContainText('"source": "kanban"');
  await expect(questions.nth(0)).toContainText('"before": "not_started"');
  await expect(questions.nth(0)).toContainText('"after": "in_progress"');
  await expect(questions.nth(1)).toContainText('"source": "task_screen"');
  await expect(questions.nth(1)).toContainText('"after": "同期が終わる"');
  await expect(page.locator("[data-assistant-message]")).toHaveCount(2);
  await expect(
    page.getByText("イベントを受け取りました: イベント元A").first(),
  ).toBeVisible();
  // 開いていても、スレッド一覧には出さない
  await expect(nav.getByText(/タスク管理スレッド/)).toHaveCount(0);

  // B のスレッドには、B のイベントだけが届く
  await openTask(page, "イベント元B");
  await openManagerThread(page);
  await expect(questions).toHaveCount(1, { timeout: 15_000 });
  await idle(page);
  await expect(questions.nth(0)).toContainText("イベント元B");
  await expect(questions.nth(0)).toContainText('"after": "on_hold"');

  // スキルを指定すると、/<スキル名> で呼び出す
  let settings = await openGeneralSettings(page);
  const skill = settings.getByRole("textbox", {
    name: "呼び出すスキル（任意）",
  });
  await skill.fill("task-sync");
  await skill.press("Enter");
  await expect(skill).toBeEnabled();
  await expect(skill).toHaveValue("task-sync");
  await settings.getByRole("button", { name: "閉じる" }).click();
  await openTask(page, "イベント元A");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "完了" });
  await expectProgressSaved(page);
  await openManagerThread(page);
  await expect(questions).toHaveCount(3, { timeout: 15_000 });
  await expect(questions.nth(2)).toContainText("/task-sync");
  await idle(page);

  // 無効にすると送らない（スキルは空に戻しておく）
  settings = await openGeneralSettings(page);
  await skill.fill("");
  await skill.press("Enter");
  await expect(skill).toBeEnabled();
  await expect(skill).toHaveValue("");
  await settings.getByRole("button", { name: "閉じる" }).click();
  await setTaskEvents(page, false);
  await openTask(page, "イベント元A");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "保留" });
  await expectProgressSaved(page);
  await openManagerThread(page);
  await idle(page);
  await expect(questions).toHaveCount(3);
});

test("状態の変更は monet がすぐ保存して画面に出し、AI の応答を待たない。後処理が失敗しても保存した状態は残る（#391）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", { name: "進捗の状態を変更…" });
  // 開いているタスクが無ければ使えない
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("進捗");
  await expect(command).toHaveAttribute("aria-disabled", "true");
  await search.press("Escape");

  await setTaskEvents(page, true);
  await createTask(page, "すぐ保存");
  const status = page.getByRole("combobox", { name: "状態", exact: true });

  // コマンドパレットから、変更先と理由を入力して変える（⌘/Ctrl+Enter）。
  // AI は 3 秒かけて答えるが、保存した状態はすぐ出る
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("ステータス");
  await command.click();
  const dialog = page.getByRole("dialog", { name: "進捗の状態を変更" });
  const target = dialog.getByRole("combobox", { name: "変更先の状態" });
  await expect(target).toHaveValue("");
  await expect(
    target.locator("option", { hasText: "未着手（今の状態）" }),
  ).toHaveAttribute("disabled", "");
  await target.selectOption({ label: "完了" });
  const reason = dialog.getByRole("textbox", { name: "変更の理由（任意）" });
  await reason.fill("レビューが通った");
  await reason.press("Shift+Enter");
  await reason.pressSequentially("ゆっくり確かめる");
  await reason.press("ControlOrMeta+Enter");
  await expect(dialog).toHaveCount(0);
  await expect(status).toHaveValue("done", { timeout: 2_000 });
  await expect(status).toBeEnabled();

  // カンバン: 応答を待っている間に動かしても、すぐ移動先の列に出る
  await openTaskList(page);
  await expect(column(page, "完了")).toContainText("すぐ保存");
  // （前のテストのタグの絞り込みの表示が消えて列がずれると、ドロップが外れることがあるのでやり直す。
  // どの回も、AI の応答（3 秒）を待たずに 1 秒以内に移る）
  await expect(async () => {
    await dragCardTo(page, "すぐ保存", "要確認");
    await expect(column(page, "要確認")).toContainText("すぐ保存", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 10_000 });

  // そのあとで、変更済みのイベント（理由を含む）が順に届く
  await openTask(page, "すぐ保存");
  await openManagerThread(page);
  const questions = page.locator("[data-user-message]");
  await expect(questions).toHaveCount(2, { timeout: 15_000 });
  await idle(page);
  await expect(questions.nth(0)).toContainText('"source": "command_palette"');
  await expect(questions.nth(0)).toContainText('"after": "done"');
  await expect(questions.nth(0)).toContainText(
    '"reason": "レビューが通った\\nゆっくり確かめる"',
  );
  await expect(questions.nth(1)).toContainText('"source": "kanban"');
  await expect(questions.nth(1)).toContainText('"after": "needs_review"');
  await expect(questions.nth(1)).not.toContainText('"reason"');

  // 後処理が失敗しても、保存した状態は残る
  await openTask(page, "すぐ保存");
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("進捗");
  await command.click();
  await dialog
    .getByRole("combobox", { name: "変更先の状態" })
    .selectOption({ label: "保留" });
  await dialog
    .getByRole("textbox", { name: "変更の理由（任意）" })
    .fill("後処理失敗を確かめる");
  await dialog.getByRole("button", { name: /変更する/ }).click();
  await expect(status).toHaveValue("on_hold", { timeout: 2_000 });
  // タスク管理スレッドは一覧に出さないので、エラーは概要の「タスク管理スレッドを開く」に出す
  const managerButton = page
    .getByRole("main")
    .getByRole("button", { name: "タスク管理スレッドを開く" });
  await expect(managerButton).toContainText("エラー", { timeout: 15_000 });
  await expect(status).toHaveValue("on_hold");
  await page.reload();
  await editTask(page);
  await expect(status).toHaveValue("on_hold");

  // 後のテストに影響しないよう止める（E2E のサーバは DB を共有する）
  await setTaskEvents(page, false);
});

test("経路の切り替えメニューの「グラフで表示」から、隠した経路の奥のカラムへ切り替えられる（#351）", async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await createTask(page, "グラフ");
  for (const [title, body] of [
    ["ロール", "認可 で使う、権限のまとまり。"],
    ["認可", "ロール で決める。"],
  ] as const) {
    await openWiki(page, "グラフ");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, level: 2 }),
    ).toBeVisible();
  }
  await openTask(page, "グラフ");
  await newChat(page);
  await send(page, "認可 の方式を比べて");
  await idle(page);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const stack = page.locator("[data-column-stack]");
  const columns = stack.locator(":scope > [data-column]");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const notes = page.getByRole("complementary", { name: "ノート" });
  const inView = (column: Locator) =>
    column.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const area = element.parentElement?.getBoundingClientRect();
      return (
        area !== undefined &&
        box.left >= area.left - 1 &&
        box.right <= area.right + 1
      );
    });

  // 経路 1: メイン → サイドチャット → ノート「認可」→ ノート「ロール」
  await selectLastAnswerParagraph(page);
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

  // 経路 2: メインから別のサイドチャットを開く（経路 1 は隠れる）
  await selectAnswerParagraph(main.locator("[data-assistant-message]").last());
  await askSelectionIn(main);
  await expect(columns).toHaveCount(2);
  await expect(notes).toHaveCount(0);

  // 「グラフで表示」で、元の会話を根に 2 つの経路と分岐を左ペインで確かめる（#351・#644・#863）
  await page.getByRole("button", { name: "別の経路に切り替える" }).click();
  await page.getByRole("menuitem", { name: "グラフで表示" }).click();
  const graphPane = page.getByRole("region", { name: "分岐・経路グラフ" });
  const graph = graphPane.getByRole("list", { name: "経路のグラフ" });
  const nodes = graph.locator(
    '[data-graph-kind="side-chat"], [data-graph-kind="wiki"]',
  );
  await expect(nodes).toHaveCount(4);
  const conversation = nodes.filter({ hasText: "会話「" });
  const draft = nodes.filter({ hasText: "についての質問" });
  const roleNote = nodes.filter({ hasText: "ノート「ロール」" });
  await expect(conversation).toContainText("会話");
  await expect(nodes.filter({ hasText: "ノート「認可」" })).toContainText(
    "ノート「認可」",
  );
  await expect(roleNote).toContainText("ノート「ロール」");
  // 表示している経路（経路 2 のサイドチャット）を強調し、ほかは隠した経路
  await expect(draft).toContainText("（表示している経路）");
  await expect(draft).toHaveAttribute("aria-current", "location");
  await expect(roleNote).not.toContainText("（表示している経路）");
  // ノード名はポインターでも確かめられる
  await expect(roleNote).toHaveAttribute("title", "ノート「ロール」");

  // 隠した経路の奥のノード（ロール）をキーボードで選ぶと、左ペインはグラフのまま途中の親も含めて切り替わり、そのカラムに移る
  await roleNote.focus();
  await page.keyboard.press("Enter");
  await expect(graphPane).toBeVisible();
  await expect(roleNote).toHaveAttribute("aria-current", "location");
  await expect(columns).toHaveCount(4);
  await expect(notes).toHaveCount(2);
  await expect(
    notes.last().getByRole("heading", { name: "ロール", level: 2 }),
  ).toBeVisible();
  await expect.poll(() => inView(columns.last())).toBe(true);

  // 途中のノード（サイドチャット）を選ぶと、左ペインは開いたままその先に表示していたノートも続けて戻る
  await draft.click();
  await expect(graphPane).toBeVisible();
  await expect(columns).toHaveCount(2);
  await conversation.click();
  await expect(graphPane).toBeVisible();
  await expect(columns).toHaveCount(4);
  await expect(notes).toHaveCount(2);
});

test("Wiki 画面とサイドパネルのノートで、アウトラインを開閉して見出しへ移れる（#353）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await open(page);
  await createTask(page, "アウトライン");
  const filler = Array.from({ length: 12 }, (_, i) => `段落 ${i + 1}。`).join(
    "\n\n",
  );
  const notes = [
    ["見出しなし", "認可設計 を参照する。"],
    [
      "認可設計",
      [
        "# 概要",
        filler,
        "## 背景",
        filler,
        "### 詳細",
        filler,
        "## 背景",
        "二つ目の背景の本文。",
        filler,
      ].join("\n\n"),
    ],
  ] as const;
  for (const [title, body] of notes) {
    await openWiki(page, "アウトライン");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, level: 2 }),
    ).toBeVisible();
  }
  // 兄弟コンポーネントの重複キーでアウトラインが複製されないことも確認する。
  await expect(
    page.getByRole("navigation", { name: "アウトライン" }),
  ).toHaveCount(1);
  // Wiki 画面: 開いた直後は閉じていて、見出しが 4 つある
  const outline = page
    .getByRole("navigation", { name: "アウトライン" })
    .first();
  const toggle = outline.getByRole("button", { name: /^アウトライン/ });
  await expect(toggle).toHaveText("アウトライン（4）");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  const items = outline.getByRole("listitem");
  await expect(items.first()).toBeHidden();
  await toggle.click();
  await expect(items).toHaveText(["概要", "背景", "詳細", "背景"]);
  // レベルに応じて字下げする
  const indent = (i: number) =>
    items
      .nth(i)
      .evaluate((el) => Number.parseFloat(getComputedStyle(el).paddingLeft));
  expect(await indent(0)).toBe(0);
  expect(await indent(1)).toBeGreaterThan(0);
  expect(await indent(2)).toBeGreaterThan(await indent(1));
  // 同じ名前の 2 つ目の「背景」を選ぶと、その位置までスクロールする
  const body = page.locator("[data-wiki-page-body]").first();
  const second = body.getByRole("heading", { name: "背景" }).nth(1);
  await expect(second).not.toBeInViewport();
  await items.nth(3).getByRole("button", { name: "背景", exact: true }).click();
  await expect(second).toBeInViewport();
  await expect(body.getByText("二つ目の背景の本文。")).toBeInViewport();

  // 見出しの無いノートには出さない
  await page.getByRole("button", { name: "ノート一覧を開く" }).click();
  await page
    .getByRole("list", { name: "ノート" })
    .getByText("見出しなし")
    .click();
  await expect(
    page.getByRole("heading", { name: "見出しなし", level: 2 }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "アウトライン" }),
  ).toHaveCount(0);

  // サイドパネル: チャットの回答の用語から開いたノートにも出て、パネルの中で見出しへ移れる
  await openTask(page, "アウトライン");
  await newChat(page);
  await send(page, "認可設計 について教えて");
  await idle(page);
  await page
    .locator("[data-assistant-message] button[data-wiki-term]", {
      hasText: "認可設計",
    })
    .last()
    .click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane.getByRole("heading", { name: "認可設計" })).toBeVisible();
  const paneOutline = pane.getByRole("navigation", { name: "アウトライン" });
  const paneToggle = paneOutline.getByRole("button", { name: /^アウトライン/ });
  await expect(paneToggle).toHaveAttribute("aria-expanded", "false");
  await paneToggle.click();
  const detail = pane
    .locator("[data-wiki-page-body]")
    .getByRole("heading", { name: "詳細" });
  await expect(detail).not.toBeInViewport();
  await paneOutline.getByRole("button", { name: "詳細", exact: true }).click();
  await expect(detail).toBeInViewport();
});

test("何も送っていないスレッドは開いている間だけ出て、＋で使い回す", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "下書き置き場");
  const item = taskItem(page, "下書き置き場");
  await newChat(page);
  const blank = page.url();
  await expect(item.getByText("新しいスレッド", { exact: true })).toBeVisible();

  // 別の画面に移ると、空のスレッドは一覧から消える
  await page
    .getByRole("button", { name: "「下書き置き場」の概要を開く" })
    .click();
  await expect(page).toHaveURL(/\/t\/.+/);
  await expect(item.getByText("新しいスレッド", { exact: true })).toHaveCount(
    0,
  );
  // 表示するスレッドが無いタスクは、矢印を出さず空の一覧も開かない（#312）
  await expect(
    item.getByRole("button", { name: "「下書き置き場」のスレッド一覧" }),
  ).toHaveCount(0);
  await expect(item.getByText("まだスレッドがありません。")).toHaveCount(0);

  // ＋を押すと、同じ空のスレッドを開く
  await newChat(page);
  expect(page.url()).toBe(blank);

  // 送ればタイトルが付き、離れても一覧に残る
  await send(page, "残るスレッド");
  await idle(page);
  await page
    .getByRole("button", { name: "「下書き置き場」の概要を開く" })
    .click();
  await expect(item.getByText("残るスレッド")).toBeVisible();
  await newChat(page);
  expect(page.url()).not.toBe(blank);
});

test("タスクの概要の「新しいスレッド」は、その場に入力欄を出し、送るとスレッドを開いて回答を表示する（#371）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "概要から始める");
  const overview = page.url();
  const main = page.getByRole("main");
  const start = main.getByRole("button", {
    name: "新しいスレッド",
    exact: true,
  });
  const composer = main.getByRole("region", {
    name: "新しいスレッドの最初の質問",
  });
  const first = composer.getByRole("textbox", { name: "最初の質問" });
  const noThreads = main.getByText("まだスレッドがありません。");
  const item = taskItem(page, "概要から始める");

  // クリックで開くと、ページを移らずに入力欄が出て、そのまま書ける
  await start.click();
  await expect(first).toBeFocused();
  expect(page.url()).toBe(overview);
  await expect(composer.getByRole("combobox", { name: "AI" })).toHaveValue(
    "claude-code",
  );
  await expect(modelButton(composer)).toBeVisible();
  // 何も書いていなければ、Esc ですぐ閉じる。会話は作られない
  await first.press("Escape");
  await expect(composer).toHaveCount(0);
  await expect(start)
    .toBeFocused({ timeout: 1_000 })
    .catch(() => {});
  await expect(noThreads).toBeVisible();

  // 閉じる操作は下書きを残す。明示的に破棄したときだけ消す。
  await start.focus();
  await page.keyboard.press("Enter");
  await expect(first).toBeFocused();
  await page.keyboard.type("書きかけの質問");
  await first.press("Escape");
  await expect(composer).toHaveCount(0);
  await start.click();
  await expect(first).toHaveValue("書きかけの質問");
  await composer.getByRole("button", { name: "下書きを破棄" }).click();
  const confirm = composer.getByRole("alertdialog", {
    name: "書きかけの質問を破棄しますか",
  });
  await confirm.getByRole("button", { name: "書き続ける" }).click();
  await expect(first).toHaveValue("書きかけの質問");
  await composer.getByRole("button", { name: "下書きを破棄" }).click();
  await confirm.getByRole("button", { name: "破棄する" }).click();
  await expect(first).toHaveValue("");
  await composer.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(composer).toHaveCount(0);
  await expect(noThreads).toBeVisible();

  // 送信に失敗したら、ページを移らずにエラーを出し、書いた内容と添付を残す
  await start.click();
  await composer
    .getByTestId("image-input")
    .setInputFiles(
      path.join(import.meta.dirname, "..", "fixtures", "images", "red-7.png"),
    );
  await expect(
    composer.getByRole("list", { name: "添付する画像" }).getByRole("img"),
  ).toHaveCount(1);
  await first.fill("この図は？");
  await page.route("**/chats/start**", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await first.press("Enter");
  await expect(composer.getByRole("alert")).toContainText(
    "送信できませんでした",
  );
  expect(page.url()).toBe(overview);
  await expect(first).toHaveValue("この図は？");
  await expect(
    composer.getByRole("list", { name: "添付する画像" }).getByRole("img"),
  ).toHaveCount(1);
  await page.unroute("**/chats/start**");

  // 送るとスレッドの画面へ移り、回答が表示される
  await first.press("Enter");
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(page.getByText("画像 1 枚: この図は？")).toBeVisible();
  await idle(page);
  await expect(item.getByRole("button", { name: "この図は？" })).toBeVisible();

  // 生成中に移っても、続きを受け取って表示する。移った先の入力欄は開いている
  await openTask(page, "概要から始める");
  await start.click();
  await pickModel(composer, "Haiku");
  await first.fill("ゆっくり 概要からの質問");
  await first.press("Enter");
  await expect(page).toHaveURL(/\/c\/.+/);
  const chat = page.getByRole("region", { name: "メインのチャット" });
  await expect(chat.getByText("ゆっくり 概要からの質問")).toBeVisible();
  await expect(chat).toContainText("40", { timeout: 15_000 });
  await idle(page);
  await expect(
    page.getByRole("textbox", { name: "メッセージ", exact: true }),
  ).toBeVisible();
  await expect(modelButton(chat)).toHaveAttribute("data-model", "haiku");
  // 選んだモデルは新規スレッドの初期値として残るので、ほかのテストのために既定に戻す（#164）
  await pickModel(chat, "Default");
  await expect(
    item.getByRole("button", { name: "ゆっくり 概要からの質問" }),
  ).toBeVisible();
});

test("ピン留めしたタスクはフィルタとアーカイブの条件を保って左ペインの上部に移る（#318）", async ({
  page,
}) => {
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const pins = tree.locator(":scope > ul > li[data-task-pinned]");
  const first = "先にピン留めするタスク";
  const second = "後からピン留めするタスク";
  await createTask(page, first);
  const firstUrl = page.url();
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "進行中" });
  await expectProgressSaved(page);
  await createTask(page, second);
  await openTaskMenu(page, first, "ピン留め");
  await expect(pins).toContainText([first]);
  await openTaskMenu(page, second, "ピン留め");
  await expect(pins).toContainText([second, first]);
  await expect(taskItem(page, second)).toHaveCount(1);
  await expect(
    taskItem(page, second)
      .getByRole("button", { name: /後からピン留めするタスク/, exact: false })
      .getByRole("img", { name: "ピン留め中" }),
  ).toBeVisible();
  await expect(
    taskItem(page, second).locator("svg.lucide-layout-dashboard"),
  ).toHaveCount(0);

  await setGrouping(page, "タグごと");
  await openTaskMenu(page, second, "ピン留めを解除");
  await expect(
    taskItem(page, second).locator("svg.lucide-layout-dashboard"),
  ).toBeVisible();
  await expect(
    taskItem(page, second).getByRole("img", { name: "ピン留め中" }),
  ).toHaveCount(0);
  await openTaskMenu(page, second, "ピン留め");
  await expect(pins).toContainText([second, first]);

  await setGrouping(page, "まとめない");
  await expect(pins).toContainText([second, first]);
  await expect(
    taskItem(page, second).getByRole("img", { name: "ピン留め中" }),
  ).toBeVisible();
  await page.reload();
  await expect(pins).toContainText([second, first]);

  await openTaskList(page);
  await openFilterForm(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await addFilterRule(filter, "タスクの進捗", "進行中");
  await page.keyboard.press("Escape");
  await expect(pins).toContainText([first]);
  await expect(taskItem(page, second)).toHaveCount(0);
  await openTaskMenu(page, first, "ピン留めを解除");
  await expect(pins).toHaveCount(0);
  await expect(taskItem(page, first)).toHaveCount(1);

  await openTaskMenu(page, first, "ピン留め");
  await expect(pins).toContainText([first]);
  await openTaskMenu(page, first, "アーカイブ");
  await expect(taskItem(page, first)).toHaveCount(0);

  await openFilterForm(page);
  await filter.getByRole("button", { name: "条件を削除" }).click();
  await page.keyboard.press("Escape");
  await openTaskMenu(page, second, "ピン留めを解除");
  await expect(pins).toHaveCount(0);

  await page.goto(firstUrl);
  await page
    .getByRole("region", { name: "アーカイブ済み" })
    .getByRole("button", { name: "復元", exact: true })
    .click();
  await expect(pins).toContainText([first]);
  await openTaskMenu(page, first, "ピン留めを解除");
  await expect(pins).toHaveCount(0);
  for (const name of [first, second]) {
    await openTaskMenu(page, name, "タスクを削除");
    await page.getByRole("button", { name: "削除", exact: true }).click();
    await expect(taskItem(page, name)).toHaveCount(0);
  }
});

for (const grouped of [true, false]) {
  test(`左ペインのタスク名でタスクの概要を開き、左の矢印でスレッド一覧を開閉する（#312、${grouped ? "環境ごと" : "フラット"}）`, async ({
    page,
  }) => {
    await open(page);
    const name = grouped ? "名前で開く" : "名前で開く（フラット）";
    await createTask(page, name);
    if (!grouped) await setGrouping(page, "まとめない");
    const item = taskItem(page, name);
    const nameButton = item.locator(
      ":scope > div.group > button:not([aria-expanded])",
    );
    const chevron = item.getByRole("button", {
      name: `「${name}」のスレッド一覧`,
    });
    const threads = item
      .locator("li")
      .filter({ hasText: "名前で開くスレッド" });
    await expect(nameButton).toHaveText(name);

    // スレッドが 0 件のタスクには矢印を出さない。名前から概要を開ける
    await expect(chevron).toHaveCount(0);
    await openTaskList(page);
    await expect(page).toHaveURL(/\/tasks$/);
    await nameButton.click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
    await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
    const overview = page.url();

    // 最初のスレッドを追加すると矢印が出る
    await newChat(page);
    await send(page, "名前で開くスレッド");
    await idle(page);
    await expect(chevron).toHaveCount(1);
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(threads).toHaveCount(1);

    // 矢印で開閉しても、表示中の画面（タスク一覧）はそのまま
    await openTaskList(page);
    await expect(page).toHaveURL(/\/tasks$/);
    await chevron.click();
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    await expect(threads).toHaveCount(0);
    await expect(page).toHaveURL(/\/tasks$/);

    // 名前（キーボード）で概要を開いても、閉じた一覧は閉じたまま
    await nameButton.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(overview);
    await expect(chevron).toHaveAttribute("aria-expanded", "false");
    await expect(threads).toHaveCount(0);

    // 矢印もキーボードで開閉でき、開いた一覧は概要を開き直しても開いたまま
    await chevron.focus();
    await page.keyboard.press("Enter");
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(threads).toHaveCount(1);
    await expect(page).toHaveURL(overview);
    await openTaskList(page);
    await nameButton.click();
    await expect(page).toHaveURL(overview);
    await expect(threads).toHaveCount(1);

    // 行の右のアイコンからも同じ概要を開ける
    await openTaskList(page);
    await openTask(page, name);
    await expect(page).toHaveURL(overview);
  });
}

test("スレッド一覧を畳んだタスクは、生成中のスレッドがあればタスクの行に生成中を出す（#323）", async ({
  page,
}) => {
  await open(page);
  const name = "畳んだタスク";
  await createTask(page, name);
  const item = taskItem(page, name);
  const row = item.locator(":scope > div.group");
  const chevron = item.getByRole("button", {
    name: `「${name}」のスレッド一覧`,
  });
  const thread = item.locator("li").filter({ hasText: "ゆっくり数えて" });
  const chat = page.getByRole("region", { name: "メインのチャット" });

  await newChat(page);
  await send(page, "ゆっくり数えて");
  await expect(chat).toContainText("2");

  for (const grouped of [true, false]) {
    await setGrouping(page, grouped ? "環境ごと" : "まとめない");
    // 開いている間は、スレッドの行にだけ出す
    await expect(chevron).toHaveAttribute("aria-expanded", "true");
    await expect(thread.getByLabel("生成中", { exact: true })).toBeVisible();
    await expect(row.getByLabel("生成中", { exact: true })).toHaveCount(0);
    // 畳むと、タスクの行に 1 つだけ出す
    await chevron.click();
    await expect(thread).toHaveCount(0);
    await expect(row.getByLabel("生成中", { exact: true })).toHaveCount(1);
    // 開き直すと、タスクの行からは消え、スレッドの行で分かる
    await chevron.click();
    await expect(row.getByLabel("生成中", { exact: true })).toHaveCount(0);
    await expect(thread.getByLabel("生成中", { exact: true })).toBeVisible();
  }

  // 畳んだまま生成が終わる（停止する）と、タスクの行から消える
  await chevron.click();
  await expect(row.getByLabel("生成中", { exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "停止" }).click();
  await idle(page);
  await expect(row.getByLabel("生成中", { exact: true })).toHaveCount(0);
  await chevron.click();
});

test("「既存のスレッドを追加」で、スレッド名にマウスを乗せる・フォーカスする・タップすると会話のプレビューを出す（#383）", async ({
  page,
}) => {
  await open(page);
  // 最初の質問が URL だけのスレッド（スレッド名が URL になる）
  const url = "https://example.com/issues/383";
  await newUnassignedChat(page);
  await send(page, url);
  await idle(page);
  await send(page, "ログインの不具合の再現手順を整理して");
  await expect(
    page.getByText("了解: ログインの不具合の再現手順を整理して"),
  ).toBeVisible();
  await idle(page);
  await createTask(page, "プレビューの確認");

  await openTaskMenu(page, "プレビューの確認", "既存のスレッドを追加");
  const dialog = page.getByRole("dialog", { name: "既存のスレッドを追加" });
  const name = dialog.getByRole("button", { name: url, exact: true });
  const preview = dialog.getByRole("region", { name: "会話のプレビュー" });

  // 開いただけでは出さない
  await expect(preview).toContainText("スレッド名にマウスを乗せる");
  // マウスを乗せると出る。URL だけの質問は飛ばし、本文のある質問と最近の回答を出す
  await name.hover();
  await expect(preview).toContainText(url);
  await expect(preview).toContainText(
    "質問: ログインの不具合の再現手順を整理して",
  );
  await expect(preview).toContainText(/回答(の要約)?: /);
  await expect(name).toHaveAttribute(
    "aria-describedby",
    (await preview.getAttribute("id")) ?? "",
  );

  // キーボードでフォーカスしても出る
  await dialog.getByRole("button", { name: "閉じる" }).focus();
  await page.keyboard.press("Escape");
  await openTaskMenu(page, "プレビューの確認", "既存のスレッドを追加");
  await expect(preview).toContainText("スレッド名にマウスを乗せる");
  await name.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  await expect(name).toBeFocused();
  await expect(preview).toContainText(
    "質問: ログインの不具合の再現手順を整理して",
  );

  // タップ（クリック）でも出る。プレビューを見てから、行を動かさずに「追加」で追加できる
  await name.click();
  await expect(preview).toContainText(url);
  await dialog.getByRole("button", { name: `「${url}」を追加` }).click();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(taskItem(page, "プレビューの確認")).toContainText(url);
});

test("タスクでスレッドをまとめ、既存のスレッドを追加できる", async ({
  page,
}) => {
  await open(page);
  const list = sidebarTree(page);
  const unassigned = unassignedItem(page);

  // 未所属のスレッドを 1 つ作っておく
  await newChat(page);
  await send(page, "あとで追加する会話");
  await idle(page);

  // タスクを 2 つ作り、それぞれにスレッドを作る
  await createTask(page, "認可基盤");
  const auth = taskItem(page, "認可基盤");
  await expect(
    auth.getByRole("button", { name: "「認可基盤」のスレッド一覧" }),
  ).toHaveCount(0);
  await newChat(page);
  await send(page, "認可の会話");
  await idle(page);
  await createTask(page, "家計簿");
  await newChat(page);
  await send(page, "家計簿の会話");
  await idle(page);

  // スレッドはタスクの下にまとまり、タスクの行を押すと開閉する
  await expect(auth.getByText("認可の会話")).toBeVisible();
  await expect(auth.getByText("家計簿の会話")).toHaveCount(0);
  await expect(unassigned.getByText("あとで追加する会話")).toBeVisible();
  await expect(unassigned.getByText("認可の会話")).toHaveCount(0);
  const authToggle = taskRow(page, "認可基盤").locator(
    ":scope > button[aria-expanded]",
  );
  await authToggle.click();
  await expect(authToggle).toHaveAttribute("aria-expanded", "false");
  await expect(list.getByText("認可の会話")).toHaveCount(0);
  // 開閉はリロードしても保たれる
  await page.reload();
  await expect(authToggle).toHaveAttribute("aria-expanded", "false");
  await authToggle.click();
  await expect(auth.getByText("認可の会話")).toBeVisible();

  // 未所属のスレッドを追加すると、過去のメッセージごと移って続けられる
  await openTaskMenu(page, "認可基盤", "既存のスレッドを追加");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "「あとで追加する会話」を追加" })
    .click();
  await page.getByRole("button", { name: "閉じる" }).click();
  await auth.getByText("あとで追加する会話").click();
  await expect(page.getByText("了解: あとで追加する会話")).toBeVisible();
  await send(page, "続きの発話");
  await expect(page.getByText("了解: 続きの発話")).toBeVisible();
  await idle(page);

  // リロードしても所属は保たれる
  await page.reload();
  await expect(auth.getByText("あとで追加する会話")).toBeVisible();
  await expect(auth.getByText("認可の会話")).toBeVisible();
  await expect(unassigned.getByText("あとで追加する会話")).toHaveCount(0);

  // 左ペインの行には「タスクから外す」を出さない（#510）
  const item = auth
    .locator("li:not(:has(li))")
    .filter({ hasText: "あとで追加する会話" });
  await item.hover();
  await expect(
    item.getByRole("button", { name: /をタスクから外す$/ }),
  ).toHaveCount(0);
  // 開いているスレッドのヘッダーの「…」から未所属に戻す（#510）
  await page
    .locator("main > header")
    .getByRole("button", { name: "会話の操作" })
    .click();
  await page.getByRole("menuitem", { name: "所属タスクを変更" }).click();
  await page
    .getByRole("dialog", { name: "コマンドパレット" })
    .getByRole("option", { name: /^未所属にする/ })
    .click();
  await expect(auth.getByText("あとで追加する会話")).toHaveCount(0);
  await expect(unassigned.getByText("あとで追加する会話")).toBeVisible();

  // 未所属の行からも新しいスレッドを作れる
  await newUnassignedChat(page);
  await send(page, "未所属の新しい会話");
  await idle(page);
  await expect(unassigned.getByText("未所属の新しい会話")).toBeVisible();

  // 名前を変えて、削除するとスレッドは未所属に戻る
  await openTaskMenu(page, "認可基盤", "タスクの名前を変える");
  await page.getByRole("textbox", { name: "タスクの名前" }).fill("認可");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(taskRow(page, "認可")).toBeVisible();
  await openTask(page, "認可");
  await openTaskMenu(page, "認可", "タスクを削除");
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(taskRow(page, "認可")).toHaveCount(0);
  await expect(unassigned.getByText("認可の会話")).toBeVisible();
  await expect(unassigned.getByText("あとで追加する会話")).toBeVisible();
  await expect(unassigned.getByText("家計簿の会話")).toHaveCount(0);
  await expect(taskItem(page, "家計簿").getByText("家計簿の会話")).toHaveCount(
    1,
  );
});

test("Wiki ページを作り、タスクのスレッドの回答から参照・リンクできる", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "Wiki の検証");
  const taskUrl = page.url();

  // Wiki にページを作る
  await openWiki(page, "Wiki の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("関係タプル");
  await page
    .getByRole("textbox", { name: "別名（カンマ区切り）" })
    .fill("relation tuple");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("## 定義\n主体・関係・対象の **3 つ組**。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page).toHaveURL(/\/wiki\/.+/);
  await expect(page.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await expect(page.getByText("3 つ組")).toBeVisible();
  const pageUrl = page.url();

  // ページの一覧は展開すると Wiki 画面の左に出て、開いているページが分かる
  await page.getByRole("button", { name: "ノート一覧を開く" }).click();
  const wikiPages = page.getByRole("list", { name: "ノート" });
  await expect(
    wikiPages.getByRole("button", { name: /関係タプル/ }),
  ).toHaveAttribute("aria-current", "page");

  // 一覧の検索
  await page.getByRole("textbox", { name: "Wiki を検索" }).fill("タプル");
  await expect(wikiPages.getByText("関係タプル")).toBeVisible();
  await page.getByRole("textbox", { name: "Wiki を検索" }).fill("存在しない語");
  await expect(page.getByText("一致するノートはありません。")).toBeVisible();

  // スレッドから質問すると、引用したページだけがリンクになる
  await openTask(page, "Wiki の検証");
  await expect(page).toHaveURL(taskUrl.replace(/#.*$/, ""));
  await newChat(page);
  await send(page, "関係タプルって何？");
  await idle(page);
  const link = page.getByRole("main").locator("a[data-wiki-page]");
  // 引用は番号付きの出典のバッジにする（#258）
  await expect(link).toHaveText("1");
  await expect(link).toHaveAccessibleName("出典 1: Wiki「関係タプル」");
  await expect(page.getByText("偽のページ")).toBeVisible();
  await expect(page.locator('a[data-wiki-page="fake"]')).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "参照した Wiki" }),
  ).toContainText("関係タプル");
  // 引用リンクは右側のペインで開き、「Wiki で開く」で Wiki 画面へ移る
  const chatUrl = page.url();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await link.click();
  await expect(pane.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await expect(page).toHaveURL(chatUrl);
  await pane.getByRole("button", { name: "Wiki で開く" }).click();
  await expect(page).toHaveURL(pageUrl.replace(/#.*$/, ""));
  await expect(page.getByRole("heading", { name: "関係タプル" })).toBeVisible();

  // 同じタスクの別のスレッドからも参照できる（別名でも一致する）
  await openTask(page, "Wiki の検証");
  await newChat(page);
  await send(page, "relation tuple の例は？");
  await idle(page);
  await expect(
    page.getByRole("main").locator("a[data-wiki-page]"),
  ).toHaveAccessibleName("出典 1: Wiki「関係タプル」");

  // 未所属のスレッドからは参照しない
  await newUnassignedChat(page);
  await send(page, "関係タプルって何？");
  await expect(page.getByText("了解: 関係タプルって何？")).toBeVisible();
  await idle(page);

  // ページを消しても過去の回答は読め、リンク先は削除済みと表示する
  await page.goto(pageUrl.replace(/#.*$/, ""));
  await page.getByRole("button", { name: "ノートを削除" }).click();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(page.getByText("まだノートがありません。")).toBeVisible();
  await openTask(page, "Wiki の検証");
  await taskItem(page, "Wiki の検証").getByText("関係タプルって何？").click();
  await expect(page.getByText(/参照: .*関係タプル/)).toBeVisible();
  await page.getByRole("main").locator("a[data-wiki-page]").click();
  await expect(
    pane.getByText("このノートは削除されたか、存在しません。"),
  ).toBeVisible();
});

test("Wiki のノート名はリンクとして残り、根拠には番号を付ける（#633）", async ({
  page,
}) => {
  const title = "会議メモの整理";
  await open(page);
  await createTask(page, "Wiki リンクの検証");
  await newChat(page);
  const answer = page
    .getByRole("region", { name: "メインのチャット" })
    .locator("[data-answer-text]");
  const pane = page.getByRole("complementary", { name: "ノート" });

  await send(page, `Wiki に書く: ${title}|議事録は金曜日に共有します。`);
  await idle(page);
  await expect(
    answer.getByRole("link", { name: title, exact: true }),
  ).toBeVisible();
  await expect(answer.locator("[data-citation]")).toHaveCount(0);

  await send(page, `${title}のノート名と出典を表示して`);
  await idle(page);
  const mentionedNote = answer
    .last()
    .getByRole("link", { name: title, exact: true });
  const citation = answer.last().getByLabel(`出典 1: Wiki「${title}」`);
  await expect(mentionedNote).toBeVisible();
  await expect(citation).toHaveText("1");
  await expect(answer.last().locator("[data-citation]")).toHaveCount(1);
  await expect(answer.last().getByText(/未登録ノートへの参照/)).toBeVisible();
  await expect(
    answer.last().getByRole("link", { name: "未登録ノート" }),
  ).toHaveCount(0);

  await page.reload();
  await expect(mentionedNote).toBeVisible();
  await expect(citation).toHaveText("1");
  await mentionedNote.click();
  await expect(pane.getByRole("heading", { name: title })).toBeVisible();
  await expect(pane.getByText("議事録は金曜日に共有します。")).toBeVisible();
});

test("回答から用語ノートが自動で作られ、編集を保ち、設定で止められる", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "用語の検証");
  const wikiPages = page.getByRole("list", { name: "ノート" });
  const openTermsWiki = () => openWiki(page, "用語の検証");
  /** 用語ページは回答のあとに作られるので、出てくるまで開き直す。 */
  const expectPage = async (title: string) =>
    expect(async () => {
      await page.reload();
      await expect(wikiPages.getByText(title)).toBeVisible({ timeout: 1000 });
    }).toPass();

  await newChat(page);
  await send(page, "「認可モデル」について");
  await idle(page);
  await openTermsWiki();
  await expectPage("認可モデル");

  // 自動作成のページから、元の回答を開ける
  await wikiPages.getByText("認可モデル").click();
  await expect(page.getByText("認可モデル の説明。")).toBeVisible();
  await page.getByRole("button", { name: "元の回答を開く" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(page.getByText("了解: 「認可モデル」について")).toBeVisible();

  // 本文を編集してから同じ用語が出てきても、編集内容は保たれ、ページは増えない
  await openTermsWiki();
  await wikiPages.getByText("認可モデル").click();
  await page.getByRole("button", { name: "編集" }).click();
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("利用者が書いた説明");
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(page.getByText("利用者が書いた説明")).toBeVisible();
  await openTask(page, "用語の検証");
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByText("「認可モデル」について")
    .click();
  await send(page, "「認可モデル」と「関係タプル」の違い");
  await idle(page);
  await openTermsWiki();
  await expectPage("関係タプル");
  await expect(wikiPages.getByText("認可モデル")).toHaveCount(1);
  await wikiPages.getByText("認可モデル").click();
  await expect(page.getByText("利用者が書いた説明")).toBeVisible();

  // 設定で止めると、新しい用語のページは作られない
  await openTaskMenu(page, "用語の検証", "タスクの設定");
  const toggle = page.getByRole("checkbox", {
    name: /回答から用語ノートを自動で作る/,
  });
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("dialog")).toContainText("利用枠");
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.getByRole("button", { name: "閉じる" }).click();
  await openTask(page, "用語の検証");
  await newChat(page);
  await send(page, "「止めたあとの語」について");
  await idle(page);
  await openTermsWiki();
  await page.getByRole("button", { name: "Wiki の概要" }).click();
  await expect(page.getByRole("dialog", { name: "Wiki の概要" })).toContainText(
    "回答からの用語ノートの自動作成: オフ",
  );
  await page.keyboard.press("Escape");
  await page.waitForTimeout(500);
  await page.reload();
  await expect(wikiPages.getByText("関係タプル")).toBeVisible();
  await expect(wikiPages.getByText("止めたあとの語")).toHaveCount(0);
});

test("回答中の用語から説明を開き、Wiki へ移って回答に戻れる", async ({
  page,
}) => {
  await open(page);
  const createWikiPage = async (
    task: string,
    title: string,
    aliases: string,
    body: string,
  ) => {
    await openWiki(page, task);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "別名（カンマ区切り）" })
      .fill(aliases);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
    await openTask(page, task);
  };
  const terms = page.getByRole("main").locator("button[data-wiki-term]");
  const card = page.getByRole("dialog", { name: "用語の説明" });

  // 別のタスクに同じ名前の用語を作っておく
  await createTask(page, "別のタスク");
  await createWikiPage("別のタスク", "関係タプル", "", "別のタスクでの定義。");
  await newChat(page);
  await send(page, "関係タプル とは");
  await idle(page);
  await terms.first().hover();
  await expect(card).toContainText("別のタスクでの定義。");

  await createTask(page, "用語プレビュー");
  await createWikiPage(
    "用語プレビュー",
    "関係タプル",
    "relation tuple",
    "## 定義\n主体・関係・対象の **3 つ組**。",
  );
  await newChat(page);
  await send(page, "関係タプル と relation tuple と `関係タプル`");
  await idle(page);

  // 日本語の名前と英語の別名は用語になり、インラインコードと引用リンクの中はならない
  const answer = page
    .getByRole("main")
    .getByText(/了解|参照/)
    .last();
  await expect(answer).toBeVisible();
  await expect(terms).toHaveCount(2);
  await expect(terms.nth(0)).toHaveText("関係タプル");
  await expect(terms.nth(1)).toHaveText("relation tuple");
  await expect(page.getByRole("main").locator("code")).toContainText(
    "関係タプル",
  );

  // マウス: ホバーで所属タスクの要約が出る
  await terms.nth(0).hover();
  await expect(card).toContainText("主体・関係・対象の 3 つ組。");
  await expect(card).not.toContainText("別のタスク");
  await page.mouse.move(0, 0);
  await expect(card).toHaveCount(0);

  // キーボード: フォーカスで要約、Tab で要約の「サイドパネルで開く」へ移って本文を開き（#168）、
  // サイドパネルの「Wiki で開く」で Wiki 画面へ移る
  const chatUrl = page.url();
  // 要約は読み込んでから出るので、ボタンが出てから Tab で移る。
  // 回答のあとの処理（用語の自動作成など）で回答が描き直されると、用語のボタンが作り直されて
  // フォーカスが外れることがあるので、フォーカスからやり直す
  const openInPane = card.getByRole("button", { name: "サイドパネルで開く" });
  const termPane = page.getByRole("complementary", { name: "ノート" });
  await expect(async () => {
    await terms.nth(1).focus();
    await expect(card).toBeVisible({ timeout: 1_000 });
    await expect(openInPane).toBeVisible({ timeout: 1_000 });
    await page.keyboard.press("Tab");
    await expect(openInPane).toBeFocused({ timeout: 1_000 });
    await page.keyboard.press("Enter");
    await expect(termPane).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(termPane).toContainText("主体・関係・対象の 3 つ組。");
  await expect(card).toHaveCount(0);
  expect(page.url()).toBe(chatUrl);
  await termPane.getByRole("button", { name: "Wiki で開く" }).click();
  await expect(page).toHaveURL(/\/wiki\/.+/);
  await expect(page.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await page.getByRole("button", { name: "回答に戻る" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);

  // 回答のあとに自動作成されたページも、表示中の回答の用語になる
  await send(page, "「認可モデル」について");
  await idle(page);
  await expect(
    page.getByRole("main").locator("button[data-wiki-term]", {
      hasText: "認可モデル",
    }),
  ).toHaveCount(1, { timeout: 15_000 });

  // 編集すると最新の説明を出し、削除しても回答は表示されたまま
  await openWiki(page, "用語プレビュー");
  await page
    .getByRole("list", { name: "ノート" })
    .getByText("認可モデル")
    .click();
  await page.getByRole("button", { name: "編集" }).click();
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("編集後の説明");
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(page.getByText("編集後の説明")).toBeVisible();
  await openTask(page, "用語プレビュー");
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByText("関係タプル と relation tuple")
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const model = page
    .getByRole("main")
    .locator("button[data-wiki-term]", { hasText: "認可モデル" })
    .first();
  await model.hover();
  await expect(card).toContainText("編集後の説明");

  await openWiki(page, "用語プレビュー");
  await page
    .getByRole("list", { name: "ノート" })
    .getByText("認可モデル")
    .click();
  await page.getByRole("button", { name: "ノートを削除" }).click();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await openTask(page, "用語プレビュー");
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByText("関係タプル と relation tuple")
    .click();
  await expect(page.getByText(/了解: 「認可モデル」について/)).toBeVisible();
  await expect(
    page.getByRole("main").locator("button[data-wiki-term]", {
      hasText: "認可モデル",
    }),
  ).toHaveCount(0);
  await expect(terms.first()).toHaveText("関係タプル");
});

test("ノートの本文の用語から、説明と同じ Wiki の別のノートを開ける（#210）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "本文の用語");
  for (const [title, aliases, body] of [
    ["権限", "", "利用者ができる操作。"],
    ["ロール", "role", "権限 をまとめたもの。ロール自身と `権限` は対象外。"],
    [
      "認可",
      "",
      "ロール と ROLE で決める。[権限](https://example.com/) はリンクのまま。",
    ],
  ] as const) {
    await openWiki(page, "本文の用語");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "別名（カンマ区切り）" })
      .fill(aliases);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }

  // Wiki の個別画面: 別のノートのタイトル・別名に下線。リンクの中は対象外
  const body = page.locator("[data-wiki-page-body]");
  const terms = body.locator("button[data-wiki-term]");
  await expect(terms).toHaveText(["ロール", "ROLE"]);
  // （Streamdown は外部リンクを、確認してから開くボタンにする）
  await expect(
    body.getByRole("button", { name: "権限", exact: true }),
  ).toBeVisible();

  // ホバーで要約を出し、クリックでノートを開く
  await terms.first().hover();
  const card = page.getByRole("dialog", { name: "用語の説明" });
  await expect(card).toContainText("権限 をまとめたもの。");
  await terms.first().click();
  await expect(page.getByRole("heading", { name: "ロール" })).toBeVisible();
  // 閲覧中のノート自身と、コードの中は対象外
  await expect(terms).toHaveText(["権限"]);

  // キーボードでフォーカスすると要約を出し、Enter で開く
  await terms.first().focus();
  await expect(card).toContainText("利用者ができる操作。");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "権限" })).toBeVisible();
  await expect(terms).toHaveCount(0);

  // 本文の選択メニューはそのまま使える
  await page.getByRole("button", { name: "ノート一覧を開く" }).click();
  await page.getByRole("button", { name: "ロール" }).click();
  await expect(page.getByRole("heading", { name: "ロール" })).toBeVisible();
  await body.getByText("をまとめたもの").selectText();
  await expect(
    page
      .getByRole("toolbar", { name: "選択範囲の操作" })
      .getByRole("button", { name: "質問", exact: true }),
  ).toBeVisible();

  // 会話の右側のペイン: 本文の用語を押すと、同じペインで開く
  await openTask(page, "本文の用語");
  await newChat(page);
  await send(page, "認可 について");
  await idle(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await main
    .locator("button[data-wiki-term]", { hasText: "認可" })
    .first()
    .click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane.getByRole("heading", { name: "認可" })).toBeVisible();
  const paneTerms = pane.locator(
    "[data-wiki-page-body] button[data-wiki-term]",
  );
  await expect(paneTerms).toHaveText(["ロール", "ROLE"]);
  // ノートの用語から開いたノートは、右端のカラムに足す（#248）
  await paneTerms.first().click();
  await expect(pane).toHaveCount(2);
  await expect(
    pane.last().getByRole("heading", { name: "ロール" }),
  ).toBeVisible();
  await expect(
    pane.last().locator("[data-wiki-page-body] button[data-wiki-term]"),
  ).toHaveText(["権限"]);
  await expect(
    pane.first().getByRole("heading", { name: "認可" }),
  ).toBeVisible();

  // Wiki 画面でも、開いた元のすぐ右に開き、途中を閉じるとその右も閉じる（#254）
  await openWiki(page, "本文の用語");
  await page
    .getByRole("navigation", { name: "ノート一覧" })
    .getByRole("button", { name: "認可", exact: true })
    .click();
  await askNoteNew(page);
  const wikiSide = page.getByRole("complementary", { name: "サイドチャット" });
  const wikiSideInput = wikiSide.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await wikiSideInput.fill("ロール とは");
  await wikiSideInput.press("Enter");
  const sideRole = wikiSide.locator("button[data-wiki-term]", {
    hasText: "ロール",
  });
  await expect(sideRole.first()).toBeVisible({ timeout: 15_000 });
  await wikiSideInput.fill("Wiki の下書き");
  await sideRole.first().click();
  await expect(pane).toHaveCount(1);
  await expect(pane.getByRole("heading", { name: "ロール" })).toBeVisible();
  await pane
    .locator("[data-wiki-page-body] button[data-wiki-term]", {
      hasText: "権限",
    })
    .first()
    .click();
  await expect(pane).toHaveCount(2);
  await expect(page.locator("[data-column-stack] > [data-column]")).toHaveCount(
    4,
  );
  await pane.first().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await expect(wikiSideInput).toHaveValue("Wiki の下書き");
});

test("回答中の用語・引用をクリックすると、右側のペインで Wiki ページを開く", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "ペインの検証");
  const lastParagraph = "ノートの末尾です。";
  const longNote = [
    "主体・関係・対象の **3 つ組**。",
    ...Array.from({ length: 40 }, (_, index) => `補足 ${index + 1}`),
    lastParagraph,
  ].join("\n\n");
  for (const [title, aliases, body] of [
    ["関係タプル", "relation tuple", longNote],
    ["認可モデル", "", "権限を決める仕組み。"],
  ] as const) {
    await openWiki(page, "ペインの検証");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "別名（カンマ区切り）" })
      .fill(aliases);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }
  await openTask(page, "ペインの検証");
  await newChat(page);
  await send(page, "関係タプル と 認可モデル の関係");
  await idle(page);
  const chatUrl = page.url();

  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const pane = page.getByRole("complementary", { name: "ノート" });
  const expectNoteScroll = async () => {
    const content = pane.locator(":scope > header + div");
    const close = pane.getByRole("button", { name: "ノートを閉じる" });
    const closePosition = await close.boundingBox();
    await expect(pane.getByText(lastParagraph)).not.toBeInViewport();
    await content.hover();
    await page.mouse.wheel(0, 5000);
    await expect(pane.getByText(lastParagraph)).toBeInViewport();
    expect(await close.boundingBox()).toEqual(closePosition);
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await expect(content).toHaveCSS("overscroll-behavior-y", "none");
  };
  const tuple = main
    .locator("button[data-wiki-term]", { hasText: "関係タプル" })
    .first();
  const model = main
    .locator("button[data-wiki-term]", { hasText: "認可モデル" })
    .first();
  await mainInput.fill("書きかけの質問");

  // クリックで右側に開き、メインの会話はそのまま
  await tuple.click();
  await expect(pane).toBeFocused();
  await expect(pane.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await expect(pane).toContainText("主体・関係・対象の 3 つ組。");
  await expect(pane).toContainText("別名: relation tuple");
  await expect(main).toBeVisible();
  await expect(
    main.getByText("関係タプル と 認可モデル の関係", { exact: true }),
  ).toBeVisible();
  await expect(page).toHaveURL(chatUrl);
  await expectNoteScroll();

  // 別の用語をクリックすると、子のないノートは同じ位置で入れ替わる（#342）。
  await model.click();
  await expect(pane).toHaveCount(1);
  await expect(pane.getByRole("heading", { name: "認可モデル" })).toBeVisible();
  await expect(page.locator("[data-path-switcher]")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(model).toBeFocused();
  await expect(mainInput).toHaveValue("書きかけの質問");

  // キーボード: Enter で開いてペインにフォーカスが移り、閉じるボタンで戻る
  await tuple.focus();
  await page.keyboard.press("Enter");
  await expect(pane).toBeFocused();
  await expect(pane.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await expect(tuple).toBeFocused();

  // 引用リンクも同じペインで開き、「Wiki で開く」で Wiki 画面へ移って戻れる
  await main.locator("a[data-wiki-page]").first().click();
  await expect(pane.getByRole("heading")).toHaveCount(1);
  await pane.getByRole("button", { name: "Wiki で開く" }).click();
  await expect(page).toHaveURL(/\/wiki\/.+/);
  await page.getByRole("button", { name: "回答に戻る" }).click();
  await expect(page).toHaveURL(chatUrl);
  await expect(mainInput).toHaveValue("書きかけの質問");
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();

  // サイドチャットを開いていても、メインの用語のノートはメインのすぐ右に開く。
  // サイドチャットは別の経路として隠す（#254）
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await expect(side).toBeVisible();
  await model.click();
  await expect(pane.getByRole("heading", { name: "認可モデル" })).toBeVisible();
  await expect(side).toHaveCount(0);

  // ノートの本文を選んで質問すると、そのノートについてのサイドチャットをノートの右に開く
  await selectAnswerText(pane.locator("[data-wiki-page-body]"), "権限を決める");
  await page
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問", exact: true })
    .click();
  await expect(side).toHaveCount(1);
  await expect(pane).toHaveCount(1);
  const noteChat = side;
  await expect(noteChat).toContainText("認可モデル");
  await expect(noteChat.locator("blockquote")).toHaveText("権限を決める");
  const sideInput = noteChat.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(sideInput).toBeFocused();
  await sideInput.fill("具体例は？");
  await sideInput.press("Enter");
  // 回答も質問の文字を含むことがあるので、質問（利用者のメッセージ）の中で探す
  await expect(
    noteChat
      .locator("[data-user-message]")
      .getByText("具体例は？", { exact: true }),
  ).toBeVisible();
  await expect(mainInput).toHaveValue("書きかけの質問");
  // 途中のカラム（ノート）を閉じると、そこから開いたサイドチャットも閉じ、
  // 同じところから開いた別の経路（最初のサイドチャット）が出る
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);
  await expect(side).toHaveCount(1);
  await expect(side.getByText("具体例は？", { exact: true })).toHaveCount(0);
  while ((await side.count()) > 0) {
    await side
      .first()
      .getByRole("button", { name: "サイドチャットを閉じる" })
      .click();
  }

  // 狭い画面ではカラムを 1 列ずつ画面の幅で並べ、閉じるとメインの HEAD と下書きに戻る（#248）
  await page.setViewportSize({ width: 700, height: 740 });
  await tuple.click();
  await expect(pane.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await expectOnlyColumn(page, pane, main);
  await expectNoteScroll();
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(main).toBeVisible();
  await expect(mainInput).toHaveValue("書きかけの質問");
  await expect(tuple).toBeFocused();
});

test("タスクに関連リンクを登録し、開き、編集・削除できる", async ({ page }) => {
  await open(page);
  await createTask(page, "リンクの検証");
  const links = page.getByRole("list", { name: "関連リンク" });
  const add = async (url: string, label = "") => {
    await page.getByRole("textbox", { name: "URL" }).last().fill(url);
    await page
      .getByRole("textbox", { name: "表示名（任意）" })
      .last()
      .fill(label);
    await page.getByRole("button", { name: "追加", exact: true }).click();
  };

  // http / https 以外はエラー
  await add("javascript:alert(1)");
  await expect(page.getByRole("alert")).toContainText("http または https");

  await add("https://github.com/example/authz", "リポジトリ");
  await add("https://example.com/design");
  await expect(links.getByRole("link")).toHaveCount(2);
  const repo = links.getByRole("link", { name: /リポジトリ/ });
  await expect(repo).toHaveAttribute(
    "href",
    "https://github.com/example/authz",
  );
  await expect(repo).toHaveAttribute("target", "_blank");
  // 表示名を省略すると URL を表示する
  await expect(
    links.getByRole("link", { name: "https://example.com/design" }),
  ).toBeVisible();

  // 新しいタブで開ける
  const popup = page.waitForEvent("popup");
  await repo.click();
  await (await popup).close();

  // 編集と削除
  await page
    .getByRole("button", { name: "「https://example.com/design」を編集" })
    .click();
  await page
    .getByRole("textbox", { name: "表示名（任意）" })
    .first()
    .fill("設計資料");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(links.getByRole("link", { name: /設計資料/ })).toBeVisible();
  await page.getByRole("button", { name: "「リポジトリ」を削除" }).click();
  await expect(links.getByRole("link")).toHaveCount(1);

  // 開き直しても残り、別のタスクには出ない
  await page.reload();
  await expect(links.getByRole("link", { name: /設計資料/ })).toBeVisible();
  await createTask(page, "別のリンク");
  await expect(
    page.getByText("関連リンクはありません。", { exact: true }),
  ).toBeVisible();
  await openTask(page, "リンクの検証");
  await expect(links.getByRole("link")).toHaveCount(1);
});

test("タスク概要でチェック項目を追加・チェック・編集・削除・並べ替えでき、左ペインとカンバンに進み具合が出る。会話から Claude がチェックを付けられる（#501）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page);
  await createTask(page, "領域レポートの宿題");
  await finishEditing(page);
  const main = page.getByRole("main");
  const items = main.getByRole("list", { name: "チェック項目" });
  const progress = taskItem(page, "領域レポートの宿題").locator(
    "[data-checklist-progress]",
  );
  /** 並んでいる順の、チェック項目の本文。 */
  const bodies = async () =>
    Promise.all(
      (await items.getByRole("checkbox").all()).map((box) =>
        box.getAttribute("aria-label"),
      ),
    );

  // 項目が無ければ「チェック項目を追加」だけを小さく出す
  await expect(
    main.getByRole("heading", { name: /チェックリスト/ }),
  ).toHaveCount(0);
  await expect(progress).toHaveCount(0);
  await main.getByRole("button", { name: "チェック項目を追加" }).click();

  // Enter で続けて追加できる
  const input = main.getByRole("textbox", { name: "チェック項目を追加" });
  for (const body of [
    "レポートの URL を参加者に送る",
    "観点のレポートを頼む",
    "報告する",
  ]) {
    await input.fill(body);
    await input.press("Enter");
    await expect(items.getByRole("checkbox", { name: body })).toBeVisible();
  }
  await expect(input).toBeFocused();
  await expect(progress).toHaveAttribute("data-checklist-progress", "0/3");

  // チェックを付けると取り消し線で残り、左ペインに「1/3」
  await items.getByRole("checkbox", { name: "観点のレポートを頼む" }).check();
  await expect(
    items.getByRole("button", { name: "観点のレポートを頼む", exact: true }),
  ).toHaveClass(/line-through/);
  await expect(progress).toHaveAttribute("data-checklist-progress", "1/3");

  // 本文の編集と削除
  await items
    .getByRole("button", { name: "「観点のレポートを頼む」を編集" })
    .click();
  const edit = items.getByRole("textbox", {
    name: "「観点のレポートを頼む」の本文",
  });
  await edit.fill("田中さんに観点のレポートを頼む");
  await edit.press("Enter");
  await expect(
    items.getByRole("checkbox", { name: "田中さんに観点のレポートを頼む" }),
  ).toBeChecked();
  await items.getByRole("button", { name: "「報告する」を削除" }).click();
  await expect(items.getByRole("checkbox")).toHaveCount(2);
  await expect(progress).toHaveAttribute("data-checklist-progress", "1/2");

  // 並べ替え（つまみで ↓）
  await items
    .getByRole("button", {
      name: /^「レポートの URL を参加者に送る」を並べ替え/,
    })
    .press("ArrowDown");
  await expect
    .poll(bodies)
    .toEqual([
      "田中さんに観点のレポートを頼む",
      "レポートの URL を参加者に送る",
    ]);

  // 再読み込みしても残る。カンバンにも進み具合が出る
  await page.reload();
  await expect
    .poll(bodies)
    .toEqual([
      "田中さんに観点のレポートを頼む",
      "レポートの URL を参加者に送る",
    ]);
  await openTaskList(page);
  await expect(
    card(page, "領域レポートの宿題").locator("[data-checklist-progress]"),
  ).toHaveAttribute("data-checklist-progress", "1/2");

  // 会話で「URL は送った」と伝えると、Claude がその項目にチェックを付ける。全部済んでも状態は変えない
  await openTask(page, "領域レポートの宿題");
  await newChat(page);
  await send(page, "チェック項目を済ませる: URL を参加者に送る");
  await expect(page.getByText("チェックを付けました。").last()).toBeVisible();
  await expect(progress).toHaveAttribute("data-checklist-progress", "2/2");
  await openTask(page, "領域レポートの宿題");
  await expect(
    items.getByRole("checkbox", { name: "レポートの URL を参加者に送る" }),
  ).toBeChecked();
  await expect(
    page.getByRole("combobox", { name: "状態", exact: true }),
  ).toHaveValue("not_started");
});

test("関連リンクは URL よりタイトルに幅を優先し、収まらなければ URL を隠す（#322）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "リンクの幅");
  const links = page.getByRole("list", { name: "関連リンク" });
  const add = async (url: string, label = "") => {
    await page.getByRole("textbox", { name: "URL" }).last().fill(url);
    await page
      .getByRole("textbox", { name: "表示名（任意）" })
      .last()
      .fill(label);
    await page.getByRole("button", { name: "追加", exact: true }).click();
  };
  const longUrl = `https://github.com/example/authz/tree/main/docs/${"design-notes/".repeat(8)}README.md`;
  const shortTitle = "認可基盤のリポジトリ";
  const longTitle = `認可基盤の設計メモ（${"権限モデル・ポリシー評価・監査ログ・".repeat(4)}）`;
  const untitledUrl = `https://example.com/${"very-long-path/".repeat(12)}`;
  await add(longUrl, shortTitle);
  await add(longUrl, longTitle);
  await add(untitledUrl);
  await expect(links.getByRole("link")).toHaveCount(3);

  const linkOf = (name: string) =>
    links.getByRole("link", { name: new RegExp(`^${name}`) });
  /** 要素が 1 行目に見えているか（折り返した URL は 1 行分の高さで隠れる）。 */
  const shownInRow = (locator: Locator) =>
    locator.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const row = (el.parentElement as HTMLElement).getBoundingClientRect();
      return box.width > 0 && box.top < row.bottom - 1;
    });
  const truncated = (locator: Locator) =>
    locator.evaluate((el) => el.scrollWidth > el.clientWidth);
  const width = (locator: Locator) =>
    locator.evaluate((el) => el.getBoundingClientRect().width);

  for (const viewport of [1280, 800]) {
    await page.setViewportSize({ width: viewport, height: 900 });
    // 収まるタイトルは省略せずに出し、残りの幅に URL を省略して出す
    const short = linkOf(shortTitle);
    await expect
      .poll(() => truncated(short.locator("[data-link-title]")))
      .toBe(false);
    expect(await shownInRow(short.locator("[data-link-url]"))).toBe(true);
    expect(await truncated(short.locator("[data-link-url]"))).toBe(true);

    // 収まらないタイトルは URL に押されず、URL を隠して幅いっぱいまで出す
    const long = linkOf("認可基盤の設計メモ");
    await expect
      .poll(() => shownInRow(long.locator("[data-link-url]")))
      .toBe(false);
    expect(await truncated(long.locator("[data-link-title]"))).toBe(true);
    // アイコンと間隔のほかは、すべてタイトルが使う
    expect(
      (await width(long)) - (await width(long.locator("[data-link-title]"))),
    ).toBeLessThan(32);

    // タイトル付き・タイトルなしのどちらも開け、編集・削除の操作が出る
    for (const link of [short, long, linkOf(untitledUrl)]) {
      const popup = page.waitForEvent("popup");
      await link.click();
      await (await popup).close();
    }
    for (const name of [shortTitle, longTitle, untitledUrl]) {
      await expect(
        page.getByRole("button", { name: `「${name}」を編集` }),
      ).toBeAttached();
      await expect(
        page.getByRole("button", { name: `「${name}」を削除` }),
      ).toBeAttached();
    }
  }
});

test("タスク内のスレッドでは、保存したタスクの情報が Claude に届く（#186）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "タスク情報の検証");
  await page.getByRole("combobox", { name: "状態" }).selectOption({
    label: "進行中",
  });
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("API 仕様をレビューする");
  await expectProgressSaved(page);
  await page
    .getByRole("textbox", { name: "URL" })
    .last()
    .fill("https://example.com/design");
  await page
    .getByRole("textbox", { name: "表示名（任意）" })
    .last()
    .fill("設計資料");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(1);

  await newChat(page);
  await send(
    page,
    "このタスクの進捗メモと、関連リンクを教えて。タスクの情報を教えて",
  );
  const answer = page.locator("[data-assistant-message]").last();
  await expect(answer).toContainText("タスク名: タスク情報の検証");
  await expect(answer).toContainText("状態: 進行中");
  await expect(answer).toContainText("API 仕様をレビューする");
  await expect(answer).toContainText("設計資料: https://example.com/design");
  await idle(page);
  // 質問の吹き出しには参照情報を混ぜない
  await expect(page.getByText("<task-context>")).toHaveCount(0);

  // 未所属のスレッドには付けない
  await newUnassignedChat(page);
  await send(page, "タスクの情報を教えて");
  await expect(page.getByText("タスクの情報はありません")).toBeVisible();
  await idle(page);
});

test("チャットからタスクの進捗と関連リンクを更新し、タスク画面で確認できる（#187）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "ツール更新の検証");
  const status = page.getByRole("combobox", { name: "状態" });
  const note = page.getByRole("textbox", { name: "進捗メモ" });
  const links = page.getByRole("list", { name: "関連リンク" });
  await note.fill("設計を進めた");
  await expectProgressSaved(page);

  await newChat(page);
  const chatUrl = page.url();
  await send(page, "タスクを更新: in_progress|API 仕様をレビューする");
  await expect(page.getByText("進捗を反映しました。")).toBeVisible();
  await idle(page);
  await send(page, "リンクを追加: https://example.com/spec|仕様書");
  await expect(page.getByText("リンクを登録しました。")).toBeVisible();
  await idle(page);
  // 不正な URL は追加しない
  await send(page, "リンクを追加: javascript:alert(1)|だめなリンク");
  await idle(page);

  // 指定した項目だけがタスク画面に反映される
  await openTask(page, "ツール更新の検証");
  await expect(status).toHaveValue("in_progress");
  await expect(note).toHaveValue("API 仕様をレビューする");
  await expect(links.getByRole("link")).toHaveCount(1);
  await expect(links.getByRole("link", { name: /仕様書/ })).toHaveAttribute(
    "href",
    "https://example.com/spec",
  );

  // 次の回答に使うタスク情報にも反映される
  await page.goto(chatUrl);
  await send(page, "タスクの情報を教えて");
  const answer = page.locator("[data-assistant-message]").last();
  await expect(answer).toContainText("状態: 進行中");
  await expect(answer).toContainText("仕様書: https://example.com/spec");
  await idle(page);
});

test("タスクのスレッドから別のタスクと所属タスクを更新する（#698）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "請求書の確認");
  const otherUrl = page.url();
  await createTask(page, "月末の記録");
  const ownUrl = page.url();
  await newChat(page);
  await send(page, "請求書の確認を完了して、両方の進捗メモを更新して");
  const answer = page.locator("[data-assistant-message]").last();
  await expect(answer).toContainText("2 件中 2 件を更新しました");
  await idle(page);

  await page.goto(otherUrl);
  await editTask(page);
  await expect(page.getByRole("combobox", { name: "状態" })).toHaveValue(
    "done",
  );
  await expect(page.getByRole("textbox", { name: "進捗メモ" })).toHaveValue(
    "請求書を照合し、結果を共有済み",
  );
  await page.goto(ownUrl);
  await editTask(page);
  await expect(page.getByRole("textbox", { name: "進捗メモ" })).toHaveValue(
    "月末の記録を更新",
  );
});

test("入力欄の下に所属環境の名前を出し、押すと詳細を開く（#192）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "環境表示の検証");
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const button = main.getByRole("button", {
    name: "環境: 環境表示の検証（詳細を開く）",
  });
  await expect(button).toBeVisible();
  // 作業ディレクトリ名ではなく、環境名を出す
  await expect(button).toHaveText("環境表示の検証");

  await button.click();
  const details = main.getByRole("dialog", {
    name: "環境「環境表示の検証」の詳細",
  });
  await expect(details).toContainText("説明（なし）");
  await expect(details).toContainText("参照する Wiki環境表示の検証");
  await expect(details).toContainText("/e2e（既定の作業ディレクトリ）");
  await expect(details).not.toContainText("このスレッドの作業ディレクトリ");
  // 閉じると入力を続けられる
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
  await expect(button).toBeFocused();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("続けて入力");
  await expect(box).toHaveValue("続けて入力");
  await box.fill("");

  // 別の環境のスレッドに切り替えると、環境名も変わる
  await createTask(page, "別環境の検証");
  await newChat(page);
  await expect(
    main.getByRole("button", { name: "環境: 別環境の検証（詳細を開く）" }),
  ).toBeVisible();

  // 未所属のスレッドには環境名を出さない
  await newUnassignedChat(page);
  await expect(main.getByRole("button", { name: /^環境: / })).toHaveCount(0);
});

test("入力欄の左下の環境名から、左ペインを閉じていても環境を編集できる（#271）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "編集前の環境");
  await newChat(page);
  await send(page, "環境を編集する前の質問");
  await idle(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("入力途中のメッセージ");
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();

  const button = main.getByRole("button", {
    name: "環境: 編集前の環境（詳細を開く）",
  });
  await button.click();
  await main
    .getByRole("dialog", { name: "環境「編集前の環境」の詳細" })
    .getByRole("button", { name: "環境を編集" })
    .click();
  const settings = page.getByRole("dialog", { name: "環境の設定" });
  await expect(settings).toBeVisible();
  await expect(
    settings.getByRole("textbox", { name: "環境の名前" }),
  ).toHaveValue("編集前の環境");

  // 閉じても、表示中の会話と入力途中のメッセージはそのまま
  await settings.getByRole("button", { name: "キャンセル" }).click();
  await expect(settings).toHaveCount(0);
  await expect(button).toBeFocused();
  await expect(box).toHaveValue("入力途中のメッセージ");

  // 保存すると、チャットの環境表示と左ペインに反映される
  await button.click();
  await main.getByRole("button", { name: "環境を編集" }).click();
  await settings
    .getByRole("textbox", { name: "環境の名前" })
    .fill("編集後の環境");
  await settings
    .getByRole("textbox", { name: "環境の説明" })
    .fill("編集した説明");
  // （e2e の既定のディレクトリは実在しないので、選び直す）
  await settings.getByRole("button", { name: "/e2e を外す" }).click();
  await settings.getByRole("button", { name: "選ぶ" }).click();
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings).toHaveCount(0);
  const renamed = main.getByRole("button", {
    name: "環境: 編集後の環境（詳細を開く）",
  });
  await expect(renamed).toBeVisible();
  await expect(box).toHaveValue("入力途中のメッセージ");
  await expect(main.getByText("了解: 環境を編集する前の質問")).toBeVisible();
  await renamed.click();
  await expect(
    main.getByRole("dialog", { name: "環境「編集後の環境」の詳細" }),
  ).toContainText("説明編集した説明");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "サイドバーを開く" }).click();
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .getByText("編集後の環境", { exact: true }),
  ).toBeVisible();
});

/** 進捗メモの自動保存（#301）が終わるまで待つ。 */
const expectProgressSaved = (page: Page) =>
  expect(
    page.getByRole("region", { name: "進捗" }).locator("[data-save-state]"),
  ).toHaveText("保存しました");

test("進捗メモは保存ボタンなしで自動保存し、移動・状態変更の前にも保存する（#301）", async ({
  page,
}) => {
  await open(page);
  const progress = page.getByRole("region", { name: "進捗" });
  const note = page.getByRole("textbox", { name: "進捗メモ" });
  const status = page.getByRole("combobox", { name: "状態" });
  await createTask(page, "自動保存");
  await expect(page.getByRole("button", { name: "進捗を保存" })).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "ゴール" })).toHaveCount(0);

  // 入力が止まると保存し、開き直しても残る
  await note.fill("自動保存のメモ");
  await expectProgressSaved(page);
  await page.reload();
  await editTask(page);
  await expect(note).toHaveValue("自動保存のメモ");

  // 空欄にしたのも保存する
  await note.fill("");
  await expectProgressSaved(page);
  await page.reload();
  await editTask(page);
  await expect(note).toHaveValue("");

  // 編集してすぐ別の画面に移っても、入力を保存している
  await note.fill("移動する直前のメモ");
  await openWiki(page, "自動保存");
  await openTask(page, "自動保存");
  await expect(note).toHaveValue("移動する直前のメモ");

  // 編集してすぐ状態を変えても、両方とも保存している
  await note.fill("状態を変える直前のメモ");
  await status.selectOption({ label: "保留" });
  await expectProgressSaved(page);
  await page.reload();
  await editTask(page);
  await expect(note).toHaveValue("状態を変える直前のメモ");
  await expect(status).toHaveValue("on_hold");

  // 保存に失敗したら入力を残し、再試行で保存する
  await page.route("**/tasks/updateProgress**", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await note.fill("失敗しても残るメモ");
  await expect(progress.getByRole("alert")).toContainText(
    "保存できませんでした",
  );
  await expect(note).toHaveValue("失敗しても残るメモ");
  await page.unroute("**/tasks/updateProgress**");
  await progress.getByRole("button", { name: "再試行" }).click();
  await expectProgressSaved(page);
  await page.reload();
  await editTask(page);
  await expect(note).toHaveValue("失敗しても残るメモ");
});

test("新しいタスクの名前に URL を入れて作成するとバックグラウンドで項目を自動入力し、読めなくても URL を残して手入力できる（#402・#465）", async ({
  page,
}) => {
  const SLACK_1 = "https://slack.example.com/archives/C1/p1?case=402-1";
  const SLACK_2 = "https://slack.example.com/archives/C1/p1?case=402-2";
  await open(page);
  // 内容に合う環境（名前に「ログイン基盤」を含む）を作っておく
  await createTask(page, "ログイン基盤の土台");
  await finishEditing(page);
  const baseUrl = page.url();
  const main = page.getByRole("main");
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const field = (name: string) => main.locator(`[data-task-field="${name}"]`);
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const name = dialog.getByRole("textbox", { name: "タスクの名前" });
  const description = dialog.getByRole("textbox", { name: "タスクの説明" });
  const environment = dialog.getByRole("combobox", { name: "タスクの環境" });
  const openDialog = async () => {
    await page
      .getByRole("button", { name: "新しいタスク", exact: true })
      .click();
    await expect(dialog).toBeVisible();
  };
  const openTaskOverview = async (item: Locator) => {
    const group = item.locator(":scope > div.group");
    await group.hover();
    await group.getByRole("button", { name: /の概要を開く$/ }).click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
  };

  // URL を入れて作成すると、ダイアログがすぐ閉じて今の画面に留まり、バックグラウンドで自動入力される
  const countBefore1 = await tree.locator("li[data-task-id]").count();
  await openDialog();
  await name.fill(SLACK_1);
  await expect(dialog.getByRole("button", { name: "作成" })).toBeEnabled();
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(baseUrl);
  await expect(tree.locator("li[data-task-id]")).toHaveCount(countBefore1 + 1);
  const firstId = await tree
    .locator("li[data-task-id]")
    .filter({ hasText: SLACK_1 })
    .or(
      tree
        .locator("li[data-task-id]")
        .filter({ hasText: "ログイン失敗時の 500 エラーを直す" }),
    )
    .first()
    .getAttribute("data-task-id");
  expect(firstId).toBeTruthy();
  const firstItem = tree.locator(`li[data-task-id="${firstId}"]`);
  // バックグラウンドでタイトル・説明・関連リンク・環境が反映される
  await expect(firstItem).toContainText("ログイン失敗時の 500 エラーを直す", {
    timeout: 10_000,
  });
  await openTaskOverview(firstItem);
  await expect(field("description")).toHaveText(
    "パスワードを間違えると 500 エラーになると、Slack で依頼があった。パスワードを間違えたとき、500 ではなくエラーメッセージが表示される状態にする。",
  );
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(2);
  await expect(
    page
      .getByRole("list", { name: "関連リンク" })
      .getByRole("link", { name: /再現手順/ }),
  ).toHaveAttribute("href", "https://example.com/issues/42");
  // 環境も内容に合う「ログイン基盤の土台」に決まっている
  await firstItem.locator(":scope > div.group").hover();
  await firstItem
    .locator(":scope > div.group")
    .getByRole("button", { name: /のメニュー$/ })
    .click();
  await page.getByRole("menuitem", { name: "タスクの設定" }).click();
  const settingsDialog = page.getByRole("dialog", { name: "タスクの設定" });
  await expect(
    settingsDialog
      .getByRole("combobox", { name: "タスクの環境" })
      .locator("option:checked"),
  ).toHaveText("ログイン基盤の土台");
  await settingsDialog.getByRole("button", { name: "閉じる" }).click();

  // 先に自分で入れた説明や、明示的に選んだ環境は、自動入力で上書きしない
  const existingIds = new Set(
    await tree
      .locator("li[data-task-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-task-id"))),
  );
  await openDialog();
  await environment.selectOption({
    label: "新しい環境を作る（起動したディレクトリ）",
  });
  await description.fill("自分で書いた説明");
  await name.fill(SLACK_2);
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(tree.locator("li[data-task-id]")).toHaveCount(
    existingIds.size + 1,
  );
  const secondId = await tree.locator("li[data-task-id]").evaluateAll(
    (els, known) => {
      const set = new Set(known);
      return (
        els
          .map((el) => el.getAttribute("data-task-id"))
          .find((id) => id !== null && !set.has(id)) ?? null
      );
    },
    [...existingIds],
  );
  expect(secondId).toBeTruthy();
  const secondItem = tree.locator(`li[data-task-id="${secondId}"]`);
  await expect(secondItem).toContainText("ログイン失敗時の 500 エラーを直す", {
    timeout: 10_000,
  });
  await openTaskOverview(secondItem);
  await expect(field("description")).toHaveText("自分で書いた説明");

  // 読めないリンクは、作成済みタスクと元の URL を残し、タスク概要で理由を出して手入力できる
  const PRIVATE = "https://private.example.com/x";
  await openDialog();
  await name.fill(PRIVATE);
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(dialog).toHaveCount(0);
  const privateItem = taskItem(page, PRIVATE);
  await expect(privateItem).toBeVisible();
  await openTaskOverview(privateItem);
  await expect(main.locator('[data-url-draft-status="failed"]')).toContainText(
    "リンク先の内容を読み取れませんでした",
    { timeout: 10_000 },
  );
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveAttribute("href", PRIVATE);
});

test("「タスク作成時に作業を開始」がオンなら、タスクを作った直後に推奨アクションの 1 件目を始める（#402・#483・#607）", async ({
  page,
}) => {
  await open(page);
  const general = await openGeneralSettings(page);
  const toggle = general.getByRole("checkbox", {
    name: "タスク作成時に作業を開始",
  });
  // 読み込み中は無効で未チェックに見えるので、読み込んでから初期値を確かめる（#693）
  await expect(toggle).toBeEnabled();
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await general.getByRole("button", { name: "閉じる" }).click();

  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const create = async (taskName: string) => {
    await page
      .getByRole("button", { name: "新しいタスク", exact: true })
      .click();
    await expect(
      dialog.getByRole("textbox", { name: "タスクのゴール" }),
    ).toHaveCount(0);
    await dialog.getByRole("textbox", { name: "タスクの名前" }).fill(taskName);
    await dialog
      .getByRole("combobox", { name: "タスクの環境" })
      .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
    await expect(dialog).toContainText(
      "作成すると推奨アクションを作り、その 1 件目で作業を始めます",
    );
    await dialog.getByRole("button", { name: "作成" }).click();
    await expect(page).toHaveURL(/\/t\/.+/);
  };

  const threads = page.getByRole("region", { name: "最近のスレッド" });
  // 推奨アクションを作り、1 件目の依頼を送った新しいスレッドを作る（#483）
  await create("自動で作成");
  await expect(page.getByRole("heading", { name: "自動で作成" })).toBeVisible();
  await expect(
    threads.getByText(/^推奨アクション: 自動で作成 の残りの作業を洗い出して/),
  ).toHaveCount(1, { timeout: 10_000 });
  // 作った候補は概要の推奨アクションにも出す
  await expect(
    page.getByRole("main").getByRole("region", { name: "推奨アクション" }),
  ).toContainText("自動で作成 の残りの作業を洗い出す", {
    timeout: 10_000,
  });

  // 候補が無ければタスクだけを残し、始められなかった理由を出す
  await create("推奨なしで作成");
  await expect(
    page.getByRole("heading", { name: "推奨なしで作成" }),
  ).toBeVisible();
  await expect(page.getByRole("main")).toContainText(
    "タスクを作成しましたが、推奨アクションで作業を始められませんでした: 推奨アクションの候補がありませんでした",
  );
  await expect(threads).toContainText("まだスレッドがありません。");

  // 後のテストに影響しないよう戻す
  await setStartWorkOnCreate(page, false);
});

test("関連リンクの表示名を空欄で保存すると、あとから AI が表示名を付ける。入力した表示名はそのまま（#400）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "リンクの表示名");
  const links = page.getByRole("list", { name: "関連リンク" });
  const titles = links.locator("[data-link-title]");
  const addLink = async (url: string, label = "") => {
    await page.getByRole("textbox", { name: "URL" }).last().fill(url);
    await page
      .getByRole("textbox", { name: "表示名（任意）" })
      .last()
      .fill(label);
    await page.getByRole("button", { name: "追加", exact: true }).click();
  };

  // 保存した直後は URL を出し、作成中と分かる。ページのタイトルから表示名が付く
  await addLink("https://example.com/design-doc");
  await expect(titles.nth(0)).toHaveText("https://example.com/design-doc");
  await expect(links.getByText("表示名を作成中…")).toBeVisible();
  await expect(titles.nth(0)).toHaveText("認可の設計資料", { timeout: 10_000 });
  await expect(links.getByText("表示名を作成中…")).toHaveCount(0);

  // タイトルが取れなくても、URL から分かれば付ける
  await addLink("https://github.com/mpppk/monet");
  await expect(titles.nth(1)).toHaveText("monet のリポジトリ", {
    timeout: 10_000,
  });

  // 入力した表示名はそのまま
  await addLink("https://example.com/manual", "手で付けた名前");
  await expect(titles.nth(2)).toHaveText("手で付けた名前");

  // 再読み込みしても同じ名前。付けた名前は通常の表示名と同じく編集できる
  await page.reload();
  await expect(titles).toHaveText([
    "認可の設計資料",
    "monet のリポジトリ",
    "手で付けた名前",
  ]);
  await editTask(page);
  await links.getByRole("button", { name: "「認可の設計資料」を編集" }).click();
  await expect(
    links.getByRole("textbox", { name: "表示名（任意）" }),
  ).toHaveValue("認可の設計資料");
});

test("タスクの概要は閲覧モードで開き、「編集」で入力欄を出し、「編集を終了」で保存して閲覧モードに戻る（#375）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const edit = main.getByRole("button", { name: "編集", exact: true });
  const finish = main.getByRole("button", { name: "編集を終了" });
  const progress = page.getByRole("region", { name: "進捗" });
  const field = (name: string) => main.locator(`[data-task-field="${name}"]`);
  const inputs = main.locator("textarea, input, select");

  // 編集モードで項目を入れる（createTask は編集モードにする）
  await createTask(page, "閲覧モードの確認");
  await page
    .getByRole("textbox", { name: "説明", exact: true })
    .fill("認可の仕組みを決める\n対象外: 通知");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "進行中" });
  await page.getByRole("combobox", { name: "優先度" }).selectOption("high");
  await page.getByRole("textbox", { name: "進捗メモ" }).fill("案を 2 つ出した");
  await page
    .getByRole("textbox", { name: "URL" })
    .last()
    .fill("https://example.com/design");
  await page
    .getByRole("textbox", { name: "表示名（任意）" })
    .last()
    .fill("設計資料");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(1);

  // 「編集を終了」で閲覧モード。保存した値を本文・値として読め、入力欄と編集の操作は出ない
  await finish.click();
  await expect(edit).toBeVisible();
  await expect(inputs).toHaveCount(0);
  await expect(field("description")).toHaveText(
    "認可の仕組みを決める\n対象外: 通知",
  );
  await expect(field("status")).toContainText("進行中");
  await expect(field("priority")).toHaveText("高");
  await expect(field("progressNote")).toHaveText("案を 2 つ出した");
  await expect(field("dueDate")).toHaveCount(0);
  await expect(main.getByRole("button", { name: /を編集$/ })).toHaveCount(0);
  await expect(main.getByRole("button", { name: /を削除$/ })).toHaveCount(0);
  // リンク・新しいスレッド・Wiki は閲覧モードでも使える
  await expect(page.getByRole("link", { name: /設計資料/ })).toHaveAttribute(
    "href",
    "https://example.com/design",
  );
  await expect(
    main.getByRole("button", { name: "新しいスレッド", exact: true }),
  ).toBeEnabled();
  await expect(main.getByRole("button", { name: "Wiki を開く" })).toBeVisible();

  // 開き直しても閲覧モード
  await page.reload();
  await expect(edit).toBeVisible();
  await expect(field("progressNote")).toHaveText("案を 2 つ出した");
  await expect(inputs).toHaveCount(0);

  // 保存に失敗したら編集モードのまま、入力と再試行を出す
  await edit.click();
  const note = page.getByRole("textbox", { name: "進捗メモ" });
  await page.route("**/tasks/updateProgress**", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await note.fill("保存に失敗するメモ");
  await finish.click();
  await expect(main.getByRole("alert").first()).toContainText(
    "保存できていない項目があります",
  );
  await expect(finish).toBeVisible();
  await expect(note).toHaveValue("保存に失敗するメモ");
  await expect(progress.getByRole("button", { name: "再試行" })).toBeVisible();
  await page.unroute("**/tasks/updateProgress**");
  await finish.click();
  await expect(edit).toBeVisible();
  await expect(field("progressNote")).toHaveText("保存に失敗するメモ");

  // 関連リンクの入力が残っていれば、閉じずに知らせる。キャンセルして終われる
  await edit.click();
  const url = page.getByRole("textbox", { name: "URL" }).last();
  await url.fill("https://example.com/draft");
  await finish.click();
  await expect(
    page.getByText("関連リンクの入力が保存されていません。"),
  ).toBeVisible();
  await expect(finish).toBeVisible();
  await expect(url).toHaveValue("https://example.com/draft");
  await page
    .getByRole("region", { name: "関連リンク" })
    .getByRole("button", { name: "キャンセル" })
    .click();
  await expect(url).toHaveValue("");
  await finish.click();
  await expect(edit).toBeVisible();

  // 空の任意の項目は、閲覧モードでは省く
  await createTask(page, "まだ空のタスク");
  await finish.click();
  await expect(edit).toBeVisible();
  await expect(main.getByRole("heading", { name: "説明" })).toHaveCount(0);
  await expect(main.getByRole("heading", { name: "関連リンク" })).toHaveCount(
    0,
  );
  await expect(main.getByRole("heading", { name: "タグ" })).toHaveCount(0);
  await expect(field("progressNote")).toHaveCount(0);
  await expect(field("priority")).toHaveCount(0);
  await expect(field("status")).toContainText("未着手");
});

test("タスクの進捗を記録し、一覧で状態ごとに確認できる", async ({ page }) => {
  await open(page);
  const status = page.getByRole("combobox", { name: "状態" });
  const progress = page.getByRole("region", { name: "進捗" });

  await createTask(page, "進捗A");
  await expect(status).toHaveValue("not_started");
  await expect(progress).toContainText("最終更新: —");

  // 状態はすぐ保存、進捗メモは入力が止まったら自動で保存（#301）
  await status.selectOption({ label: "進行中" });
  await expect(progress).not.toContainText("最終更新: —");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("設計と調査を複数のスレッドで進めた");
  // 状態の保存で「保存しました」がすでに出ているので、進捗メモの自動保存が終わったことは
  // サーバで確かめ、その最終更新が画面に出るのを待つ（表示を先に読むと、状態の保存の時刻を読むことがある）
  const taskId = /\/t\/([^/]+)$/.exec(new URL(page.url()).pathname)?.[1];
  let savedAt: string | undefined;
  await expect
    .poll(async () => {
      const res = await page.request.post("/orpc/tasks/list", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: null },
      });
      const tasks = (await res.json()).json as {
        id: string;
        progressNote: string;
        progressUpdatedAt: string | null;
      }[];
      const task = tasks.find((row) => row.id === taskId);
      savedAt = task?.progressUpdatedAt ?? undefined;
      return task?.progressNote;
    })
    .toBe("設計と調査を複数のスレッドで進めた");
  await expectProgressSaved(page);
  const updatedText = `最終更新: ${await page.evaluate(
    (value) => new Date(value ?? "").toLocaleString("ja-JP"),
    savedAt,
  )}`;
  await expect(progress.getByText(/最終更新:/)).toHaveText(updatedText);

  // 別のタスクには反映されない
  await createTask(page, "進捗B");
  await expect(status).toHaveValue("not_started");
  await expect(page.getByRole("textbox", { name: "進捗メモ" })).toHaveValue("");

  // スレッドで会話を続けても、状態と最終更新は変わらない
  await openTask(page, "進捗A");
  await newChat(page);
  await send(page, "進捗の続き");
  await idle(page);
  await openTask(page, "進捗A");
  await expect(status).toHaveValue("in_progress");
  await expect(progress.getByText(/最終更新:/)).toHaveText(updatedText);

  // カンバンで状態ごとの列に並ぶ（#195）
  await openTaskList(page);
  await expect(page).toHaveURL(/\/tasks$/);
  await expect(column(page, "進行中")).toContainText("進捗A");
  await expect(column(page, "未着手")).toContainText("進捗B");

  // カードを別の列にドロップすると保存し、リロードしても移動先に出る
  await expect(async () => {
    await dragCardTo(page, "進捗B", "保留");
    await expect(column(page, "保留")).toContainText("進捗B", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 10_000 });
  await expect(column(page, "未着手")).not.toContainText("進捗B");
  await page.reload();
  await expect(column(page, "保留")).toContainText("進捗B");

  // 完了してもスレッド・Wiki・関連リンクを開け、進行中に戻せる
  await card(page, "進捗A").getByRole("button", { name: "進捗A" }).click();
  await editTask(page);
  await status.selectOption({ label: "完了" });
  await expect(taskRow(page, "進捗A")).toContainText("完了");
  await expect(page.getByRole("heading", { name: "関連リンク" })).toBeVisible();
  await page
    .getByRole("main")
    .getByRole("button", { name: /進捗の続き/ })
    .click();
  await expect(page.getByText("了解: 進捗の続き")).toBeVisible();
  await openWiki(page, "進捗A");
  await openTask(page, "進捗A");
  await status.selectOption({ label: "進行中" });
  await expect(taskRow(page, "進捗A")).not.toContainText("完了");
});

test("タスクをアーカイブして通常の一覧から隠し、アーカイブ済みから閲覧・復元できる（#241）", async ({
  page,
}) => {
  await open(page);
  const status = page.getByRole("combobox", { name: "状態" });
  const notice = page.getByRole("region", { name: "アーカイブ済み" });

  await createTask(page, "整理A");
  await status.selectOption({ label: "保留" });
  await page.getByRole("textbox", { name: "進捗メモ" }).fill("リリースを待つ");
  await expectProgressSaved(page);
  await page
    .getByRole("textbox", { name: "URL" })
    .last()
    .fill("https://example.com/a");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(1);
  await newChat(page);
  await send(page, "アーカイブ前の質問");
  await idle(page);
  const chatUrl = page.url();

  // アーカイブ後も開いていた会話と所属タスクは選択中だけ左ペインに残る（#1052）
  await openTaskMenu(page, "整理A", "アーカイブ");
  await expect(taskRow(page, "整理A")).toBeVisible();
  // 開いていた会話はそのまま読める
  await expect(page.getByText("了解: アーカイブ前の質問")).toBeVisible();
  await openTaskList(page);
  await expect(taskRow(page, "整理A")).toHaveCount(0);
  await expect(card(page, "整理A")).toHaveCount(0);

  // 「アーカイブ済み」から概要と所属スレッドを見返せる。再読み込みしても残る
  await page.getByRole("button", { name: "アーカイブ済み（1）" }).click();
  await expect(page).toHaveURL(/\/tasks\/archived$/);
  await page.reload();
  const item = page.locator("[data-archived-task]");
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("整理A");
  await expect(item).toContainText("保留");
  await expect(item).toContainText("スレッド 1 件");
  await item.getByRole("button", { name: "整理A", exact: true }).click();
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  const taskUrl = page.url();
  await expect(notice).toBeVisible();
  // アーカイブしたタスクも閲覧モードで開く（#375）
  await expect(page.locator('[data-task-field="status"]')).toContainText(
    "保留",
  );
  await expect(page.locator('[data-task-field="progressNote"]')).toHaveText(
    "リリースを待つ",
  );
  await editTask(page);
  await expect(status).toHaveValue("on_hold");
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(1);
  await page
    .getByRole("main")
    .getByRole("button", { name: /アーカイブ前の質問/ })
    .click();
  await expect(page.getByText("了解: アーカイブ前の質問")).toBeVisible();

  // スレッドへの直接のリンクからも開ける
  await page.goto(chatUrl);
  await expect(page.getByText("了解: アーカイブ前の質問")).toBeVisible();
  await expect(taskRow(page, "整理A")).toBeVisible();

  // 復元すると、元の状態・環境で通常の一覧に戻る
  await page.goto(taskUrl);
  await notice.getByRole("button", { name: "復元" }).click();
  await expect(notice).toHaveCount(0);
  await expect(taskRow(page, "整理A")).toBeVisible();
  await editTask(page);
  await expect(status).toHaveValue("on_hold");
  await expect(page.getByRole("textbox", { name: "進捗メモ" })).toHaveValue(
    "リリースを待つ",
  );
  await expect(taskItem(page, "整理A")).toContainText("アーカイブ前の質問");
  await page.reload();
  await expect(taskRow(page, "整理A")).toBeVisible();
  await openTaskList(page);
  await expect(column(page, "保留")).toContainText("整理A");
  await expect(
    page.getByRole("button", { name: "アーカイブ済み（0）" }),
  ).toBeVisible();

  // アーカイブ済みの一覧からも復元できる
  await openTaskMenu(page, "整理A", "アーカイブ");
  await page.getByRole("button", { name: "アーカイブ済み（1）" }).click();
  await page.getByRole("button", { name: "「整理A」を復元" }).click();
  await expect(page.locator("[data-archived-task]")).toHaveCount(0);
  await expect(taskRow(page, "整理A")).toBeVisible();
});

test("タスクの説明を自動保存し、開き直しても改行を保持する（#324）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "公開手順の整理");
  const description = page.getByRole("textbox", { name: "説明", exact: true });
  const saved = page
    .getByRole("main")
    .getByText("保存しました", { exact: true });
  await expect(description).toHaveValue("");

  const original =
    "公開前にステージングで確認する。\n\n対象: タスク画面とカンバン";
  await description.fill(original);
  await expect(saved).toBeVisible();
  await page.reload();
  await editTask(page);
  await expect(description).toHaveValue(original);

  const edited = `${original}\n対象外: 通知の送信`;
  await description.fill(edited);
  await expect(saved).toBeVisible();
  await page.reload();
  await editTask(page);
  await expect(description).toHaveValue(edited);

  await description.fill("");
  await expect(saved).toBeVisible();
  await page.reload();
  await editTask(page);
  await expect(description).toHaveValue("");
});

test("優先度を自動保存し、カンバンで状態を変更しても保持する（#316）", async ({
  page,
}) => {
  await open(page);
  const name = "リリース確認";
  await createTask(page, name);
  const priority = page.getByRole("combobox", { name: "優先度" });
  await expect(priority).toHaveValue("");
  await priority.selectOption("high");
  await expectProgressSaved(page);

  await openTaskList(page);
  await expect(card(page, name)).toContainText("優先度: 高");
  await dragCardTo(page, name, "進行中");
  await expect(column(page, "進行中")).toContainText(name);
  await page.reload();
  await expect(column(page, "進行中")).toContainText("優先度: 高");

  await card(page, name).getByRole("button", { name, exact: true }).click();
  await editTask(page);
  await expect(priority).toHaveValue("high");
  await priority.selectOption("low");
  await expectProgressSaved(page);
  await openTaskList(page);
  await expect(card(page, name)).toContainText("優先度: 低");

  await card(page, name).getByRole("button", { name, exact: true }).click();
  await editTask(page);
  await priority.selectOption("");
  await expectProgressSaved(page);
  await openTaskList(page);
  await expect(card(page, name)).not.toContainText("優先度");
});

test("カンバンの保存に失敗したら元の列に戻し、左パネルは進捗で絞り込める（#195）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "カンバンA");
  await page.getByRole("combobox", { name: "状態" }).selectOption({
    label: "進行中",
  });
  await expect(page.getByRole("region", { name: "進捗" })).not.toContainText(
    "最終更新: —",
  );
  await createTask(page, "カンバンB");
  await page.getByRole("combobox", { name: "状態" }).selectOption({
    label: "保留",
  });
  await expect(page.getByRole("region", { name: "進捗" })).not.toContainText(
    "最終更新: —",
  );
  await createTask(page, "カンバンC");

  // 保存に失敗すると元の列に戻り、失敗が分かる
  await openTaskList(page);
  await page.route("**/tasks/updateProgress**", (route) =>
    route.fulfill({ status: 500, body: "{}" }),
  );
  await expect(async () => {
    await dragCardTo(page, "カンバンC", "完了");
    await expect(page.getByRole("alert")).toContainText(
      "「カンバンC」を「完了」にできませんでした",
      { timeout: 1_000 },
    );
  }).toPass({ timeout: 10_000 });
  await expect(column(page, "未着手")).toContainText("カンバンC");
  await expect(column(page, "完了")).not.toContainText("カンバンC");
  await page.unroute("**/tasks/updateProgress**");

  // カードには状態のドロップダウンを出さない（#317）
  await expect(card(page, "カンバンC").getByRole("combobox")).toHaveCount(0);
  await expect(page.locator("[data-task-card] select")).toHaveCount(0);

  // ドラッグ＆ドロップで移すと保存し、再読み込みしても移動先の列に出る
  // （失敗の通知が消えるなどして列がずれると、ドロップが外れることがあるのでやり直す）
  await expect(async () => {
    await dragCardTo(page, "カンバンA", "保留");
    await expect(column(page, "保留")).toContainText("カンバンA", {
      timeout: 1_000,
    });
  }).toPass({ timeout: 10_000 });
  await page.reload();
  await expect(column(page, "保留")).toContainText("カンバンA");
  await expect(column(page, "進行中")).not.toContainText("カンバンA");

  // キーボードでは、カードからタスクの概要を開き、そこの「状態」で変える。カンバンと左パネルにも反映する
  const changeStatusFromCard = async (label: string) => {
    await card(page, "カンバンC")
      .getByRole("button", { name: "カンバンC", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
    // 概要は閲覧モードで開くので、「編集」で状態を変える（#375）
    await editTask(page);
    await page
      .getByRole("combobox", { name: "状態", exact: true })
      .selectOption({ label });
    await expectProgressSaved(page);
    await openTaskList(page);
    await expect(column(page, label)).toContainText("カンバンC");
  };
  await changeStatusFromCard("進行中");

  // 左パネルの「フィルタ」から、「進行中」か「保留」のタスクだけを出す（#208、#256）
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await expect(filter).toHaveCount(0);
  await openFilterForm(page);
  await filter
    .getByRole("combobox", { name: "条件の組み合わせ" })
    .selectOption("or");
  await addFilterRule(filter, "タスクの進捗", "進行中");
  await addFilterRule(filter, "タスクの進捗", "保留");
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: タスクの進捗 = 進行中 または タスクの進捗 = 保留）",
  );
  // Escape で閉じる
  await page.keyboard.press("Escape");
  await expect(filter).toHaveCount(0);
  await expect(filterButton).toBeFocused();
  await expect(taskRow(page, "カンバンA")).toBeVisible();
  await expect(taskRow(page, "カンバンB")).toBeVisible();
  await expect(taskRow(page, "カンバンC")).toBeVisible();
  // 状態を変えると、表示対象も変わる
  await changeStatusFromCard("完了");
  await expect(taskRow(page, "カンバンC")).toHaveCount(0);
  // カンバンは全状態の列を出す
  await expect(column(page, "完了")).toContainText("カンバンC");
  // フラット表示でも効く。リロードしても保つ
  await setGrouping(page, "まとめない");
  await expect.poll(() => currentGrouping(page)).toBe("none");
  await page.reload();
  await expect(taskRow(page, "カンバンA")).toBeVisible();
  await expect(taskRow(page, "カンバンC")).toHaveCount(0);
  // 「条件と表示の設定をリセット」で全件に戻る（まとめ方も環境ごとに戻る。#537）
  await openFilterForm(page);
  await filter
    .getByRole("button", { name: "条件と表示の設定をリセット" })
    .click();
  await expect(filterButton).toHaveAccessibleName("フィルタ");
  await expect(taskRow(page, "カンバンC")).toBeVisible();
  // パネルの外を押すと閉じる
  await expect(filter).toBeVisible();
  await column(page, "完了").click({ position: { x: 4, y: 4 } });
  await expect(filter).toHaveCount(0);
});

test("タスク概要の閲覧モードのまま、状態のバッジから状態を変え、スヌーズを設定・変更・解除できる（#393）", async ({
  page,
}) => {
  const main = page.getByRole("main");
  const field = (name: string) => main.locator(`[data-task-field="${name}"]`);
  const inputs = main.locator("textarea, input, select");
  const badge = main.getByRole("button", { name: /^状態: / });
  const snooze = main.getByRole("region", { name: "スヌーズ" });

  await open(page);
  await createTask(page, "閲覧モードの状態");
  await finishEditing(page);
  // 操作を開いていなければ、状態のバッジと「スヌーズ」だけを出す
  await expect(badge).toHaveAccessibleName("状態: 未着手（押して変更）");
  await expect(snooze.getByRole("button", { name: "スヌーズ" })).toBeVisible();
  await expect(inputs).toHaveCount(0);
  await expect(main.getByRole("menu")).toHaveCount(0);
  // 「スヌーズ」は状態のバッジの右に並べる
  const badgeBox = await badge.boundingBox();
  const snoozeBox = await snooze
    .getByRole("button", { name: "スヌーズ" })
    .boundingBox();
  expect(snoozeBox?.x).toBeGreaterThan(
    (badgeBox?.x ?? 0) + (badgeBox?.width ?? 0),
  );
  expect(
    Math.abs(
      (snoozeBox?.y ?? 0) +
        (snoozeBox?.height ?? 0) / 2 -
        ((badgeBox?.y ?? 0) + (badgeBox?.height ?? 0) / 2),
    ),
  ).toBeLessThan(4);

  // バッジを押すと変更先を選べる。今の状態は選べない
  await badge.click();
  const menu = main.getByRole("menu", { name: "状態を変更" });
  await expect(menu.getByRole("menuitem")).toHaveCount(5);
  await expect(menu.getByRole("menuitem", { name: "未着手" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await menu.getByRole("menuitem", { name: "進行中" }).click();
  await expect(menu).toHaveCount(0);
  await expect(field("status")).toContainText("進行中");
  await expect(main.getByRole("button", { name: "編集を終了" })).toHaveCount(0);
  // 開き直しても保存されていて、カンバンにも反映される
  await page.reload();
  await expect(field("status")).toContainText("進行中");
  await openTaskList(page);
  await expect(column(page, "進行中")).toContainText("閲覧モードの状態");
  await page.goBack();

  // スヌーズを押したときだけ入力欄を出す。保存すると保留にして、終了日時と変更先を出す
  await snooze.getByRole("button", { name: "スヌーズ" }).click();
  await expect(inputs).toHaveCount(2);
  await snooze.getByLabel("終了日時").fill("2099-01-02T09:30");
  await snooze.getByLabel("終了後の状態").selectOption({ label: "進行中" });
  await snooze.getByRole("button", { name: "スヌーズを保存" }).click();
  await expect(inputs).toHaveCount(0);
  await expect(snooze).toContainText("2099/1/2 9:30:00 に「進行中」へ変更");
  await expect(field("status")).toContainText("保留");

  // 予約の変更
  await snooze.getByRole("button", { name: "スヌーズを変更" }).click();
  await expect(snooze.getByLabel("終了日時")).toHaveValue("2099-01-02T09:30");
  await snooze.getByLabel("終了後の状態").selectOption({ label: "未着手" });
  await snooze.getByRole("button", { name: "スヌーズを保存" }).click();
  await expect(snooze).toContainText("2099/1/2 9:30:00 に「未着手」へ変更");

  // 解除
  await snooze.getByRole("button", { name: "スヌーズを解除" }).click();
  await expect(snooze).not.toContainText("へ変更");
  await expect(snooze.getByRole("button", { name: "スヌーズ" })).toBeVisible();
  await expect(main.getByRole("button", { name: "編集を終了" })).toHaveCount(0);
});

test("タスクの開始日時を設定・解除でき、開始日時の順に並べて時刻を出し、「今日」で絞り込み、スヌーズの選択肢に使える（#443）", async ({
  page,
}) => {
  const main = page.getByRole("main");
  const field = (name: string) => main.locator(`[data-task-field="${name}"]`);
  const startInput = main.getByLabel("開始日時");
  const snooze = main.getByRole("region", { name: "スヌーズ" });
  const suffix = Date.now();
  const early = `開始日時・今日の朝-${suffix}`;
  const late = `開始日時・今日の夜-${suffix}`;
  const later = `開始日時・あさって-${suffix}`;
  const none = `開始日時・なし-${suffix}`;
  /** ブラウザのタイムゾーンで、今日から days 日後の hh:mm（入力欄の値）。 */
  const localValue = (days: number, hours: number, minutes: number) =>
    page.evaluate(
      ([d, h, m]) => {
        const now = new Date();
        const date = new Date(
          now.getFullYear(),
          now.getMonth(),
          now.getDate() + d,
          h,
          m,
        );
        return new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
          .toISOString()
          .slice(0, 16);
      },
      [days, hours, minutes] as const,
    );
  const setStartAt = async (name: string, value: string) => {
    await taskRow(page, name).getByText(name).click();
    await editTask(page);
    await startInput.fill(value);
    await expect(main.locator('[data-save-state="saved"]')).toBeVisible();
    await finishEditing(page);
  };

  await open(page);
  // 既存のタスク（作ったばかりのタスク）は開始日時なし
  await createTask(page, none);
  await expect(startInput).toHaveValue("");
  await finishEditing(page);
  await expect(field("startAt")).toHaveCount(0);

  await createTask(page, late);
  await finishEditing(page);
  await createTask(page, later);
  await finishEditing(page);
  await createTask(page, early);
  await finishEditing(page);

  // 設定すると閲覧モードに曜日付きで出て、再読み込みしても残る
  const lateValue = await localValue(0, 23, 30);
  await setStartAt(late, lateValue);
  await expect(field("startAt")).toContainText(/（.）23:30$/);
  await page.reload();
  await expect(field("startAt")).toContainText(/（.）23:30$/);
  await editTask(page);
  await expect(startInput).toHaveValue(lateValue);
  // 変更・解除
  await startInput.fill(await localValue(0, 22, 0));
  await expect(main.locator('[data-save-state="saved"]')).toBeVisible();
  await main.getByRole("button", { name: "開始日時を解除" }).click();
  await expect(startInput).toHaveValue("");
  await finishEditing(page);
  await expect(field("startAt")).toHaveCount(0);
  await setStartAt(late, lateValue);
  await setStartAt(early, await localValue(0, 0, 1));
  await setStartAt(later, await localValue(2, 10, 0));

  // 開始日時・早い順、開始日時 = 今日 で、今日のタスクだけを時刻順に出す
  await openTaskList(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await openFilterForm(page);
  // タスクは環境ごとに作っているので、まとめずに並べる
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "まとめない" });
  await filter
    .getByRole("combobox", { name: "並び順" })
    .selectOption({ label: "開始日時・早い順" });
  const tree = sidebarTree(page);
  const ours = tree
    .locator("li[data-task-id]")
    .filter({ hasText: `-${suffix}` });
  await expect(ours).toHaveCount(4);
  // 開始日時の無いタスクは後ろ。開始時刻を名前の前に出す
  await expect(ours.nth(0)).toContainText(early);
  await expect(ours.nth(0).locator("[data-task-start]")).toHaveText("00:01");
  await expect(ours.nth(1)).toContainText(late);
  await expect(ours.nth(1).locator("[data-task-start]")).toHaveText("23:30");
  await expect(ours.nth(2)).toContainText(later);
  await expect(ours.nth(2).locator("[data-task-start]")).toHaveText(
    /^\d+\/\d+ 10:00$/,
  );
  await expect(ours.nth(3)).toContainText(none);
  await expect(ours.nth(3).locator("[data-task-start]")).toHaveCount(0);
  await filter
    .getByRole("combobox", { name: "並び順" })
    .selectOption({ label: "開始日時・遅い順" });
  await expect(ours.nth(0)).toContainText(later);
  await expect(ours.nth(3)).toContainText(none);
  await filter
    .getByRole("combobox", { name: "並び順" })
    .selectOption({ label: "開始日時・早い順" });
  await addFilterRule(filter, "開始日時", "今日");
  await expect(filter).toContainText("開始日時 = 今日");
  await expect(ours).toHaveCount(2);
  await expect(ours.nth(0)).toContainText(early);
  await expect(ours.nth(1)).toContainText(late);
  // 名前を付けて保存しても「今日」のまま残る
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill(`今日の予定-${suffix}`);
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await page.keyboard.press("Escape");
  await waitForSavedFilter(page, `今日の予定-${suffix}`);
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(ours).toHaveCount(2);
  const stored = JSON.stringify(await storedFilter(page));
  expect(stored).toContain('"field":"startAt"');
  expect(stored).toContain('"value":"today"');
  await openFilterForm(page);
  await filter
    .getByRole("button", { name: "条件と表示の設定をリセット" })
    .click();
  await page.keyboard.press("Escape");

  // スヌーズ: 開始日時から 1 時間前・3 時間前・前日を選べる
  await taskRow(page, later).getByText(later).click();
  await snooze.getByRole("button", { name: "スヌーズ" }).click();
  const threeHours = snooze.getByRole("button", {
    name: /^開始日時の 3 時間前/,
  });
  await threeHours.click();
  await expect(threeHours).toHaveAttribute("aria-pressed", "true");
  await expect(snooze.getByLabel("終了日時")).toHaveValue(
    await localValue(2, 7, 0),
  );
  await snooze.getByRole("button", { name: /^開始日時の 1 時間前/ }).click();
  await expect(snooze.getByLabel("終了日時")).toHaveValue(
    await localValue(2, 9, 0),
  );
  await snooze.getByRole("button", { name: /^開始日時の前日/ }).click();
  await expect(snooze.getByLabel("終了日時")).toHaveValue(
    await localValue(1, 10, 0),
  );
  await snooze.getByRole("button", { name: "スヌーズを保存" }).click();
  await expect(snooze).toContainText("10:00:00 に「未着手」へ変更");
  await expect(field("status")).toContainText("保留");

  // 過ぎた日時になる選択肢は選べない
  await taskRow(page, early).getByText(early).click();
  await snooze.getByRole("button", { name: "スヌーズ" }).click();
  for (const name of [
    /^開始日時の 1 時間前/,
    /^開始日時の 3 時間前/,
    /^開始日時の前日/,
  ]) {
    await expect(snooze.getByRole("button", { name })).toBeDisabled();
  }
  await snooze.getByRole("button", { name: "キャンセル" }).click();

  // 開始日時の無いタスクには出さない
  await taskRow(page, none).getByText(none).click();
  await snooze.getByRole("button", { name: "スヌーズ" }).click();
  await expect(snooze.getByLabel("終了日時")).toBeVisible();
  await expect(snooze.getByRole("button", { name: /^開始日時の/ })).toHaveCount(
    0,
  );
});

test("スヌーズを開くと、タスクに書いてある日時を終了日時の候補に出し、選ぶと欄に入って保存できる（#445）", async ({
  page,
}) => {
  const main = page.getByRole("main");
  const snooze = main.getByRole("region", { name: "スヌーズ" });
  const suggested = snooze.getByRole("group", {
    name: "タスクから読み取った日時",
  });
  const field = (name: string) => main.locator(`[data-task-field="${name}"]`);
  // 8 日後の日付（ローカル時刻）を「M/D（曜）」で書く。年は書かない
  const { label, start, end, shown, today } = await page.evaluate(() => {
    const now = new Date();
    const day = new Date();
    day.setDate(day.getDate() + 8);
    const pad = (n: number) => String(n).padStart(2, "0");
    const weekday = "日月火水木金土"[day.getDay()];
    const md = `${day.getMonth() + 1}/${day.getDate()}`;
    const ymd = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
    const sameYear = day.getFullYear() === new Date().getFullYear();
    return {
      label: `${md}（${weekday}）`,
      start: `${ymd}T13:00`,
      end: `${ymd}T14:00`,
      shown: `${sameYear ? "" : `${day.getFullYear()}/`}${md}（${weekday}）13:00`,
      today: `${now.getMonth() + 1}/${now.getDate()}`,
    };
  });

  await open(page);
  await createTask(page, "最終面接の評価を入力");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill(`最終面接は${label}13:00〜14:00`);
  await finishEditing(page);

  // 開くと、時間帯の開始と終了が、もとになった記述と一緒に候補に出る
  await snooze.getByRole("button", { name: "スヌーズ" }).click();
  await expect(suggested.getByRole("button")).toHaveCount(2, {
    timeout: 10_000,
  });
  const first = suggested.getByRole("button").first();
  await expect(first).toContainText(shown);
  await expect(first).toContainText(`最終面接は${label}13:00〜14:00`);
  await expect(suggested.getByRole("button").nth(1)).toContainText("14:00");

  // 選ぶと終了日時の欄に入るだけで、保存するまでスヌーズしない
  await suggested.getByRole("button").nth(1).click();
  await expect(snooze.getByLabel("終了日時")).toHaveValue(end);
  await expect(suggested.getByRole("button").nth(1)).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(field("status")).not.toContainText("保留");
  await first.click();
  await expect(snooze.getByLabel("終了日時")).toHaveValue(start);
  await snooze.getByRole("button", { name: "スヌーズを保存" }).click();
  await expect(snooze).toContainText("13:00:00 に「未着手」へ変更");
  await expect(field("status")).toContainText("保留");

  // 開き直すと、前に作った候補をそのまま出す（読み取り中にしない）
  await snooze.getByRole("button", { name: "スヌーズを変更" }).click();
  await expect(suggested.getByRole("button")).toHaveCount(2);
  await expect(snooze).not.toContainText("読み取っています");
  await snooze.getByRole("button", { name: "キャンセル" }).click();

  // 日時の記述が無いタスク・過ぎた日時しか無いタスクには候補を出さず、手で入力できる
  for (const [name, note] of [
    ["日時なしのタスク", "まだ何も決まっていない"],
    ["過ぎた日時のタスク", `朝会 ${today} 0:00〜0:01 は終わった`],
  ] as const) {
    await createTask(page, name);
    await page.getByRole("textbox", { name: "進捗メモ" }).fill(note);
    await finishEditing(page);
    await snooze.getByRole("button", { name: "スヌーズ" }).click();
    await expect(snooze.getByLabel("終了日時")).toBeVisible();
    await page.waitForTimeout(1500);
    await expect(suggested).toHaveCount(0);
    await expect(snooze).not.toContainText("読み取っています");
    await snooze.getByLabel("終了日時").fill("2099-01-02T09:30");
    await snooze.getByRole("button", { name: "スヌーズを保存" }).click();
    await expect(snooze).toContainText("2099/1/2 9:30:00 に「未着手」へ変更");
  }
});

test("回答から分岐し、同じスレッドの中で会話を切り替えて続けられる", async ({
  page,
}) => {
  await open(page);
  const list = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("main");
  const branchSelect = branchMenu(page);
  const branchButtons = main.getByRole("button", {
    name: "ここから分岐",
    exact: true,
  });

  await newChat(page);
  await send(page, "分岐の設計案は？");
  await idle(page);
  await send(page, "同期で進めて");
  await idle(page);

  // 取り消すと元の表示に戻り、新しい会話は作られない
  await main.getByRole("button", { name: "回答を開く" }).click();
  await branchButtons.first().click();
  await expect(main.getByText("この回答の続きとして分岐します")).toBeVisible();
  await expect(main.getByText("了解: 同期で進めて")).toHaveCount(0);
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(main.getByText("了解: 同期で進めて")).toBeVisible();
  await expect(branchSelect.trigger).toHaveCount(0);

  // 最初の回答から分岐する
  const rootUrl = page.url();
  await branchButtons.first().click();
  await send(page, "非同期だと？");
  await expect(main.getByText("了解: 非同期だと？")).toBeVisible();
  await idle(page);
  expect(page.url()).not.toBe(rootUrl);
  await expect(main.getByText("了解: 分岐の設計案は？")).toBeHidden();
  await expect(main.getByText("了解: 同期で進めて")).toHaveCount(0);
  await expect(main.getByText(/から引き継いだ履歴/)).toBeVisible();
  await branchSelect.expectLabels([
    "元の会話",
    "非同期だと？（元の会話 から分岐）",
  ]);
  await branchSelect.open();
  // 補足の説明文は出さない（#288）
  await expect(
    branchSelect.popup.getByText(
      "ファイルへの変更はスレッド内のすべての会話で共有",
    ),
  ).toHaveCount(0);
  await branchSelect.close();
  // サイドバーの会話は 1 つのまま
  await expect(
    list.locator("li:not(:has(li))").filter({ hasText: "分岐の設計案は？" }),
  ).toHaveCount(1);

  // 元の会話に切り替えて続ける
  await branchSelect.select("元の会話");
  await expect(main.getByText("了解: 同期で進めて")).toBeVisible();
  await send(page, "元の続き");
  await expect(main.getByText("了解: 元の続き")).toBeVisible();
  await idle(page);

  // 分岐した会話に戻って続ける
  await branchSelect.select("非同期だと？（元の会話 から分岐）");
  await expect(main.getByText("了解: 非同期だと？")).toBeVisible();
  await send(page, "分岐の続き");
  await expect(main.getByText("了解: 分岐の続き")).toBeVisible();
  await idle(page);
  await expect(main.getByText("了解: 元の続き")).toHaveCount(0);

  // 分岐した会話からさらに分岐する
  await main.getByRole("button", { name: "回答を開く" }).nth(1).click();
  await branchButtons.first().click();
  await send(page, "さらに分岐");
  await expect(main.getByText("了解: さらに分岐")).toBeVisible();
  await idle(page);
  await branchSelect.expectCount(3);
  await expect(
    list.locator("li:not(:has(li))").filter({ hasText: "分岐の設計案は？" }),
  ).toHaveCount(1);

  // 元の会話を編集しても、分岐した会話の履歴は残る
  await branchSelect.select("元の会話");
  await main.getByText("分岐の設計案は？").first().hover();
  await main.getByRole("button", { name: "この発話を編集" }).first().click();
  await page
    .getByRole("textbox", { name: "発話を編集" })
    .fill("書き直した質問");
  await page.getByRole("button", { name: "送信", exact: true }).first().click();
  await expect(main.getByText("了解: 書き直した質問")).toBeVisible();
  await idle(page);
  await branchSelect.select("非同期だと？（元の会話 から分岐）");
  await expect(main.getByText("了解: 分岐の設計案は？")).toBeHidden();
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await expect(main.getByText("了解: 分岐の設計案は？")).toBeVisible();
  await expect(main.getByText("了解: 分岐の続き")).toBeVisible();

  // リロードしても、最後に選んだ会話が開く。サイドバーから開いても同じ
  await page.reload();
  await expect(branchSelect.trigger).toBeVisible();
  await branchSelect.expectCurrent("非同期だと？（元の会話 から分岐）");
  await newChat(page);
  await list
    .locator("li:not(:has(li))")
    .filter({ hasText: "分岐の設計案は？" })
    .click();
  await branchSelect.expectCurrent("非同期だと？（元の会話 から分岐）");
});

/** 最後の回答の最初の段落を選択する（マウス・タッチ・キーボードでの選択の代わり）。 */
const selectAnswerParagraph = async (answer: Locator) => {
  const paragraph = answer.locator("p").first();
  await paragraph.scrollIntoViewIfNeeded();
  await paragraph.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
};

const selectLastAnswerParagraph = (page: Page) =>
  selectAnswerParagraph(page.locator("[data-assistant-message]").last());

/**
 * 狭い画面で、カラムが 1 列だけ画面の幅いっぱいに見えていて、メインは左にスクロールして見えないこと（#248）。
 */
const expectOnlyColumn = async (page: Page, column: Locator, main: Locator) => {
  const stack = page.locator("[data-column-stack]").first();
  const box = await stack.boundingBox();
  await expect
    .poll(async () => Math.round((await column.boundingBox())?.x ?? -1))
    .toBe(Math.round(box?.x ?? 0));
  expect(Math.round((await column.boundingBox())?.width ?? 0)).toBe(
    Math.round(box?.width ?? 0),
  );
  expect(
    await main.evaluate((element) => element.getBoundingClientRect().right),
  ).toBeLessThanOrEqual(Math.ceil(box?.x ?? 0));
};

/**
 * 「ここから分岐」で新しい分岐を作り始める（#242）。その回答から分岐した会話があれば
 * メニューが開くので、「新しい分岐を作成」を選ぶ。
 */
const startBranch = async (page: Page, button: Locator) => {
  const hasMenu = (await button.getAttribute("aria-haspopup")) === "dialog";
  await button.click();
  if (hasMenu) {
    await page
      .getByRole("dialog", { name: "ここから分岐" })
      .getByRole("button", { name: /新しい分岐を作成$/ })
      .first()
      .click();
  }
};

test("分岐点の回答から、そこで分岐した会話を開け、引き継いだ履歴の区切りから分岐元に戻れる（#235）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const branches = branchMenu(page);
  // 分岐した会話のある回答の「ここから分岐」はメニューを開く（アイコンだけ。#266）
  const forkButton = main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .and(main.locator('[data-fork-count]:not([data-fork-count="0"])'));
  const forkPopup = page.getByRole("dialog", {
    name: "ここから分岐",
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });

  await newChat(page);
  await send(page, "分岐点の設計案は？");
  await idle(page);
  await send(page, "そのまま進めて");
  await idle(page);
  // 分岐が無いうちは出さない
  await expect(forkButton).toHaveCount(0);

  // 最初の回答から分岐する
  await main.getByRole("button", { name: "回答を開く" }).click();
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await send(page, "別案だと？");
  await idle(page);
  await expect(branches.trigger).toContainText("別案だと？");

  // 引き継いだ履歴の区切りから、分岐元に戻れる
  await main.getByRole("button", { name: "元の会話", exact: true }).click();
  await expect(branches.trigger).toContainText("元の会話");
  await expect(main.getByText("了解: そのまま進めて")).toBeVisible();

  // 分岐点の回答（閉じていても）から、そこで分岐した会話が分かり、開ける
  await expect(forkButton).toHaveCount(1);
  await expect(forkButton).toHaveAttribute("data-fork-count", "1");
  // 分岐の数をアイコンの隣に出す（#287）
  await expect(forkButton).toHaveText("1");
  await forkButton.click();
  await expect(
    forkPopup.getByRole("button", { name: "別案だと？（元の会話 から分岐）" }),
  ).toBeVisible();
  // 行の右端の「>」から、サイドで開く（#1248）
  const openSide = forkPopup.getByRole("button", {
    name: "「別案だと？」をサイドで開く",
  });
  await expect(
    forkPopup.getByRole("listitem").getByRole("button").last(),
  ).toHaveAccessibleName("「別案だと？」をサイドで開く");
  await openSide.hover();
  await expect(page.getByRole("tooltip")).toHaveText("サイドチャットで開く");
  await openSide.click();
  await expect(side.getByText("了解: 別案だと？")).toBeVisible();
  await expect(branches.trigger).toContainText("元の会話");
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // メインで開く
  await forkButton.click();
  await forkPopup
    .getByRole("button", { name: "別案だと？（元の会話 から分岐）" })
    .click();
  await expect(branches.trigger).toContainText("別案だと？");
  await expect(forkPopup).toHaveCount(0);
});

test("「ここから分岐」で新しい分岐を作り、分岐があればメニューから既存の分岐を開くか新しく作れる（#242）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const branches = branchMenu(page);
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const notice = main.getByText("この回答の続きとして分岐します。");
  const origin = main.getByTestId("branch-origin");
  const lastAnswer = main.locator("[data-assistant-message]").last();
  const forkPopup = page.getByRole("dialog", {
    name: "ここから分岐",
  });

  await newChat(page);
  await send(page, "起点の質問");
  await idle(page);
  await send(page, "末尾の質問");
  await idle(page);
  // HEAD のバッジは出さない（#270）
  const headBadge = main.getByText("HEAD", { exact: true });
  await expect(headBadge).toHaveCount(0);

  // 閉じた回答の「ここから分岐」から、新しい分岐を作り始め、入力欄に移る。起点が分かる（#272, #287）
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await expect(notice).toBeVisible();
  await expect(origin).toContainText("了解: 起点の質問");
  await expect(mainInput).toBeFocused();
  await expect(main.getByText("了解: 末尾の質問")).toHaveCount(0);
  await expect(main.locator("[data-branch-origin]")).toHaveCount(1);
  await expect(headBadge).toHaveCount(0);
  // 送信前に取り消すと、元の会話に戻る
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(notice).toHaveCount(0);
  await expect(main.getByText("了解: 末尾の質問")).toBeVisible();
  await expect(branches.trigger).toHaveCount(0);

  // 会話の末尾の回答からも、メニューから新しい分岐を作れる（#287）
  await startBranch(
    page,
    lastAnswer.getByRole("button", { name: "ここから分岐" }),
  );
  await expect(notice).toBeVisible();
  await expect(origin).toContainText("了解: 末尾の質問");
  await expect(main.locator("[data-branch-origin]")).toHaveCount(1);
  await expect(mainInput).toBeFocused();
  await send(page, "末尾から分岐");
  await expect(main.getByText("了解: 末尾から分岐")).toBeVisible();
  await idle(page);
  await branches.expectLabels([
    "元の会話",
    "末尾から分岐（元の会話 から分岐）",
  ]);

  // 分岐があれば、メニューから既存の分岐を開くか、新しい分岐を作るかを選べる
  await branches.select("元の会話");
  const forkButton = lastAnswer.getByRole("button", { name: "ここから分岐" });
  await expect(forkButton).toHaveAttribute("data-fork-count", "1");
  await forkButton.click();
  await expect(
    forkPopup.getByRole("button", {
      name: "末尾から分岐（元の会話 から分岐）",
    }),
  ).toBeVisible();
  await forkPopup.getByRole("button", { name: "新しい分岐を作成" }).click();
  await expect(forkPopup).toHaveCount(0);
  await expect(notice).toBeVisible();
  await expect(origin).toContainText("了解: 末尾の質問");
  await expect(mainInput).toBeFocused();
  await send(page, "末尾から二つ目");
  await expect(main.getByText("了解: 末尾から二つ目")).toBeVisible();
  await idle(page);
  await branches.expectCount(3);

  // 同じメニューから既存の分岐をメインで開ける
  await branches.select("元の会話");
  await expect(forkButton).toHaveAttribute("data-fork-count", "2");
  await forkButton.click();
  await forkPopup
    .getByRole("button", { name: "末尾から分岐（元の会話 から分岐）" })
    .click();
  await expect(branches.trigger).toContainText("末尾から分岐");
  await expect(main.getByText("了解: 末尾から分岐")).toBeVisible();
});

test("回答の選択範囲を引用して質問すると、引用付きの会話ができる", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  const ask = popup.getByRole("button", { name: "質問", exact: true });

  // 用語ページのあるタスクで、用語の説明と選択による質問を使い分ける
  await createTask(page, "引用の検証");
  await openWiki(page, "引用の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("方式B");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("非同期で処理する方式。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await openTask(page, "引用の検証");
  await newChat(page);
  await send(page, "方式A と 方式B の比較");
  await idle(page);
  const chatUrl = page.url();
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await mainInput.fill("メインの続き");
  // 末尾の回答からも新しい分岐を作り始められる（#242）。取り消すとこの会話に戻り、入力は残る
  await startBranch(page, main.getByRole("button", { name: "ここから分岐" }));
  await expect(
    main.getByText("この回答の続きとして分岐します。"),
  ).toBeVisible();
  await expect(mainInput).toBeFocused();
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(main.getByText("この回答の続きとして分岐します。")).toHaveCount(
    0,
  );
  await expect(mainInput).toHaveValue("メインの続き");
  await expect(ask).toHaveCount(0);

  // 用語はクリックで右側のペインに開く（選択してもペインは開かない）
  const term = main.locator("button[data-wiki-term]").last();
  const wikiPane = page.getByRole("complementary", { name: "ノート" });
  await term.click();
  await expect(wikiPane).toContainText("非同期で処理する方式。");
  await page.keyboard.press("Escape");
  await expect(wikiPane).toHaveCount(0);
  await mainInput.hover();
  await expect(page.getByRole("dialog", { name: "用語の説明" })).toHaveCount(0);

  // 選択すると、選択範囲のすぐ近くにポップアップが出る
  await selectLastAnswerParagraph(page);
  await expect(ask).toBeVisible();
  const selected = await page.evaluate(() => {
    const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
    return rect === undefined
      ? null
      : { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
  });
  const box = await popup.boundingBox();
  expect(selected).not.toBeNull();
  expect(box).not.toBeNull();
  if (selected !== null && box !== null) {
    // 選択範囲の上（余白が無ければ下）に、離れずに出る
    const gap =
      box.y + box.height <= selected.y
        ? selected.y - (box.y + box.height)
        : box.y - (selected.y + selected.height);
    expect(gap).toBeGreaterThanOrEqual(0);
    expect(gap).toBeLessThan(24);
  }

  // 開くと、そのまま質問を書けるよう入力欄にフォーカスが移る（#220）。
  // 初回送信前に閉じると新しい会話はできない。メインの入力も残る。
  await askSelectionIn(main);
  await expect(popup).toHaveCount(0);
  await expect(side.locator("blockquote")).toContainText(
    "方式A と 方式B の比較",
  );
  await expect(sideInput).toBeFocused();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(mainInput).toBeFocused();
  await expect(mainInput).toHaveValue("メインの続き");
  await expect(branchMenu(page).trigger).toHaveCount(0);

  // 閉じて開き直しても入力欄にフォーカスが移り、クリックせずに書き始められる。
  // 送ると、引用付きの会話ができ、モデルには引用と質問が区別して届く
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await expect(sideInput).toBeFocused();
  await page.keyboard.type("失敗時はどう復旧する？");
  await expect(sideInput).toHaveValue("失敗時はどう復旧する？");
  await sideInput.press("Enter");
  await expect(
    side.getByText(/了解: 以下は、直前までの回答から利用者が選んだ引用です/),
  ).toBeVisible();
  await expect(
    side.getByText(
      /利用者が選んだ引用です[\s\S]*方式A と 方式B の比較[\s\S]*失敗時はどう復旧する？/,
    ),
  ).toBeVisible();
  await expect(page).toHaveURL(chatUrl);
  await expect(mainInput).toHaveValue("メインの続き");
  await mainInput.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*メインの続き/,
  );
  await expect(page).toHaveURL(chatUrl);

  // 2 ターン目と承認操作もサイドの会話へ届く。
  await side.getByRole("button", { name: "送信", exact: true }).waitFor();
  await sideInput.fill("承認が必要な操作をして");
  await sideInput.press("Enter");
  await side
    .getByRole("region", { name: "ツール実行の承認" })
    .getByRole("button", { name: "許可" })
    .click();
  await expect(side.getByText("許可されました", { exact: true })).toBeVisible();
  await expect(
    main
      .locator("[data-assistant-message]")
      .getByText("許可されました", { exact: true }),
  ).toHaveCount(0);
  await expect(branchMenu(page).trigger).toBeVisible();
  await branchMenu(page).expectCount(2);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(side).toHaveCount(0);

  // リロードしても引用と質問が残り、元の会話もそのまま
  await page.reload();
  const branches = branchMenu(page);
  await branches.expectCurrent("元の会話");
  await branches.select("失敗時はどう復旧する？（元の会話 から分岐）");
  await expect(main.locator("blockquote").first()).toContainText(
    "方式A と 方式B の比較",
  );
  await expect(
    main.getByText("失敗時はどう復旧する？", { exact: true }).first(),
  ).toBeVisible();
  await branches.select("元の会話");
  await expect(main.locator("blockquote")).toHaveCount(0);
});

test("回答を引用して質問するとき、メイン・サイドチャットのどちらでも続ける会話を選べる（#222）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const branches = branchMenu(page);
  const sideIdle = () =>
    expect(side.getByRole("button", { name: "送信", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );
  const menuOf = (scope: Locator) =>
    scope
      .getByRole("toolbar", { name: "選択範囲の操作" })
      .getByRole("menu", { name: "引用して続ける先" });

  await send(page, "最初の質問");
  await idle(page);

  // メイン: 「質問」から、表示中の会話で続けるか、新しいサイドチャットかを選べる
  await selectLastAnswerParagraph(page);
  await main
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問", exact: true })
    .click();
  await expect(menuOf(main).getByRole("menuitem")).toHaveText([
    "この会話で続ける",
    "サイドチャットで質問",
  ]);
  await expect(menuOf(main).getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menuOf(main)).toHaveCount(0);

  // 表示中の会話で続ける: 入力欄に引用が付き、送信前に外せる
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main, "この会話で続ける");
  await expect(side).toHaveCount(0);
  const mainQuote = main.locator("blockquote");
  await expect(mainQuote).toHaveText("了解: 最初の質問");
  await expect(mainInput).toBeFocused();
  await main.getByRole("button", { name: "引用を外す" }).click();
  await expect(mainQuote).toHaveCount(0);
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main, "この会話で続ける");
  await page.keyboard.type("引用の続き");
  await mainInput.press("Enter");
  await expect(
    main.getByText(/了解: 以下は、直前までの回答から利用者が選んだ引用です/),
  ).toBeVisible();
  await idle(page);
  // 新しい会話はできず、引用は送ったメッセージに残る
  await expect(branches.trigger).toHaveCount(0);
  await expect(mainQuote).toHaveText("了解: 最初の質問");

  // 新しいサイドチャットで質問する
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await expect(sideInput).toBeFocused();
  await page.keyboard.type("サイドの質問");
  await sideInput.press("Enter");
  await expect(
    side.getByText("サイドの質問", { exact: true }).first(),
  ).toBeVisible();
  await sideIdle();
  await branches.expectCount(2);

  // サイドチャット: 表示中のサイドチャットで続けるか、別の会話に分岐するかを選べる
  const sideAnswer = () =>
    selectAnswerParagraph(side.locator("[data-assistant-message]").last());
  await sideAnswer();
  await side
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問", exact: true })
    .click();
  await expect(menuOf(side).getByRole("menuitem")).toHaveText([
    "このサイドチャットで続ける",
    "別の会話に分岐して質問",
  ]);
  await page.keyboard.press("Escape");

  // 表示中のサイドチャットで続ける
  await sideAnswer();
  await askSelectionIn(side, "このサイドチャットで続ける");
  await expect(side.getByRole("button", { name: "引用を外す" })).toBeVisible();
  await expect(sideInput).toBeFocused();
  await page.keyboard.type("サイドの続き");
  await sideInput.press("Enter");
  await expect(
    side.getByText("サイドの続き", { exact: true }).first(),
  ).toBeVisible();
  await sideIdle();
  await branches.expectCount(2);

  // 別の会話に分岐して質問する: 送信前なら取り消せて、会話は増えない
  const branchNotice = side.getByText(
    "この回答の続きとして分岐します。入力欄から送信すると、同じスレッドに新しい会話ができます。",
  );
  await sideAnswer();
  await askSelectionIn(side, "別の会話に分岐して質問");
  await expect(branchNotice).toBeVisible();
  await expect(sideInput).toBeFocused();
  await side.getByRole("button", { name: "引用を外す" }).click();
  await expect(branchNotice).toHaveCount(0);
  await expect(
    side.getByText("サイドの続き", { exact: true }).first(),
  ).toBeVisible();

  // 新しい会話ができ、元のサイドチャットを保持したまま子カラムを開く（#1074）
  await sideAnswer();
  await askSelectionIn(side, "別の会話に分岐して質問");
  await expect(branchNotice).toBeVisible();
  await page.keyboard.type("分岐した質問");
  await sideInput.press("Enter");
  await expect(side).toHaveCount(2);
  const parent = side.first();
  const child = side.last();
  await expect(
    child.getByText("分岐した質問", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    child.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    parent.getByText("サイドの続き", { exact: true }).first(),
  ).toBeVisible();
  await expect(child.getByText("サイドの続き", { exact: true })).toHaveCount(0);
  await branches.expectCount(3);

  // サイドの回答全体からも新しい子カラムへ分岐できる（#826）。
  const fork = child.getByRole("button", { name: "ここから分岐", exact: true });
  await expect(fork).toBeEnabled();
  await child
    .getByRole("button", { name: "回答を閉じる", exact: true })
    .last()
    .click();
  await fork.click();
  await expect(
    child.getByText(
      "この回答の続きとして分岐します。入力欄から送信すると、同じスレッドに新しい会話ができます。",
    ),
  ).toBeVisible();
  const childInput = child.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await childInput.fill("回答全体からの質問");
  await childInput.press("Enter");
  await expect(side).toHaveCount(3);
  await expect(side.last().getByText("了解: 回答全体からの質問")).toBeVisible();
  await expect(
    side.nth(1).getByText("分岐した質問", { exact: true }).first(),
  ).toBeVisible();
  await branches.expectCount(4);

  // 分岐元の会話は、会話の切り替えから再び開ける
  await branches.select("サイドの質問（元の会話 から分岐）");
  await expect(
    main.getByText("サイドの続き", { exact: true }).first(),
  ).toBeVisible();
});

test("メインの現在地を維持したまま、入力欄から分岐に送信できる（#225）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const branches = branchMenu(page);
  const notice = main.getByRole("status").filter({
    hasText: "現在地を維持して送信できません",
  });
  const sideIdle = () =>
    expect(side.getByRole("button", { name: "送信", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );

  // 分岐元の回答がまだ無いと送らず、理由を出す（通常の送信にもならない）
  await mainInput.fill("まだ送れない");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(notice).toContainText("分岐元の回答がまだありません");
  await expect(mainInput).toHaveValue("まだ送れない");
  await expect(main.locator("[data-assistant-message]")).toHaveCount(0);

  // 日本語 IME の変換確定（変換中の Enter）では、通常の送信も分岐への送信もしない
  await mainInput.fill("変換中");
  await expect(notice).toHaveCount(0);
  for (const modifier of [{}, { ctrlKey: true }, { metaKey: true }]) {
    await mainInput.evaluate((input, init) => {
      input.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
          ...init,
        }),
      );
    }, modifier);
  }
  await expect(mainInput).toHaveValue("変換中");
  await expect(notice).toHaveCount(0);
  await expect(main.locator("[data-assistant-message]")).toHaveCount(0);

  // Shift+Enter は改行、Enter は通常の送信のまま
  await mainInput.fill("最初の質問");
  await mainInput.press("Shift+Enter");
  await expect(mainInput).toHaveValue("最初の質問\n");
  await mainInput.press("Enter");
  await expect(main.getByText("了解: 最初の質問")).toBeVisible();
  await idle(page);
  const chatUrl = page.url();

  // 現在地（会話の末尾）から分岐して送り、回答はサイドチャットに出る
  await mainInput.fill("分岐の質問");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(side.getByText("了解: 分岐の質問")).toBeVisible();
  await sideIdle();
  await expect(mainInput).toHaveValue("");
  await expect(
    main.locator("[data-assistant-message]").getByText("了解: 分岐の質問"),
  ).toHaveCount(0);
  await expect(page).toHaveURL(chatUrl);
  await branches.expectCount(2);
  await branches.expectCurrent("元の会話");

  // サイドチャットを閉じて通常送信すると、元の現在地から続く
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await mainInput.fill("メインの続き");
  await mainInput.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*メインの続き/,
  );
  await idle(page);
  await expect(page).toHaveURL(chatUrl);
  await branches.expectCount(2);

  // 送信ボタン横のメニューにも置き、ショートカットを確かめられる
  const menuButton = main.getByRole("button", { name: "送信のメニュー" });
  const item = main.getByRole("menuitem", { name: /現在地を維持して送信/ });
  await menuButton.click();
  await expect(item).toHaveAttribute("aria-disabled", "true");
  await expect(item).toContainText(/(⌘|Ctrl\+)Enter/);
  await page.keyboard.press("Escape");
  await mainInput.fill("メニューから分岐");
  await menuButton.click();
  await expect(item).not.toHaveAttribute("aria-disabled", "true");
  await item.click();
  await expect(side.getByText("了解: メニューから分岐")).toBeVisible();
  await sideIdle();
  await branches.expectCount(3);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 「ここから分岐」で選んだ現在地も維持する
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await startBranch(
    page,
    main.getByRole("button", { name: "ここから分岐", exact: true }).first(),
  );
  const headNotice = main.getByText("この回答の続きとして分岐します。");
  await expect(headNotice).toBeVisible();
  await mainInput.fill("前の回答から");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(side.getByText("了解: 前の回答から")).toBeVisible();
  await sideIdle();
  await expect(headNotice).toBeVisible();
  await branches.expectCount(4);
  // 作った分岐は、会話の切り替えから開き直せる（現在地を末尾に戻してから）
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(headNotice).toHaveCount(0);
  await branches.select("分岐の質問（元の会話 から分岐）");
  await expect(
    main.getByText("了解: 分岐の質問", { exact: true }),
  ).toBeVisible();
  await branches.select("元の会話");

  // 生成中は、生成が終わった最後の回答から分岐して、回答を待たずに次々と送れる。
  // HEAD（生成中のターン）は動かさず、予約にもしない
  await mainInput.fill("じっくり数えて");
  await mainInput.press("Enter");
  const stopMain = main.getByRole("button", { name: "停止" });
  await expect(stopMain).toBeVisible();
  for (const [index, question] of [
    "生成中の分岐1",
    "生成中の分岐2",
  ].entries()) {
    await mainInput.fill(question);
    await mainInput.press("ControlOrMeta+Enter");
    // 送るたびにメインから開いた別の経路になり、最新の分岐だけを出す（#254）
    await expect(side).toHaveCount(1);
    await expect(side.getByText(`了解: ${question}`)).toBeVisible();
    await expect(mainInput).toHaveValue("");
    await expect(stopMain).toBeVisible();
    await branches.expectCount(5 + index);
  }
  // 前に送った分岐は、経路の切り替えから開ける
  await expect(page.locator("[data-path-switcher]")).toContainText(
    "経路 2 / 2",
  );
  await page.getByRole("button", { name: "別の経路に切り替える" }).click();
  await page.getByRole("menuitem", { name: /生成中の分岐1/ }).click();
  await expect(side.getByText("了解: 生成中の分岐1")).toBeVisible();
  // HEAD は動かない（メインは同じ会話の末尾のまま）。予約にもしない
  await branches.expectCurrent("元の会話");
  await expect(main.getByText("この回答の続きとして分岐します。")).toHaveCount(
    0,
  );
  await expect(
    main.locator("[data-assistant-message]").getByText("了解: 生成中の分岐1"),
  ).toHaveCount(0);
  await expect(
    page.getByRole("region", { name: "予約したメッセージ" }),
  ).toHaveCount(0);
  // 閉じると、同じところから開いたもう 1 本の経路が出る
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(side).toHaveCount(1);
  await expect(side.getByText("了解: 生成中の分岐2")).toBeVisible();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await stopMain.click();
  await idle(page);
  // 分岐は生成が終わった最後の回答の続きで、生成中だったターンを含まない
  await branches.select("生成中の分岐1（元の会話 から分岐）");
  await expect(main.getByText("了解: 生成中の分岐1")).toBeVisible();
  await expect(
    main.getByText("メインの続き", { exact: true }).first(),
  ).toBeVisible();
  await expect(main.getByText("じっくり数えて")).toHaveCount(0);

  // 最初の回答の生成中は、生成が終わった回答が無いので送らずに理由を出す
  await newChat(page);
  await mainInput.fill("ゆっくり数えて");
  await mainInput.press("Enter");
  await expect(stopMain).toBeVisible();
  await mainInput.fill("最初の生成中の分岐");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(notice).toContainText("生成が終わった回答がまだありません");
  await expect(mainInput).toHaveValue("最初の生成中の分岐");
  await expect(side).toHaveCount(0);
  await stopMain.click();
  await idle(page);
});

test("生成中も、生成が終わった回答の「ここから分岐」から分岐してサイドチャットで生成できる（#423）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const branches = branchMenu(page);
  const stopMain = main.getByRole("button", { name: "停止" });
  const sideNotice = main.getByText("新しい会話をサイドチャットで生成します", {
    exact: false,
  });
  const branchButtonOf = (answer: string) =>
    main
      .locator("[data-assistant-message]")
      .filter({ hasText: answer })
      .getByRole("button", { name: "ここから分岐", exact: true });
  await send(page, "質問A");
  await idle(page);
  await send(page, "質問B");
  await idle(page);
  const chatUrl = page.url();

  // C の生成中に、A の「ここから分岐」から送る（A には分岐がまだ無いので、押すとすぐ書き始める）
  await send(page, "じっくり数えて");
  await expect(stopMain).toBeVisible();
  await main
    .getByRole("button", { name: /^回答を開く/ })
    .first()
    .click();
  const fromA = branchButtonOf("了解: 質問A");
  await expect(fromA).toBeEnabled();
  await startBranch(page, fromA);
  await expect(sideNotice).toBeVisible();
  await expect(main.getByTestId("branch-origin")).toContainText("了解: 質問A");
  // 現在地（HEAD）と生成中の回答は隠さない
  await expect(main.getByText("質問B", { exact: true })).toBeVisible();
  await expect(main.getByText("じっくり数えて")).toBeVisible();
  await expect(stopMain).toBeVisible();
  await mainInput.fill("Aからの分岐");
  await mainInput.press("Enter");
  await expect(side.getByText("了解: Aからの分岐")).toBeVisible();
  // 元の会話では C の生成が続き、起点の選択は終わる
  await expect(stopMain).toBeVisible();
  await expect(sideNotice).toHaveCount(0);
  await expect(page).toHaveURL(chatUrl);
  await branches.expectCurrent("元の会話");
  await branches.expectCount(2);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // A に分岐があるときは、メニューから新しい分岐を選べる。入力中に C の生成が終わっても、
  // 送り先は A を起点にした新しいサイドチャットのまま
  const fromAMenu = branchButtonOf("了解: 質問A");
  await expect(fromAMenu).toHaveAttribute("aria-haspopup", "dialog");
  await startBranch(page, fromAMenu);
  await expect(sideNotice).toBeVisible();
  await mainInput.fill("終わったあとのAからの分岐");
  await expect(stopMain).toBeHidden({ timeout: 20_000 });
  await expect(sideNotice).toBeVisible();
  await mainInput.press("Enter");
  await expect(side.getByText("了解: 終わったあとのAからの分岐")).toBeVisible();
  await expect(page).toHaveURL(chatUrl);
  await branches.expectCurrent("元の会話");
  await branches.expectCount(3);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 分岐は A までの履歴を引き継ぐ（B と C を含まない）
  await branches.select("Aからの分岐（元の会話 から分岐）");
  await expect(main.getByText("了解: Aからの分岐")).toBeVisible();
  await expect(main.getByText("質問A", { exact: true })).toBeVisible();
  await expect(main.getByText("質問B", { exact: true })).toHaveCount(0);
  await expect(main.getByText("じっくり数えて")).toHaveCount(0);
});

test("現在地を維持した送信が同時に生成できる数の上限を超えたら、理由を出して入力を残す（#225）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const branches = branchMenu(page);
  await send(page, "最初の質問");
  await idle(page);

  // メインと 2 つの分岐で、同時に生成できる 3 件（E2E のサーバの上限）を使い切る
  await mainInput.fill("ゆっくり数えて");
  await mainInput.press("Enter");
  for (const question of ["ゆっくり A", "ゆっくり B"]) {
    await mainInput.fill(question);
    await mainInput.press("ControlOrMeta+Enter");
    await expect(
      side.getByText(question, { exact: true }).first(),
    ).toBeVisible();
  }
  await mainInput.fill("上限を超える質問");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(main.getByRole("alert")).toContainText(
    "同時に生成できる会話の数の上限に達しています",
  );
  await expect(mainInput).toHaveValue("上限を超える質問");

  // 後片付け: 生成中の 3 件を止める（分岐は別の経路として開いている。#254）
  await expect(side).toHaveCount(1);
  while ((await side.count()) > 0) {
    const column = side.first();
    const stop = column.getByRole("button", { name: "停止" });
    if (await stop.isVisible()) await stop.click();
    await column
      .getByRole("button", { name: "サイドチャットを閉じる" })
      .click();
  }
  await main.getByRole("button", { name: "停止" }).click();
  await idle(page);
  await branches.select("ゆっくり A（元の会話 から分岐）");
  const stopA = main.getByRole("button", { name: "停止" });
  if (await stopA.isVisible()) await stopA.click();
  await idle(page);
});

test("ヘッダーで会話を切り替え、ほかの会話の回答中・新しい回答が分かる（#234）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const branches = branchMenu(page);
  await send(page, "最初の質問");
  await idle(page);
  await expect(branches.trigger).toHaveCount(0);

  // 現在地を保ったまま分岐に送り、サイドチャットを閉じて裏で回答させる
  await mainInput.fill("ゆっくり分岐");
  await mainInput.press("ControlOrMeta+Enter");
  await expect(
    side.getByText("ゆっくり分岐", { exact: true }).first(),
  ).toBeVisible();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 切り替えはヘッダーにあり、ほかの会話が回答中だと分かる
  await expect(
    page.locator("header").getByRole("button", { name: "会話を切り替える" }),
  ).toBeVisible();
  await expect(branches.trigger).toContainText("元の会話");
  await expect(branches.trigger).toContainText("回答中 1");
  await branches.open();
  await expect(
    branches.popup
      .getByRole("listitem")
      .filter({ hasText: "ゆっくり分岐" })
      .getByLabel("生成中"),
  ).toBeVisible();
  await branches.close();

  // 回答し終えると「新しい回答」の印が付き、再読み込みしても残る
  await expect(branches.trigger).toContainText("新しい回答 1", {
    timeout: 15_000,
  });
  await expect(branches.trigger).not.toContainText("回答中");
  await page.reload();
  await expect(branches.trigger).toContainText("新しい回答 1");
  await branches.open();
  await expect(
    branches.popup.getByRole("listitem").filter({ hasText: "ゆっくり分岐" }),
  ).toContainText("新しい回答");
  await branches.close();

  // 開くと印が外れる
  await branches.select("ゆっくり分岐（元の会話 から分岐）");
  await expect(
    main.getByText("ゆっくり分岐", { exact: true }).first(),
  ).toBeVisible();
  await expect(branches.trigger).toContainText("ゆっくり分岐");
  await branches.select("元の会話");
  await expect(branches.trigger).toContainText("元の会話");
  await expect(branches.trigger).not.toContainText("新しい回答");
});

test("回答し終えて、まだ見ていないスレッドとタスクには、左ペインに未読の印を出す", async ({
  page,
}, testInfo) => {
  await open(page);
  await createTask(page, "未読の確認");
  await newChat(page);
  // スレッドの名前は回答のあとに付く（「ゆっくり未読の確認 の論点」）。ほかのテストと重ならない質問にする
  const threadRow = sidebarTree(page)
    .locator("div.group")
    .filter({
      has: page.locator(
        '[aria-label^="「ゆっくり未読の確認"][aria-label$="」の名前を変える"]',
      ),
    });
  const task = taskRow(page, "未読の確認");
  const cacheMark = threadRow.getByRole("img", { name: /^キャッシュの残り/ });
  const unreadOf = (row: Locator) =>
    row.getByRole("img", { name: "新しい回答" });

  // 回答中に別の画面へ移り、裏で回答させる
  await send(page, "ゆっくり未読の確認");
  await expect(threadRow).toBeVisible();
  await rowAction(task, "「未読の確認」の概要を開く");
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
  await expect(unreadOf(threadRow)).toHaveCount(0);

  // 回答し終えると、スレッドの行とタスクの行に印が付き、再読み込みしても残る
  await expect(unreadOf(threadRow)).toBeVisible({ timeout: 15_000 });
  await expect(unreadOf(task)).toBeVisible();
  await expect(cacheMark).toHaveCount(0);
  await testInfo.attach("未読のドット", {
    body: await threadRow.screenshot(),
    contentType: "image/png",
  });
  await page.reload();
  await expect(unreadOf(threadRow)).toBeVisible();
  await expect(unreadOf(task)).toBeVisible();

  // タスクを畳んでも、タスクの行の印で分かる
  const toggle = task.getByRole("button", {
    name: "「未読の確認」のスレッド一覧",
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(threadRow).toHaveCount(0);
  await expect(unreadOf(task)).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");

  // スレッドを開くと印が外れる
  await threadRow.locator("button").first().click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(unreadOf(threadRow)).toHaveCount(0);
  await expect(unreadOf(task)).toHaveCount(0);
  await expect(cacheMark).toBeVisible();
  await testInfo.attach("既読後のキャッシュのドット", {
    body: await threadRow.screenshot(),
    contentType: "image/png",
  });
});

test("保存済みの会話をサイドで開き直し、メインの HEAD を保って続けられる", async ({
  page,
}, testInfo) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const sideAnswers = side.locator("[data-assistant-message]");
  const closeSideButton = side.getByRole("button", {
    name: "サイドチャットを閉じる",
  });
  // 閉じるとメインの入力欄にフォーカスが戻る（次の描画で）。戻るのを待たずに次の操作をすると、
  // キー入力がメインの入力欄に入ってしまう
  const closeSide = {
    click: async () => {
      await closeSideButton.click();
      await expect(mainInput).toBeFocused();
    },
  };
  const branchSelect = branchMenu(page);
  const openSavedBranch = async () => {
    await branchSelect.openSide("あとで再開する質問");
  };

  const firstQuestion = `保存分岐の起点 ${testInfo.repeatEachIndex}`;
  await send(page, firstQuestion);
  await expect(main.getByText(`了解: ${firstQuestion}`)).toBeVisible();
  await idle(page);
  const rootUrl = page.url();
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("あとで再開する質問");
  await sideInput.press("Enter");
  await expect(
    sideAnswers.getByText("あとで再開する質問", { exact: true }),
  ).toBeVisible();
  await closeSide.click();
  await send(page, "元の会話で進めた話題");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*元の会話で進めた話題/,
  );
  await idle(page);

  await page.reload();
  await branchSelect.expectCurrent("元の会話");
  await main.getByRole("button", { name: "回答を開く" }).click();
  await startBranch(
    page,
    main.getByRole("button", { name: "ここから分岐", exact: true }).first(),
  );
  await mainInput.fill("メインで編集中の下書き");

  await openSavedBranch();
  await expect(
    sideAnswers.getByText("あとで再開する質問", { exact: true }),
  ).toBeVisible();
  await expect(mainInput).toHaveValue("メインで編集中の下書き");
  // HEAD を動かしている間は、状態は見られるが切り替えられない
  await branchSelect.open();
  await expect(
    branchSelect.popup.getByRole("button", {
      name: "あとで再開する質問（元の会話 から分岐）",
    }),
  ).toBeDisabled();
  await branchSelect.close();
  await expect(page).toHaveURL(rootUrl);
  await openSideComposer(side);
  await sideInput.fill("承認が必要な操作をして");
  await sideInput.press("Enter");
  const approval = side.getByRole("region", { name: "ツール実行の承認" });
  await expect(approval).toBeVisible();

  // 承認待ちの会話を閉じてから開き直しても、同じ会話の生成に戻れる。
  await closeSide.click();
  await openSavedBranch();
  await approval.getByRole("button", { name: "許可" }).click();
  await expect(
    sideAnswers.getByText("許可されました", { exact: true }),
  ).toBeVisible();
  await closeSide.click();
  await expect(mainInput).toHaveValue("メインで編集中の下書き");
  await expect(
    main.getByText("この回答の続きとして分岐します。"),
  ).toBeVisible();
  await branchSelect.expectCount(2);
  await expect(page).toHaveURL(rootUrl);

  await newChat(page);
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .getByText(firstQuestion, { exact: true })
    .click();
  await expect(page).toHaveURL(rootUrl);
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*元の会話で進めた話題/,
  );
});

test("過去の回答をサイドで質問し、狭い画面でもメインの HEAD と下書きを保つ", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await send(page, "回答の起点 A");
  await expect(main.getByText("了解: 回答の起点 A")).toBeVisible();
  await idle(page);
  await send(page, "メインの続き B");
  await expect(main.getByText("了解: メインの続き B")).toBeVisible();
  await idle(page);
  await mainInput.fill("B からの続き C");

  await main.getByRole("button", { name: "回答を開く" }).click();
  await selectAnswerParagraph(main.locator("[data-assistant-message]").first());
  await askSelectionIn(main);
  await expect(side.locator("blockquote")).toContainText("回答の起点 A");
  await expect(main.getByText("了解: メインの続き B")).toBeVisible();
  await page.setViewportSize({ width: 700, height: 740 });
  await expect(side).toBeVisible();
  // 狭い画面ではカラムを 1 列ずつ表示し、見ていたサイドチャットを出し続ける（#248）
  await expectOnlyColumn(page, side, main);
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("A からの脇道");
  await input.press("Enter");
  const sideAnswers = side.locator("[data-assistant-message]");
  await expect(
    sideAnswers.getByText("A からの脇道", { exact: true }),
  ).toBeVisible();
  await expect(side.getByText("メインの続き B", { exact: true })).toHaveCount(
    0,
  );
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(mainInput).toHaveValue("B からの続き C");
  await mainInput.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    /了解:[\s\S]*B からの続き C/,
  );
  await expect(main.getByText("メインの続き B", { exact: true })).toBeVisible();
  await expect(
    main.getByRole("button", { name: "サイドチャットを開く" }).first(),
  ).toBeVisible();

  // メインとサイドが同じ過去の HEAD から分岐しても、パネルは切り替わらない。
  await page.setViewportSize({ width: 1280, height: 800 });
  await idle(page);
  const rootUrl = page.url();
  await startBranch(
    page,
    main.getByRole("button", { name: "ここから分岐", exact: true }).first(),
  );
  await selectAnswerParagraph(main.locator("[data-assistant-message]").first());
  await askSelectionIn(main);
  await input.fill("A の別の脇道");
  await input.press("Enter");
  const sideAnswer = sideAnswers.getByText("A の別の脇道", { exact: true });
  await expect(sideAnswer).toBeVisible();
  await expect(
    main.getByText("この回答の続きとして分岐します。"),
  ).toBeVisible();
  await send(page, "A からメインで分岐");
  await expect(main.getByText("了解: A からメインで分岐")).toBeVisible();
  expect(page.url()).not.toBe(rootUrl);
  await expect(sideAnswer).toBeVisible();
});

test("生成中に予約したメッセージは回答のあとに順に送られ、停止すると一時停止する", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const panel = page.getByRole("region", { name: "予約したメッセージ" });

  // 生成中に Enter で予約する（割り込まない）
  await send(page, "ゆっくり数えて");
  await expect(page.locator("main")).toContainText("2");
  await send(page, "予約その1");
  await send(page, "予約その2");
  await expect(panel).toContainText("予約 2 件");
  await expect(panel).toContainText("予約その1");
  await expect(page.getByText("了解: 予約その2")).toBeVisible({
    timeout: 20_000,
  });
  await expect(panel).toHaveCount(0);
  await idle(page);
  const text = (await page.locator("main").textContent()) ?? "";
  expect(text.indexOf("40")).toBeLessThan(text.indexOf("了解: 予約その1"));
  expect(text.indexOf("了解: 予約その1")).toBeLessThan(
    text.indexOf("予約その2"),
  );

  // 停止すると予約は送らずに一時停止する。リロードしても残る
  await send(page, "もう一度ゆっくり数えて");
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  await send(page, "止めたあと");
  await expect(panel).toContainText("予約 1 件");
  await page.getByRole("button", { name: "停止" }).click();
  await expect(panel).toContainText("一時停止中");
  await page.reload();
  await expect(panel).toContainText("一時停止中");
  await expect(page.getByText("了解: 止めたあと")).toHaveCount(0);

  // 書き換えてから再開する
  await panel.getByRole("button", { name: "予約を編集" }).click();
  await panel
    .getByRole("textbox", { name: "予約を編集" })
    .fill("書き換えた予約");
  await panel.getByRole("button", { name: "保存" }).click();
  await expect(panel).toContainText("書き換えた予約");
  await panel.getByRole("button", { name: "再開" }).click();
  await expect(page.getByText("了解: 書き換えた予約")).toBeVisible({
    timeout: 15_000,
  });
  await expect(panel).toHaveCount(0);
  await idle(page);
  await expect(page.getByText("了解: 止めたあと")).toHaveCount(0);
});

test("予約を選んでマージすると 1 つのメッセージとして送り、「すぐに送る」は今の回答を止めて先に送る（#444）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("main");
  const panel = page.getByRole("region", { name: "予約したメッセージ" });
  const rows = panel.getByRole("listitem");

  // 予約を 3 件積み、停止して一時停止にしてからマージする
  await send(page, "ゆっくり数えて");
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  await send(page, "予約A");
  await send(page, "予約B");
  await send(page, "予約C");
  await expect(panel).toContainText("予約 3 件");
  await page.getByRole("button", { name: "停止" }).click();
  await expect(panel).toContainText("一時停止中");

  await panel.getByRole("button", { name: "マージ…" }).click();
  const merge = panel.getByRole("button", { name: /件をマージ$/ });
  await expect(merge).toBeDisabled();
  await panel
    .getByRole("checkbox", { name: "2 件目の予約をマージに含める" })
    .check();
  await panel
    .getByRole("checkbox", { name: "1 件目の予約をマージに含める" })
    .check();
  await expect(merge).toHaveText("2 件をマージ");
  await merge.click();
  await expect(panel).toContainText("予約 2 件");
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("予約A");
  await expect(rows.first()).toContainText("予約B");
  await expect(rows.nth(1)).toContainText("予約C");
  // 再読み込みしても、マージした予約が残る
  await page.reload();
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText("予約A");
  await expect(rows.first()).toContainText("予約B");

  // 再開すると、A と B を 1 つの質問として送ってから C を送る
  await panel.getByRole("button", { name: "再開" }).click();
  await expect(main.getByText("了解: 予約C")).toBeVisible({ timeout: 15_000 });
  await idle(page);
  const merged = main.locator("[data-user-message]").filter({
    hasText: "予約A",
  });
  await expect(merged).toHaveCount(1);
  await expect(merged).toContainText("予約B");
  let text = (await main.textContent()) ?? "";
  expect(text.indexOf("了解: 予約A")).toBeLessThan(text.indexOf("予約C"));

  // 生成中に「すぐに送る」と、今の回答を止めて先に送り、予約はそのあとに送る
  await send(page, "もう一度ゆっくり数えて");
  await expect(page.getByRole("button", { name: "停止" })).toBeVisible();
  await send(page, "予約D");
  await expect(panel).toContainText("予約 1 件");
  await openComposer(page);
  await page
    .getByRole("textbox", { name: "メッセージ", exact: true })
    .fill("急ぎ");
  await page.getByRole("button", { name: "送信のメニュー" }).click();
  await page
    .getByRole("menuitem", { name: "今の回答を止めてすぐに送る" })
    .click();
  await expect(main.getByText("了解: 予約D")).toBeVisible({ timeout: 15_000 });
  await idle(page);
  text = (await main.textContent()) ?? "";
  const restart = text.indexOf("もう一度ゆっくり数えて");
  const urgent = text.indexOf("了解: 急ぎ");
  expect(restart).toBeGreaterThan(-1);
  expect(urgent).toBeGreaterThan(restart);
  // 止めた回答は最後（40）まで流れていない
  expect(text.slice(restart, urgent)).not.toContain("40");
  expect(urgent).toBeLessThan(text.indexOf("予約D"));
  await expect(panel).toHaveCount(0);
});

test("プロンプトキャッシュの推定残り時間を表示し、モデルを変えると不明になる", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const cache = page.getByTestId("prompt-cache");
  await expect(cache).toHaveCount(0);
  await send(page, "キャッシュ");
  await idle(page);
  await expect(cache).toHaveText(/^(59|60):\d\d$/);
  const first = await cache.textContent();
  await expect(cache).not.toHaveText(first ?? "", { timeout: 3_000 });

  // 期限は時刻で持つので、リロードしても数え直す
  await page.reload();
  await expect(cache).toHaveText(/^(59|60):\d\d$/);

  // 読むために開いた会話は入力欄を閉じているので、開いてからモデルを選ぶ（#272）
  await openComposer(page);
  await pickModel(page, "Haiku");
  await expect(cache).toHaveText("不明");
  await expect(cache).toHaveAccessibleName(/プロンプトキャッシュ/);
  // 選んだモデルは新規スレッドの初期値になるので、ほかのテストのために戻す
  await pickModel(page, "Default");
});

test("最後に選んだモデルと effort を、新規スレッドの初期値にする（#164）", async ({
  page,
}) => {
  const model = modelButton(page);
  const effort = page.getByRole("combobox", { name: "effort" });
  /** 次の送信で、サーバに送ったモデルと effort。 */
  const sentSettings = async (text: string) => {
    const request = page.waitForRequest((r) => r.url().includes("/chat/send"));
    await send(page, text);
    const body = (await request).postData() ?? "";
    await idle(page);
    return {
      model: /"model":"([^"]+)"/.exec(body)?.[1],
      effort: /"effort":(null|"[^"]+")/.exec(body)?.[1],
    };
  };
  await open(page);
  await createTask(page, "初期値の検証");
  await newChat(page);
  await expect(model).toHaveAttribute("data-model", "default");
  await expect(effort).toHaveValue("");

  // 選んだ組み合わせが、次の新規スレッドの初期値になる
  await effort.selectOption("high");
  await send(page, "既定モデルで高");
  await idle(page);
  const first = new URL(page.url()).pathname;
  await newChat(page);
  await expect(model).toHaveAttribute("data-model", "default");
  await expect(effort).toHaveValue("high");
  // 送らずに選ぶだけでも保存し、再起動（再読み込み）後も引き継ぐ
  await pickModel(page, "Haiku");
  await expect(effort).toHaveCount(0);

  await page.reload();
  await expect(model).toHaveAttribute("data-model", "haiku");
  // 送るとその設定で回答を作る
  expect(await sentSettings("Haiku で")).toEqual({
    model: "haiku",
    effort: "null",
  });

  // 既存のスレッドは、そのスレッドの設定を表示する。開いただけでは初期値を変えない
  await page.goto(first);
  await openComposer(page);
  await expect(model).toHaveAttribute("data-model", "default");
  await expect(effort).toHaveValue("high");
  await newChat(page);
  await expect(model).toHaveAttribute("data-model", "haiku");

  // Wiki ページから始める質問にも同じ初期値を使う
  await openWiki(page, "初期値の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("初期値");
  await page.getByRole("textbox", { name: "本文（Markdown）" }).fill("本文。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await askNoteNew(page);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await expect(modelButton(side)).toHaveAttribute("data-model", "haiku");
  const request = page.waitForRequest((r) => r.url().includes("/wiki/ask"));
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await composer.fill("要約して");
  await composer.press("Enter");
  expect((await request).postData()).toContain('"model":"haiku"');
  await expect(modelButton(side)).toHaveAttribute("data-model", "haiku");

  // ほかのテストのために既定に戻す
  await page.goto(first);
  await openComposer(page);
  await effort.selectOption("");
  await expect(effort).toHaveValue("");
});

test("モデル選択の最初の階層にシリーズを並べ、残りは「その他のモデル」から選べる（#183）", async ({
  page,
}) => {
  const model = modelButton(page);
  const effort = page.getByRole("combobox", { name: "effort" });
  const menu = page.getByRole("menu", { name: "モデル", exact: true });
  const others = page.getByRole("menu", { name: "その他のモデル" });
  const sentSettings = async (text: string) => {
    const request = page.waitForRequest((r) => r.url().includes("/chat/send"));
    await send(page, text);
    const body = (await request).postData() ?? "";
    await idle(page);
    return {
      model: /"model":"([^"]+)"/.exec(body)?.[1],
      effort: /"effort":(null|"[^"]+")/.exec(body)?.[1],
    };
  };
  await open(page);
  await newChat(page);

  // 最初の階層には、利用可能なシリーズのエイリアスだけをこの順に並べる
  await model.click();
  await expect(menu.getByRole("menuitemradio")).toHaveText(["Sonnet", "Haiku"]);
  await expect(others).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "その他のモデル" }).click();
  await expect(others.getByRole("menuitemradio")).toHaveText([
    "Default",
    "Opus 4.1",
  ]);
  await expect(
    others.getByRole("menuitemradio", { name: "Default" }),
  ).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");
  await expect(others).toHaveCount(0);
  await expect(
    menu.getByRole("menuitem", { name: "その他のモデル" }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await expect(model).toBeFocused();

  // マウスを乗せて開いた第 2 階層は、続けてクリックしても閉じない。もう一度押すと閉じる
  await model.click();
  const othersTrigger = menu.getByRole("menuitem", { name: "その他のモデル" });
  await othersTrigger.hover();
  await expect(others).toBeVisible();
  await othersTrigger.click();
  await expect(others).toBeVisible();
  await othersTrigger.click();
  await expect(others).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await model.focus();

  // キーボードで第 2 階層のバージョン指定のモデルを選ぶ
  await page.keyboard.press("ArrowDown");
  await expect(
    menu.getByRole("menuitemradio", { name: "Sonnet" }),
  ).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("ArrowDown");
  await expect(
    others.getByRole("menuitemradio", { name: "Opus 4.1" }),
  ).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu).toHaveCount(0);
  await expect(model).toHaveText("Opus 4.1");
  await expect(model).toHaveAttribute("data-model", "claude-opus-4-1");
  await effort.selectOption("max");
  expect(await sentSettings("Opus 4.1 で")).toEqual({
    model: "claude-opus-4-1",
    effort: '"max"',
  });

  // 開き直しても、選んだバージョン指定のモデル名を表示する
  await page.reload();
  await openComposer(page);
  await expect(model).toHaveText("Opus 4.1");
  await expect(effort).toHaveValue("max");

  // 選択先で使えない effort は既定に戻す
  await pickModel(page, "Sonnet");
  await expect(model).toHaveText("Sonnet");
  await expect(effort).toHaveValue("");
  expect(await sentSettings("Sonnet で")).toEqual({
    model: "sonnet",
    effort: "null",
  });

  // ほかのテストのために既定に戻す
  await pickModel(page, "Default");
  await expect(model).toHaveAttribute("data-model", "default");
});

test("Wiki ページから始めたスレッドに、最初の回答のあとでタイトルを付ける（#161）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "タイトル生成の検証");
  await openWiki(page, "タイトル生成の検証");
  const createPage = async (title: string) => {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("本文。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  };
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const ask = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
    // 送信の受理までは入力欄にも本文が残るため、実際の発話だけを検証する。
    const sent = side
      .locator("[data-user-message]")
      .getByText(text, { exact: true });
    await expect(sent).toHaveCount(1);
    await expect(sent).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(
      side.getByRole("button", { name: "送信", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  };
  const threads = taskItem(page, "タイトル生成の検証");

  await createPage("個人情報の取扱い");
  await askNoteNew(page);
  await ask("委託先に渡すと第三者提供？");
  // 生成中はページ名を仮のタイトルにする
  await expect(threads.getByText("個人情報の取扱い")).toBeVisible();
  await expect(
    threads.getByText("委託先に渡すと第三者提供？ の論点"),
  ).toBeVisible({ timeout: 10_000 });
  // サイドチャットの見出しは元のページ名のまま
  await expect(side.locator("header")).toContainText("個人情報の取扱い");
  await expect(
    page.getByRole("heading", { name: "個人情報の取扱い" }),
  ).toBeVisible();

  // 追加の質問では作り直さない。再読み込みしても残る
  await ask("それはなぜ？");
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(
    threads.getByText("委託先に渡すと第三者提供？ の論点"),
  ).toBeVisible();
  await expect(threads.getByText("それはなぜ？ の論点")).toHaveCount(0);

  // 生成に失敗しても、仮のタイトルのまま開ける
  await createPage("委託契約");
  await askNoteNew(page);
  await ask("タイトル失敗の質問");
  await page.waitForTimeout(1500);
  await page.reload();
  await expect(threads.getByText("委託契約")).toBeVisible();
  await threads.getByText("委託契約").click();
  await expect(
    page.getByText("タイトル失敗の質問", { exact: true }),
  ).toBeVisible();
});

test("サイドバーでノートのスレッドを選ぶと本文の右に選んだ会話を開く（#828）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "元のノートの検証");
  await openWiki(page, "元のノートの検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("データ保持方針");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("保持期間は 3 年。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "データ保持方針" }),
  ).toBeVisible();
  await askNoteNew(page);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await composer.fill("保持期間は？");
  await composer.press("Enter");
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  // サイドチャットには出さない（見出しにノート名がある）
  await expect(side.getByRole("note", { name: "元のノート" })).toHaveCount(0);

  const threads = taskItem(page, "元のノートの検証");
  const first = threads.getByText("保持期間は？ の論点");
  await expect(first).toBeVisible({ timeout: 10_000 });
  await askNoteNew(page);
  await composer.fill("期限を過ぎたら？");
  await composer.press("Enter");
  const second = threads.getByText("期限を過ぎたら？ の論点");
  await expect(second).toBeVisible({ timeout: 10_000 });

  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main).toBeVisible();
  await first.click();
  const body = page.getByText("保持期間は 3 年。", { exact: true });
  await expect(body).toBeVisible();
  await expect(side.getByText("保持期間は？", { exact: true })).toBeVisible();
  await expect(main).toBeHidden();
  expect((await side.boundingBox())?.x).toBeGreaterThan(
    (await body.boundingBox())?.x ?? Infinity,
  );

  await second.click();
  await expect(
    side.getByText("期限を過ぎたら？", { exact: true }),
  ).toBeVisible();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await second.click();
  await expect(
    side.getByText("期限を過ぎたら？", { exact: true }),
  ).toBeVisible();
});

test("環境に説明を付けて、設定で確かめて変えられる（#160）", async ({
  page,
}) => {
  await open(page);
  await expect(
    page.getByRole("button", { name: "新しい環境", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "環境一覧", exact: true }).click();
  const list = page.getByRole("dialog", { name: "環境一覧" });
  await list.getByRole("button", { name: "新しい環境" }).click();
  const create = page.getByRole("dialog", { name: "新しい環境" });
  await create.getByRole("button", { name: "キャンセル" }).click();
  await expect(list).toBeVisible();
  await list.getByRole("button", { name: "新しい環境" }).click();
  await create.getByRole("textbox", { name: "環境の名前" }).fill("個人情報");
  await create
    .getByRole("textbox", { name: "環境の説明" })
    .fill("個人情報の取扱いを検討する");
  await create.getByRole("button", { name: "/e2e を外す" }).click();
  await create.getByRole("button", { name: "選ぶ" }).click();
  await create.getByRole("button", { name: "作成" }).click();
  await expect(create).toHaveCount(0);

  const description = page
    .getByRole("dialog", { name: "環境の設定" })
    .getByRole("textbox", { name: "環境の説明" });
  await list.getByRole("button", { name: "環境「個人情報」の設定" }).click();
  await expect(description).toHaveValue("個人情報の取扱いを検討する");
  await description.fill("仮名加工情報の使い方を検討する");
  await page
    .getByRole("dialog", { name: "環境の設定" })
    .getByRole("button", { name: "保存", exact: true })
    .click();
  await expect(description).toHaveCount(0);

  await expect(list.getByText("仮名加工情報の使い方を検討する")).toBeVisible();
  // 開き直しても、保存した説明が出る
  await page.reload();
  await openEnvironmentMenu(page, "個人情報", "環境の設定");
  await expect(description).toHaveValue("仮名加工情報の使い方を検討する");
});

test("Wiki を使わない環境を作り、あとから Wiki を使うように変えられる（#232）", async ({
  page,
}) => {
  await open(page);
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "環境一覧", exact: true }).click();
  const list = page.getByRole("dialog", { name: "環境一覧" });
  await list.getByRole("button", { name: "新しい環境" }).click();
  const create = page.getByRole("dialog", { name: "新しい環境" });
  await create.getByRole("textbox", { name: "環境の名前" }).fill("下調べ");
  await create.getByRole("button", { name: "/e2e を外す" }).click();
  await create.getByRole("button", { name: "選ぶ" }).click();
  await create.getByRole("radio", { name: "Wiki を使わない" }).check();
  await create.getByRole("button", { name: "作成" }).click();
  await expect(create).toHaveCount(0);
  await list.getByRole("button", { name: "閉じる" }).click();
  const wikiAction = environmentRow(page, "下調べ").getByRole("button", {
    name: "環境「下調べ」の Wiki を開く",
  });

  // タスクを作るときに、Wiki を参照しないことが分かる
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await page.getByRole("textbox", { name: "タスクの名前" }).fill("競合調査");
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "下調べ" });
  const environmentHelp = page.getByRole("button", {
    name: "タスクの環境の説明",
  });
  await environmentHelp.hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "Wiki は参照しません。",
  );
  await page.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);

  // Wiki への入口を出さない
  await expect(
    page.getByRole("button", { name: "新しいスレッド", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Wiki を開く" })).toHaveCount(
    0,
  );
  await environmentRow(page, "下調べ").hover();
  await expect(wikiAction).toHaveCount(0);
  // Wiki の URL を直接開いても、Wiki は出さない
  await page.goto(`${new URL(page.url()).pathname}/wiki`);
  await expect(
    page.getByText("このタスクの環境は Wiki を使っていません。"),
  ).toBeVisible();

  // 設定で新しい Wiki を作って使うと、Wiki を開ける
  await openEnvironmentMenu(page, "下調べ", "環境の設定");
  const settings = page.getByRole("dialog", { name: "環境の設定" });
  await expect(
    settings.getByRole("radio", { name: "Wiki を使わない" }),
  ).toBeChecked();
  await settings.getByRole("radio", { name: "新しい Wiki を作る" }).check();
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await rowAction(
    environmentRow(page, "下調べ"),
    "環境「下調べ」の Wiki を開く",
  );
  await expect(
    page.getByRole("button", { name: "新しいノート" }),
  ).toBeVisible();

  // 使わないように戻すと、設定では既存の Wiki から選び直せる
  await openEnvironmentMenu(page, "下調べ", "環境の設定");
  await expect(
    settings.getByRole("radio", { name: "既存の Wiki を使う" }),
  ).toBeChecked();
  await settings.getByRole("radio", { name: "Wiki を使わない" }).check();
  await settings.getByRole("button", { name: "環境の Wikiの説明" }).hover();
  await expect(page.getByRole("tooltip")).toContainText(
    "今の Wiki とノートは消えずに残り",
  );
  await page.mouse.move(0, 0);
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await environmentRow(page, "下調べ").hover();
  await expect(wikiAction).toHaveCount(0);
});

test("サイドチャットの用語もサイドパネルで開き、閉じると入力途中のサイドチャットに戻る（#168）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "サイドの用語");
  await openWiki(page, "サイドの用語");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("方式B");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("非同期で処理する方式。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "方式B" })).toBeVisible();
  const wikiUrl = page.url();

  const main = page.getByRole("main");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const pane = page.getByRole("complementary", { name: "ノート" });
  const card = page.getByRole("dialog", { name: "用語の説明" });

  // Wiki ページから質問したサイドチャット: 1 列目に出ているノートの用語を押すと、
  // 開き直さずに 1 列目に戻って見出しを強調する（#248）。サイドチャットの入力は残る
  await askNoteNew(page);
  await sideInput.fill("方式B とは");
  await sideInput.press("Enter");
  const sideTerm = side.locator("button[data-wiki-term]", {
    hasText: "方式B",
  });
  await expect(sideTerm.first()).toBeVisible({ timeout: 15_000 });
  await sideInput.fill("書きかけの質問");
  await sideTerm.first().click();
  await expect(
    page.locator('[data-column="main"][data-highlighted]'),
  ).toContainText("非同期で処理する方式。");
  await expect(pane).toHaveCount(0);
  await expect(side).toBeVisible();
  expect(page.url()).toBe(wikiUrl);
  await expect(sideInput).toHaveValue("書きかけの質問");

  // 分岐のサイドチャット: 要約の「サイドパネルで開く」でも開け、「Wiki で開く」で Wiki 画面へ移る
  await openTask(page, "サイドの用語");
  await newChat(page);
  await send(page, "方式A と 方式B の比較");
  await idle(page);
  const chatUrl = page.url();
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("方式B の弱点は？");
  await sideInput.press("Enter");
  await expect(sideTerm.last()).toBeVisible({ timeout: 15_000 });
  await sideInput.fill("分岐の書きかけ");
  await sideTerm.last().click();
  await expect(pane).toContainText("非同期で処理する方式。");
  await expect(side).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(pane).toHaveCount(0);
  await expect(sideInput).toHaveValue("分岐の書きかけ");

  await sideTerm.last().hover();
  await card.getByRole("button", { name: "サイドパネルで開く" }).click();
  await expect(pane).toContainText("非同期で処理する方式。");
  expect(page.url()).toBe(chatUrl);
  await pane.getByRole("button", { name: "Wiki で開く" }).click();
  await expect(page).toHaveURL(/\/wiki\/.+/);
  await expect(page.getByRole("heading", { name: "方式B" })).toBeVisible();
});

test("Wiki ページへの質問と回答から Q&A を作り、ページの下に出す（#159）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "Q&A の検証");
  await openWiki(page, "Q&A の検証");
  const createPage = async (title: string) => {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("本文。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  };
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const ask = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
    // 送信の受理までは入力欄にも本文が残るため、実際の発話だけを検証する。
    const sent = side
      .locator("[data-user-message]")
      .getByText(text, { exact: true });
    await expect(sent).toHaveCount(1);
    await expect(sent).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(
      side.getByRole("button", { name: "送信", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  };
  const qas = page.getByRole("region", { name: "Q&A" }).getByRole("listitem");

  await createPage("委託");
  const pageUrl = page.url();
  await expect(qas).toHaveCount(0);
  await askNoteNew(page);
  await ask("委託先に渡すと第三者提供？");
  await expect(qas).toHaveCount(1, { timeout: 10_000 });
  await expect(qas.first()).toContainText("Q: 委託先に渡すと第三者提供？");
  await qas.first().getByRole("button", { name: "回答を開く" }).click();
  await expect(qas.first()).toContainText("文字の回答の要約");

  // 文脈に依存する追加の質問は、何を指すかを補った Q&A になる
  await ask("それはなぜ？");
  await expect(qas).toHaveCount(2, { timeout: 10_000 });
  await expect(qas.nth(1)).toContainText(
    "Q: それはなぜ？（委託先に渡すと第三者提供？ について）",
  );

  // 作成に失敗しても、会話と既存の Q&A はそのまま
  await ask("Q&A失敗する質問");
  await page.waitForTimeout(1500);
  await expect(qas).toHaveCount(2);
  await expect(
    side.getByText("Q&A失敗する質問", { exact: true }),
  ).toBeVisible();

  // サイドチャットを閉じて開き直しても残り、別のページには混ざらない
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await page.reload();
  await expect(qas).toHaveCount(2);
  await createPage("別のページ");
  await expect(qas).toHaveCount(0);
  await page.goto(pageUrl);
  await expect(qas).toHaveCount(2);
});

test("ノートの Q&A は質問だけを並べ、項目ごとに回答と元のスレッドへのリンクを開閉する（#205）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "Q&A 開閉");
  await openWiki(page, "Q&A 開閉");
  for (const [title, body] of [
    ["第三者提供", "本人以外に個人データを渡すこと。"],
    ["委託", "業務を外部に任せること。"],
  ] as const) {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }
  const noteUrl = page.url();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const ask = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
    // 送信の受理までは入力欄にも本文が残るため、実際の発話だけを検証する。
    const sent = side
      .locator("[data-user-message]")
      .getByText(text, { exact: true });
    await expect(sent).toHaveCount(1);
    await expect(sent).toBeVisible();
    await expect(composer).toHaveValue("");
    await expect(
      side.getByRole("button", { name: "送信", exact: true }),
    ).toBeVisible({ timeout: 15_000 });
  };
  const qas = page.getByRole("region", { name: "Q&A" }).getByRole("listitem");
  const answerOf = (index: number) =>
    qas.nth(index).getByText("文字の回答の要約");
  const toggleOf = (index: number) =>
    qas.nth(index).getByRole("button", { name: /^回答を(開く|閉じる)$/ });

  await askNoteNew(page);
  await ask("第三者提供にあたる？");
  await expect(qas).toHaveCount(1, { timeout: 10_000 });

  // 開いた直後は質問だけ。ボタンで回答とリンクを開閉できる（キーボードでも）
  await expect(qas.first()).toContainText("Q: 第三者提供にあたる？");
  await expect(answerOf(0)).toHaveCount(0);
  await expect(toggleOf(0)).toHaveAttribute("aria-expanded", "false");
  await toggleOf(0).click();
  await expect(answerOf(0)).toBeVisible();
  await expect(
    qas.first().getByRole("button", { name: "元のスレッドを開く" }),
  ).toBeVisible();
  await toggleOf(0).press("Enter");
  await expect(answerOf(0)).toHaveCount(0);
  await toggleOf(0).press("Space");
  await expect(answerOf(0)).toBeVisible();

  // 新しい Q&A が足されても、開いた項目は開いたまま。新しい項目は閉じている
  await ask("第三者提供との違いは？");
  await expect(qas).toHaveCount(2, { timeout: 10_000 });
  await expect(answerOf(0)).toBeVisible();
  await expect(toggleOf(1)).toHaveAttribute("aria-expanded", "false");
  await expect(answerOf(1)).toHaveCount(0);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // Q と A の用語（閲覧中のノート自身は除く）に下線。閉じた Q の用語を押しても、開閉状態は変わらない
  const qTerm = qas
    .nth(1)
    .locator("[data-wiki-qa] button[data-wiki-term]", {
      hasText: "第三者提供",
    })
    .first();
  await expect(qTerm).toBeVisible();
  await qTerm.hover();
  await expect(page.getByRole("dialog", { name: "用語の説明" })).toContainText(
    "本人以外に個人データを渡すこと。",
  );
  await qTerm.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane.getByRole("heading", { name: "第三者提供" })).toBeVisible();
  await expect(toggleOf(1)).toHaveAttribute("aria-expanded", "false");
  await expect(answerOf(0)).toBeVisible();
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);

  // 閉じた Q の文を選んでも開閉状態は変わらず、選択部分を引用して質問できる
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
  await selectAnswerText(qas.nth(1).locator("[data-wiki-qa]"), "との違い");
  await expect(popup).toBeVisible();
  await expect(toggleOf(1)).toHaveAttribute("aria-expanded", "false");
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await expect(side.locator("blockquote")).toHaveText("との違い");
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // A の語句から、その Q&A を参照資料にしてノートを作れる
  await selectAnswerText(
    qas.nth(0).locator("[data-wiki-qa]").last(),
    "回答の要約",
  );
  const qaGate = Promise.withResolvers<void>();
  await page.route(
    "**/orpc/wiki/generateFromPage",
    async (route) => {
      await qaGate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await popup.getByRole("button", { name: "ノートを作成" }).click();
  await popup.getByRole("menuitem", { name: "Wikiに作成" }).click();
  try {
    await expect(
      qas.nth(0).locator("[data-wiki-term-pending]", { hasText: "回答の要約" }),
    ).toBeVisible();
  } finally {
    qaGate.resolve();
  }
  await expect(
    qas.nth(0).locator("button[data-wiki-term]", { hasText: "回答の要約" }),
  ).toBeVisible();
  await expect(answerOf(0)).toBeVisible();

  // リンクから元のスレッドを開き、対応する回答へ移る
  await qas.first().getByRole("button", { name: "元のスレッドを開く" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(
    main.getByText("第三者提供にあたる？", { exact: true }),
  ).toBeVisible();
  await page.goto(noteUrl);
  await expect(qas).toHaveCount(2);
  await expect(answerOf(0)).toHaveCount(0);
  for (const remaining of [1, 0]) {
    await qas.first().getByRole("button", { name: "回答を開く" }).click();
    await qas.first().getByRole("button", { name: "Q&A を削除" }).click();
    await page
      .getByRole("dialog", { name: "この Q&A を削除しますか？" })
      .getByRole("button", { name: "削除", exact: true })
      .click();
    await expect(qas).toHaveCount(remaining);
    await page.reload();
    await expect(page.locator("[data-wiki-page-body]")).toBeVisible();
    await expect(qas).toHaveCount(remaining);
  }
  await expect(page.getByRole("region", { name: "Q&A" })).toHaveCount(0);
});

test("ノートの変更履歴・差分・復元、元に戻す / やり直す、回答ごとの取り消し、チェックポイント（#166）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "履歴の検証");
  const body = page.locator("[data-wiki-page-body]");
  const openNote = async (title: string) => {
    await openWiki(page, "履歴の検証");
    await page
      .getByRole("list", { name: "ノート" })
      .getByRole("button", { name: title })
      .click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  };
  const editBody = async (text: string) => {
    await page.getByRole("button", { name: "編集", exact: true }).click();
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(text);
    await page.getByRole("button", { name: "閲覧", exact: true }).click();
    await expect(body).toHaveText(text);
  };

  // 利用者の作成・編集が版として残り、差分を見て任意の版に復元できる
  await openWiki(page, "履歴の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("委託");
  await page.getByRole("textbox", { name: "本文（Markdown）" }).fill("v1");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(body).toHaveText("v1");
  await editBody("v2");
  await page.getByRole("button", { name: "履歴", exact: true }).click();
  const history = page.getByRole("region", { name: "変更履歴" });
  const versions = history.getByRole("list", { name: "版の一覧" });
  await expect(versions.getByRole("listitem")).toHaveCount(2);
  await expect(versions.getByRole("listitem").first()).toContainText(
    "あなたの編集",
  );
  const diff = history.getByTestId("wiki-diff");
  await expect(diff.locator('[data-diff="remove"]')).toHaveText("- v1");
  await expect(diff.locator('[data-diff="add"]')).toHaveText("+ v2");
  await versions
    .getByRole("listitem")
    .last()
    .getByRole("button", { name: /の版に復元$/ })
    .click();
  await expect(body).toHaveText("v1");
  await expect(versions.getByRole("listitem")).toHaveCount(3);
  await expect(versions.getByRole("listitem").first()).toContainText("復元");

  // Wiki 画面で元に戻す・やり直す
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(body).toHaveText("v2");
  await page.getByRole("button", { name: "やり直す", exact: true }).click();
  await expect(body).toHaveText("v1");

  // チェックポイントを作る
  await page.getByRole("button", { name: "チェックポイント" }).click();
  const checkpoints = page.getByRole("dialog", { name: "チェックポイント" });
  await checkpoints
    .getByRole("textbox", { name: "チェックポイントの名前" })
    .fill("整理する前");
  await checkpoints.getByRole("button", { name: "今の状態を残す" }).click();
  await expect(checkpoints.getByRole("listitem")).toHaveCount(1);
  await checkpoints.getByRole("button", { name: "閉じる" }).click();

  // Claude が回答の中で Wiki を変えると、回答ごとにまとめて元に戻せる（前に自動でチェックポイントができる）
  await openTask(page, "履歴の検証");
  await newChat(page);
  const main = page.getByRole("main");
  const undoAnswer = main.getByRole("button", {
    name: "この回答での Wiki の変更を元に戻す",
  });
  await send(page, "Wiki に書く: 委託|Claude が書いた");
  await idle(page);
  await expect(undoAnswer).toHaveCount(1);
  await send(page, "Wiki に書く: 新語|新しいノート");
  await idle(page);
  const chatUrl = page.url();
  await undoAnswer.last().click();
  await expect(
    main.getByRole("button", { name: "この回答での Wiki の変更をやり直す" }),
  ).toBeVisible();
  await openWiki(page, "履歴の検証");
  await expect(
    page.getByRole("list", { name: "ノート" }).getByRole("button", {
      name: "新語",
    }),
  ).toHaveCount(0);
  await openNote("委託");
  await expect(body).toHaveText("Claude が書いた");
  await page.getByRole("button", { name: "履歴", exact: true }).click();
  await expect(versions.getByRole("listitem").first()).toContainText(
    "Claude（書き換え）",
  );
  await expect(
    versions.getByRole("button", { name: "元の回答を開く" }).first(),
  ).toBeVisible();

  // 後から別の変更が入ったノートは、回答の取り消しで上書きしない
  await editBody("あとからの編集");
  await page.goto(chatUrl);
  // 前の回答は閉じているので開く
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await expect(undoAnswer.first()).toBeVisible();
  await undoAnswer.first().click();
  await expect(main.getByRole("alert")).toContainText("上書きしないように");
  await openNote("委託");
  await expect(body).toHaveText("あとからの編集");

  // 削除したノートも履歴から復元できる
  await page.getByRole("button", { name: "ノートを削除" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "削除", exact: true })
    .click();
  // 回答の取り消しで消えた「新語」と合わせて 2 件
  await page.getByText("削除したノート（2）").click();
  await page
    .getByRole("list", { name: "削除したノート" })
    .getByRole("button", { name: "委託" })
    .click();
  await expect(page.getByText("このノートは削除されています。")).toBeVisible();
  await page.getByRole("button", { name: "削除前に復元" }).click();
  await expect(body).toHaveText("あとからの編集");

  // チェックポイントへ戻すと Wiki 全体がその時点に戻り（追加・削除を含む）、元に戻せる
  await page.getByRole("button", { name: "チェックポイント" }).click();
  await expect(checkpoints.getByText("自動", { exact: true })).toHaveCount(2);
  await checkpoints
    .getByRole("button", { name: "「整理する前」の時点に戻す" })
    .click();
  await expect(checkpoints.getByRole("status")).toContainText(
    "「整理する前」の時点に戻しました",
  );
  await checkpoints.getByRole("button", { name: "閉じる" }).click();
  await expect(body).toHaveText("v1");
  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(body).toHaveText("あとからの編集");
});

test("左ペインの検索で、タスク名とノートのタイトル・本文も探し、結果から開ける（#365）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "決済 API のべき等トークン");
  const taskPath = new URL(page.url()).pathname;
  await createTask(page, "旧 API のべき等トークンの廃止");
  await openTaskMenu(page, "旧 API のべき等トークンの廃止", "アーカイブ");
  await openWiki(page, "決済 API のべき等トークン");
  for (const [title, body] of [
    ["べき等トークンキー", "同じリクエストを見分けるための値。"],
    [
      "再送の方針",
      "タイムアウトしたら、同じべき等トークンキーを付けて再送する。",
    ],
  ] as const) {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, level: 2 }),
    ).toBeVisible();
  }
  await newChat(page);
  await send(page, "べき等トークンについて");
  await idle(page);

  const box = page.getByRole("searchbox", { name: "検索" });
  const results = page.getByRole("navigation", { name: "検索結果" });
  const section = (name: string) =>
    results.getByRole("region", { name: new RegExp(`^${name}（`) });
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await box.fill("べき等トークン");
  // 見出しはタスク → ノート → スレッドの順
  await expect(results.getByRole("heading")).toHaveText([
    "タスク（2）",
    "ノート（2）",
    "スレッド（1）",
  ]);
  // タスク: 一致箇所を強調し、アーカイブ済みは印を付ける
  const tasks = section("タスク").getByRole("listitem");
  await expect(tasks).toHaveCount(2);
  await expect(
    tasks.locator("mark", { hasText: "べき等トークン" }),
  ).toHaveCount(2);
  await expect(
    tasks.filter({ hasText: "旧 API のべき等トークンの廃止" }),
  ).toContainText("アーカイブ済み");
  await expect(
    tasks.filter({ hasText: "決済 API のべき等トークン" }),
  ).toContainText("未着手");
  // ノート: タイトルの一致を先に、本文の一致は抜粋を出す
  const notes = section("ノート").getByRole("listitem");
  await expect(notes.first()).toContainText("べき等トークンキー");
  await expect(notes.nth(1)).toContainText("再送の方針");
  await expect(notes.nth(1).locator("mark")).toHaveText("べき等トークン");
  await expect(notes.nth(1)).toContainText(
    "同じべき等トークンキーを付けて再送する",
  );

  // ノートを押すと、その Wiki を参照するタスクの Wiki 画面で開く
  await notes.nth(1).getByRole("button").click();
  await expect(page).toHaveURL(new RegExp(`^.*${taskPath}/wiki/[^/]+$`));
  await expect(
    page.getByRole("heading", { name: "再送の方針", level: 2 }),
  ).toBeVisible();

  // 結果を開いても検索は開いたまま。タスクを押すと、そのタスクの画面を開く
  await expect(box).toHaveValue("べき等トークン");
  await section("タスク")
    .getByRole("button", { name: /決済 API のべき等トークン/ })
    .click();
  await expect(page).toHaveURL(new RegExp(`${taskPath}$`));
  await expect(
    page.getByRole("heading", { name: "決済 API のべき等トークン", level: 1 }),
  ).toBeVisible();
});

test("スレッドをタイトルと本文で検索し、一致した発言へ移動できる", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "ミトコンドリアについて教えて");
  await idle(page);
  await send(page, "細胞小器官の一覧も");
  await idle(page);
  await send(page, "最後に要点をまとめて");
  await idle(page);
  await newChat(page);
  await send(page, "別の話題");
  await idle(page);

  // 検索はアイコンだけで、押すと入力欄が広がる
  const box = page.getByRole("searchbox", { name: "検索" });
  const results = page.getByRole("navigation", { name: "検索結果" });
  await expect(box).toBeHidden();
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await expect(box).toBeFocused();
  await box.fill("小器官");
  // ユーザー発言と、それを繰り返す回答
  await expect(results.locator("mark", { hasText: "小器官" })).toHaveCount(2);
  await expect(
    page.getByRole("navigation", { name: "スレッド一覧" }),
  ).toBeHidden();
  await results
    .getByRole("button", { name: /回答.*了解: 細胞小器官の一覧も/ })
    .click();
  await expect(
    page.getByRole("main").getByText("了解: 細胞小器官の一覧も"),
  ).toBeVisible();
  await expect(
    page
      .locator("[data-message-id]")
      .filter({ hasText: "了解: 細胞小器官の一覧も" }),
  ).toHaveClass(/ring-2/);

  // タイトルも対象。ひらがなとカタカナは区別する
  await box.fill("みとこんどりあ");
  await expect(results).toContainText("見つかりませんでした。");
  await box.fill("ミトコンドリア");
  await expect(
    results
      .getByRole("button", { name: "ミトコンドリアについて教えて" })
      .first(),
  ).toBeVisible();

  // Escape で一覧に戻り、アイコンに畳む
  await box.press("Escape");
  await expect(
    page.getByRole("navigation", { name: "スレッド一覧" }),
  ).toBeVisible();
  await expect(box).toBeHidden();
  await expect(
    page.getByRole("button", { name: "検索", exact: true }),
  ).toBeFocused();
});

test("回答のあとに、5 時間枠の利用率とリセット時刻をメインの入力欄の下に 1 行で出す（#170、#278）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "利用枠");
  await idle(page);
  // ヘッダーではなく、メインのチャットの入力欄の下に出す
  const mainChat = page.getByRole("region", { name: "メインのチャット" });
  const badge = mainChat.getByTestId("rate-limit");
  await expect(badge).toHaveText(/^62% \d\d:\d\d$/);
  await expect(badge).toHaveAccessibleName(
    /^利用枠: 5 時間枠 62%・\d\d:\d\d にリセット$/,
  );
  // 狭い画面でも同じ 1 行の表示
  const viewport = page.viewportSize();
  await page.setViewportSize({ width: 700, height: 740 });
  await expect(badge).toHaveText(/^62% \d\d:\d\d$/);
  if (viewport !== null) await page.setViewportSize(viewport);
  await expect(
    page.locator("main header").getByTestId("rate-limit"),
  ).toHaveCount(0);
  // 押すと、5 時間枠などを含む詳細を開く
  await badge.click();
  const details = page.getByRole("dialog", { name: "利用枠の詳細" });
  await expect(details).toContainText("5 時間枠: 62%");
  await expect(details).toContainText("7 日間枠: 67%");
  await page.keyboard.press("Escape");
  await expect(details).toHaveCount(0);
});

test("左上の「設定」→「一般」で Claude Code の情報とテーマを確かめて変えられる（#170）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const chatUrl = page.url();
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("書きかけ");
  // ヘッダーにはバージョンもテーマの切り替えも出さない
  await expect(page.locator("main header")).not.toContainText("0.0.0-e2e");
  await expect(
    page.getByRole("button", { name: "テーマを切り替える" }),
  ).toHaveCount(0);

  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  const general = page.getByRole("dialog", { name: "一般" });
  await expect(general).toContainText(`monet バージョン${version}`);
  await expect(general).toContainText("バージョン0.0.0-e2e");
  await expect(general).toContainText("契約プランE2E");
  await general.getByRole("radio", { name: "ダーク" }).check();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await general.getByRole("button", { name: "閉じる" }).click();
  await expect(general).toHaveCount(0);
  // 元の会話を開いたまま、入力を続けられる
  expect(page.url()).toBe(chatUrl);
  await expect(input).toHaveValue("書きかけ");

  // テーマは再起動（再読み込み）後も使う
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  await expect(general.getByRole("radio", { name: "ダーク" })).toBeChecked();
  await general.getByRole("radio", { name: "ライト" }).check();
  await expect(page.locator("html")).not.toHaveClass(/dark/);
});

/**
 * 回答の選択ポップアップの「質問」から、続ける先を選ぶ（#222）。
 * 既定は、選んだ回答を起点に新しいサイドチャットで質問する。
 */
const askSelectionIn = async (
  scope: Page | Locator,
  choice = "サイドチャットで質問",
) => {
  const popup = scope.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup
    .getByRole("menu", { name: "引用して続ける先" })
    .getByRole("menuitem", { name: choice })
    .click();
};

/** CSS Custom Highlight API で引いた範囲の文字（#239）。 */
const highlightTexts = (page: Page, name: string) =>
  page.evaluate(
    (highlight) =>
      [...(CSS.highlights.get(highlight) ?? [])].map((range) =>
        (range as Range).toString(),
      ),
    name,
  );

/** 引用した範囲の下線（範囲の文字）の中心の座標。下線を押す・ポインターを重ねるのに使う。 */
const highlightPoint = (page: Page, name: string) =>
  page.evaluate((highlight) => {
    const range = [...(CSS.highlights.get(highlight) ?? [])][0] as Range;
    range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    const rect = range.getClientRects()[0];
    if (rect === undefined) throw new Error("no rect");
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }, name);

test("サイドチャットで質問した範囲は、生成中にペインを閉じても生成中の下線を出し、終わると通常の下線に戻る（#359）", async ({
  page,
}) => {
  await open(page);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await newChat(page);
  await send(page, "引用元を探す質問");
  await idle(page);

  await selectAnswerText(
    page.locator("[data-assistant-message]").last(),
    "探す質問",
  );
  await askSelectionIn(page);
  await sideInput.fill("ゆっくり説明して");
  await sideInput.press("Enter");
  // 送った直後から、生成中の下線を引く
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote-generating"))
    .toEqual(["探す質問"]);
  expect(await highlightTexts(page, "monet-side-quote")).toEqual([]);
  // 生成中にペインを閉じても残る
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(side).toHaveCount(0);
  expect(await highlightTexts(page, "monet-side-quote-generating")).toEqual([
    "探す質問",
  ]);
  const generating = page.locator("[data-quote-generating]");
  await expect(generating).toHaveCount(1);
  expect(
    await generating.evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("monet-quote-generating");
  // 背景は本文が読めるよう半透明（CSS のバンドルで不透明な色に置き換わっていない）
  const glowAlpha = () =>
    generating.evaluate((el) => {
      const color = getComputedStyle(el).getPropertyValue(
        "--quote-generating-glow",
      );
      const alpha =
        /\/\s*([\d.]+)\)\s*$/.exec(color) ??
        /rgba\([^)]*,\s*([\d.]+)\)/.exec(color);
      return alpha === null ? 1 : Number(alpha[1]);
    });
  expect(await glowAlpha()).toBeLessThan(0.5);
  // 動きを減らす設定では、明滅させずに背景を塗る
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(
    await generating.evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");
  const still = await glowAlpha();
  expect(still).toBeGreaterThan(0.1);
  expect(still).toBeLessThan(0.5);
  await page.emulateMedia({ reducedMotion: null });

  // 生成中の下線でも、ポインターでプレビューし、押してサイドチャットを開き直せる
  const point = await highlightPoint(page, "monet-side-quote-generating");
  await page.mouse.move(point.x, point.y);
  await expect(page.getByRole("tooltip")).toContainText("ゆっくり説明して");
  await page.mouse.click(point.x, point.y);
  await expect(side).toHaveCount(1);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 生成が終わると、通常の紫の破線に戻る
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote"), { timeout: 15_000 })
    .toEqual(["探す質問"]);
  expect(await highlightTexts(page, "monet-side-quote-generating")).toEqual([]);
  await expect(generating).toHaveCount(0);
});

test("サイドチャットの引用からメインの引用元へ移れ、メインの回答の引用した箇所からサイドチャットを開ける（#239）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const closeSide = side.getByRole("button", {
    name: "サイドチャットを閉じる",
  });
  const branches = branchMenu(page);

  await newChat(page);
  await send(page, "最初の話題");
  await idle(page);
  await send(page, "引用元を探す質問");
  await idle(page);

  // 回答の一部を引用してサイドチャットで質問する
  await selectAnswerText(
    page.locator("[data-assistant-message]").last(),
    "探す質問",
  );
  await askSelectionIn(page);
  await sideInput.fill("どういう意味？");
  await sideInput.press("Enter");
  await expect(side.getByText(/^了解: 以下は/)).toBeVisible();

  // メインの回答の、引用した箇所に下線を引く
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote"))
    .toEqual(["探す質問"]);
  await closeSide.click();
  await expect(side).toHaveCount(0);

  // 下線を押すと、そのサイドチャットを開く
  const point = await page.evaluate(() => {
    const range = [
      ...(CSS.highlights.get("monet-side-quote") ?? []),
    ][0] as Range;
    range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    const rect = range.getClientRects()[0];
    if (rect === undefined) throw new Error("no rect");
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  // 下線にポインターを重ねると、そのサイドチャットで最初に送った質問をプレビューする（#266）
  const preview = page.getByRole("tooltip");
  await page.mouse.move(point.x, point.y);
  await expect(preview).toContainText("どういう意味？");
  // 離れるとプレビューを閉じる
  await page.mouse.move(point.x, point.y - 200);
  await expect(preview).toHaveCount(0);
  // 分岐メニューに紫の破線の説明は出さない
  await page
    .locator("[data-assistant-message]")
    .last()
    .locator('button[aria-label="ここから分岐"]')
    .click();
  await expect(
    page.getByText("本文の紫の破線は、サイドで質問した箇所です。", {
      exact: false,
    }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.mouse.move(point.x, point.y);
  await expect(preview).toContainText("どういう意味？");
  await page.mouse.click(point.x, point.y);
  await expect(preview).toHaveCount(0);
  await expect(side.getByText(/^了解: 以下は/)).toBeVisible();

  // サイドチャットの引用から、メインの引用元を示す
  await side.getByRole("button", { name: "引用元を表示" }).click();
  await expect
    .poll(() => highlightTexts(page, "monet-quote-focus"))
    .toEqual(["探す質問"]);
  await expect
    .poll(() => highlightTexts(page, "monet-quote-focus"), { timeout: 5000 })
    .toEqual([]);
  await closeSide.click();

  // 引用元より前から分岐した会話をメインで開いていると、引用元の会話を開けるよう知らせる
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await send(page, "別の流れ");
  await idle(page);
  await expect(branches.trigger).toContainText("別の流れ");
  await branches.openSide("どういう意味？");
  await side.getByRole("button", { name: "引用元を表示" }).click();
  await expect(side.getByRole("status")).toContainText(
    "引用元は、メインで開いている会話にありません。",
  );
  await side
    .getByRole("button", { name: "引用元の会話をメインで開く" })
    .click();
  await expect(branches.trigger).toContainText("元の会話");
  await expect
    .poll(() => highlightTexts(page, "monet-quote-focus"))
    .toEqual(["探す質問"]);
});

/**
 * 回答の中の text と一致する文字だけを選ぶ。用語の下線などで要素が分かれていても選べる。
 * last なら、最後に出てくるものを選ぶ。
 */
const selectAnswerText = (answer: Locator, text: string, last = false) =>
  answer.evaluate(
    (root, [target, fromEnd]) => {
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
      const at = fromEnd ? all.lastIndexOf(target) : all.indexOf(target);
      if (at < 0) throw new Error(`text not found: ${target}`);
      const locate = (offset: number, end: boolean) => {
        const found = nodes.findLast(({ node, start }) =>
          end
            ? start < offset &&
              offset <= start + (node.textContent?.length ?? 0)
            : start <= offset,
        );
        if (found === undefined) throw new Error(`text not found: ${target}`);
        return { node: found.node, offset: offset - found.start };
      };
      const from = locate(at, false);
      const to = locate(at + target.length, true);
      const range = document.createRange();
      range.setStart(from.node, from.offset);
      range.setEnd(to.node, to.offset);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    },
    [text, last] as const,
  );

test("回答の選択範囲から AI で Wiki のページを作り、チャットに留まったまま用語として表示する", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  const createPage = popup.getByRole("button", { name: "ノートを作成" });
  const lastAnswer = page.locator("[data-assistant-message]").last();

  // 未所属スレッドでは「このスレッドだけに作成」だけが選べる（#407）
  await newChat(page);
  await send(page, "分散トランザクション");
  await idle(page);
  await selectLastAnswerParagraph(page);
  await expect(createPage).toBeEnabled();
  await createPage.click();
  const createMenu = popup.getByRole("menu", { name: "ノートの作成先" });
  await expect(createMenu.getByRole("menuitem")).toHaveText([
    "このスレッドだけに作成",
  ]);

  await createTask(page, "ページ作成の検証");
  await newChat(page);
  await send(page, "冪等性キーの使い方");
  await expect(main.getByText("了解: 冪等性キーの使い方")).toBeVisible();
  await idle(page);
  const chatPath = new URL(page.url()).pathname;
  const messageInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await messageInput.fill("まだ送っていない質問");

  // 語句を選んで「Wikiに作成」を選ぶと、画面を移らずに生成中の表示になり、できたら用語になる
  await selectAnswerText(lastAnswer, "冪等性キー");
  await createPage.click();
  await popup.getByRole("menuitem", { name: "Wikiに作成" }).click();
  const generating = main.locator("[data-wiki-term-pending]", {
    hasText: "冪等性キー",
  });
  await expect(generating).toBeVisible();
  // 背景の光が流れる（@keyframes がバンドル後も残っている。#165）
  const glowPosition = () =>
    generating.evaluate((el) => getComputedStyle(el).backgroundPosition);
  const firstPosition = await glowPosition();
  await expect.poll(glowPosition, { timeout: 800 }).not.toBe(firstPosition);
  // 動きを減らす設定では、止まった背景色で作成中と分かる
  await page.emulateMedia({ reducedMotion: "reduce" });
  const reduced = await generating.evaluate((el) => {
    const style = getComputedStyle(el);
    return { animation: style.animationName, color: style.backgroundColor };
  });
  expect(reduced.animation).toBe("none");
  expect(reduced.color).not.toBe("rgba(0, 0, 0, 0)");
  await page.emulateMedia({ reducedMotion: null });
  await expect(page).toHaveURL(new RegExp(`${chatPath}$`));
  const term = main.locator("button[data-wiki-term]", {
    hasText: "冪等性キー",
  });
  await expect(term).toBeVisible();
  await expect(generating).toHaveCount(0);
  await expect(messageInput).toHaveValue("まだ送っていない質問");
  // 用語をクリックすると、作ったページが右側のペインで開く
  await term.click();
  const pane = page.getByRole("complementary", { name: "ノート" });
  await expect(pane).toContainText("冪等性キー は回答に出てきた語。");
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(pane).toHaveCount(0);

  // 同じ名前のページがあれば、作らずに知らせる
  await selectAnswerText(lastAnswer, "冪等性キー");
  await createPage.click();
  await popup.getByRole("menuitem", { name: "Wikiに作成" }).click();
  await expect(
    main.getByRole("status").filter({
      hasText: "「冪等性キー」のノートはすでにあります。",
    }),
  ).toBeVisible();

  // 生成に失敗したら、生成中の表示を消してエラーを出す
  await send(page, "失敗する語句");
  await expect(main.getByText("了解: 失敗する語句")).toBeVisible();
  await idle(page);
  await selectAnswerText(lastAnswer, "失敗する語句");
  await createPage.click();
  await popup.getByRole("menuitem", { name: "Wikiに作成" }).click();
  await expect(
    main.getByRole("alert").filter({
      hasText: "「失敗する語句」のノートを作成できませんでした。",
    }),
  ).toBeVisible();
  await expect(main.locator("[data-wiki-term-pending]")).toHaveCount(0);
  await expect(
    main.locator("button[data-wiki-term]", { hasText: "失敗する語句" }),
  ).toHaveCount(0);

  // 作ったページは Wiki に、元の回答から自動で作成したページとして載っている
  await openWiki(page, "ページ作成の検証");
  await page.getByRole("button", { name: "冪等性キー", exact: true }).click();
  await expect(page.getByRole("heading", { name: "冪等性キー" })).toBeVisible();
  await expect(
    page.getByText("回答から自動で作成したノートです"),
  ).toBeVisible();
  await expect(page.getByText("生成したページ。")).toBeVisible();
});

test("ノートの新しい会話と前の会話を選び、質問の履歴を見られる（#699）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "レビューの記録");
  await openWiki(page, "レビューの記録");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("レビュー手順");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("提出先を確認する。\n\n照合ログを残す。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "レビュー手順" }),
  ).toBeVisible();
  const menu = page.getByRole("menu", { name: "質問先を選択" });
  const toggle = page.getByRole("button", { name: "このノートについて質問" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const questions = side.locator("[data-user-message]");
  const close = side.getByRole("button", { name: "サイドチャットを閉じる" });
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
  const qas = page.getByRole("region", { name: "Q&A" });
  const body = page.locator("[data-wiki-page-body]");
  const sendNote = async (text: string) => {
    await openSideComposer(side);
    await input.fill(text);
    await input.press("Enter");
    await expect(questions).toContainText([text]);
    await expect(
      side.getByRole("button", { name: "送信", exact: true }),
    ).toBeVisible();
  };
  const chooseQuote = async (text: string, label: string) => {
    await body.getByText(text, { exact: true }).selectText();
    await popup.getByRole("button", { name: "質問", exact: true }).click();
    await popup.getByRole("menuitem", { name: label, exact: true }).click();
  };

  await toggle.click();
  await expect(
    menu.getByRole("menuitem", { name: /^前の会話に続ける/ }),
  ).toHaveCount(0);
  await menu.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await input.fill("書きかけの質問");
  await askNoteNew(page);
  await expect(side).toHaveCount(1);
  await expect(input).toHaveValue("書きかけの質問");
  await sendNote("提出先はどこですか");
  await expect(qas.getByText(/提出先はどこですか/)).toBeVisible();

  await chooseQuote("照合ログを残す。", "新しいチャットで質問");
  await expect(questions).toHaveCount(0);
  await expect(side.locator("blockquote")).toHaveText("照合ログを残す。");
  await sendNote("照合ログの保存先はどこですか");
  await expect(qas.getByText(/照合ログの保存先はどこですか/)).toBeVisible();
  await expect(questions).toHaveCount(1);

  await chooseQuote("提出先を確認する。", "前の会話に続ける");
  await expect(questions).toContainText(["照合ログの保存先はどこですか"]);
  await expect(side.locator("blockquote").last()).toHaveText(
    "提出先を確認する。",
  );
  await close.click();
  await expect(questions).toContainText(["提出先はどこですか"]);
  await close.click();

  await toggle.click();
  await expect(
    menu.getByRole("menuitem", { name: /^前の会話に続ける/ }),
  ).toHaveCount(2);
  await expect
    .poll(() =>
      menu.evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const column = element
          .closest("[data-column]")
          ?.getBoundingClientRect();
        return (
          column !== undefined &&
          bounds.left >= column.left &&
          bounds.right <= column.right
        );
      }),
    )
    .toBe(true);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "質問の履歴を開く" }),
  ).toHaveCount(0);
  await toggle.click();
  await menu.getByRole("menuitem", { name: "質問の履歴を開く" }).click();
  const history = page.getByRole("menu", { name: "質問の履歴を開く" });
  await expect(
    history.getByRole("menuitem").filter({ hasNotText: "質問先に戻る" }),
  ).toHaveCount(2);
  await history.getByRole("menuitem", { name: /提出先はどこですか/ }).click();
  await expect(questions).toContainText(["提出先はどこですか"]);
});

test("Wiki の個別ページで質問し、リロードやページ削除のあとも履歴を開ける", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "ページ質問の検証");
  await openWiki(page, "ページ質問の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  const title = "委譲手順";
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("管理者に確認する。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
  const url = page.url();

  const ask = page.getByRole("button", { name: "このノートについて質問" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const close = side.getByRole("button", { name: "サイドチャットを閉じる" });
  const send = async (text: string) => {
    await openSideComposer(side);
    await composer.fill(text);
    await composer.press("Enter");
  };
  await askNoteNew(page);
  await expect(
    side.locator("header").getByText(title, { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText("管理者に確認する。", { exact: true }),
  ).toBeVisible();
  await send("要約して");
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    `出典 1: Wiki「${title}」`,
  );
  await expect(page).toHaveURL(url);
  await close.click();
  await expect(ask).toBeFocused();

  await page.reload();
  await askNoteContinue(page);
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    `出典 1: Wiki「${title}」`,
  );
  await send("具体的には？");
  const sent = side
    .locator("[data-user-message]")
    .getByText("具体的には？", { exact: true });
  await expect(sent).toHaveCount(1);
  await expect(sent).toBeVisible();
  await expect(composer).toHaveValue("");
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    `出典 1: Wiki「${title}」`,
  );
  await expect(side.getByRole("button", { name: "回答を開く" })).toBeVisible();

  await page.getByRole("button", { name: "ノートを削除" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "削除", exact: true })
    .click();
  // 削除したノートは変更履歴から復元できる（#180）
  await expect(
    page.getByText("このノートは削除されています。変更履歴から復元できます。"),
  ).toBeVisible();
  await close.click();
  await page.reload();
  await page.getByRole("button", { name: "質問の履歴を開く" }).click();
  await expect(side.getByText("具体的には？", { exact: true })).toBeVisible();
  const rejectedQuestion = "削除後の質問";
  await send(rejectedQuestion);
  // 送信の拒否通知まで待つ。参照不可と下書き保持の2つの警告は同時に表示される。
  await expect(
    side.getByRole("alert").filter({
      hasText: "質問を送信できませんでした。下書きは残っています。",
    }),
  ).toBeVisible();
  await expect(
    side.getByRole("alert").filter({
      hasText:
        "このノートを参照できません。削除されたか、このタスクの Wiki に属していません。",
    }),
  ).toBeVisible();
  await expect(composer).toHaveValue(rejectedQuestion);
  const rejectedMessage = side
    .locator("[data-user-message]")
    .getByText(rejectedQuestion, { exact: true });
  await expect(rejectedMessage).toHaveCount(0);
  await close.click();
  await page.reload();
  await page.getByRole("button", { name: "質問の履歴を開く" }).click();
  await expect(side.getByText("具体的には？", { exact: true })).toBeVisible();
  await expect(rejectedMessage).toHaveCount(0);
});

test("サイドパネルの Wiki ノートから質問し、Wiki 本画面で履歴を開ける（#346）", async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 1560, height: 900 });
  await createTask(page, "運用手順");
  await openWiki(page, "運用手順");
  await page.getByRole("button", { name: "新しいノート" }).click();
  const title = "復旧手順";
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("復旧前にバックアップの日時を確認する。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: title })).toBeVisible();

  await openTask(page, "運用手順");
  await newChat(page);
  await send(page, "復旧手順 を教えて");
  await idle(page);
  await page
    .locator("button[data-wiki-term]")
    .filter({ hasText: title })
    .last()
    .click();

  const note = page.getByRole("complementary", { name: "ノート" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await askNoteNew(note);
  await expect(composer).toBeFocused();
  await expect(note).toBeVisible();

  const question = "復旧前に何を確認しますか？";
  await composer.fill(question);
  await composer.press("Enter");
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    `出典 1: Wiki「${title}」`,
  );
  await expect(side.getByText(question, { exact: true })).toBeVisible();
  // グラフを開き直してもノートの名前と質問が別々に表示される（#871）。
  const graph = page.getByRole("region", { name: "分岐・経路グラフ" });
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    await palette.getByRole("combobox").fill("分岐・経路グラフ");
    await palette
      .getByRole("option", { name: /分岐・経路グラフを表示/ })
      .click();
    await expect(
      graph.locator('[data-graph-kind="side-chat"]').first(),
    ).toContainText(question);
    await expect(graph).toContainText(`ノート「${title}」`);
    await page.keyboard.press("Escape");
  }
  await askNoteContinue(note);
  await expect(composer).toBeFocused();
  await expect(side).toHaveCount(1);

  await note.getByRole("button", { name: "Wiki で開く" }).click();
  await askNoteContinue(page);
  await expect(composer).toBeFocused();
  await expect(side.getByText(question, { exact: true })).toBeVisible();
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    `出典 1: Wiki「${title}」`,
  );
});

test("Wiki ページの本文の選択範囲から、ページを作ったり引用して質問したりできる", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "本文選択の検証");
  await openWiki(page, "本文選択の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("決済 API");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("決済 API は冪等性キーを受け取る。\n\n再送しても二重に課金しない。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "決済 API" })).toBeVisible();
  const url = page.url();
  const body = page.locator("[data-wiki-page-body]");
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });

  // 語句を選んでページを作ると、画面を移らずに知らせ、作ったページを開ける
  await selectAnswerText(body, "冪等性キー");
  const gate = Promise.withResolvers<void>();
  await page.route(
    "**/orpc/wiki/generateFromPage",
    async (route) => {
      await gate.promise;
      await route.continue();
    },
    { times: 1 },
  );
  await popup.getByRole("button", { name: "ノートを作成" }).click();
  await popup.getByRole("menuitem", { name: "Wikiに作成" }).click();
  try {
    await expect(
      body.locator("[data-wiki-term-pending]", { hasText: "冪等性キー" }),
    ).toBeVisible();
  } finally {
    gate.resolve();
  }
  const created = body.locator("button[data-wiki-term]", {
    hasText: "冪等性キー",
  });
  await expect(created).toBeVisible();
  await expect(body.locator("[data-wiki-term-pending]")).toHaveCount(0);
  await expect(
    page.getByText("「冪等性キー」のノートを作成しました。"),
  ).toHaveCount(0);
  await expect(page).toHaveURL(url);
  await page.getByRole("button", { name: "ノート一覧を開く" }).click();
  await expect(
    page
      .getByRole("navigation", { name: "ノート一覧" })
      .getByRole("button", { name: "冪等性キー" }),
  ).toBeVisible();
  await created.click();
  await expect(page.getByRole("heading", { name: "冪等性キー" })).toBeVisible();
  await expect(page.getByText("冪等性キー は回答に出てきた語。")).toBeVisible();

  // 選んだ部分を引用して質問すると、引用付きでサイドチャットに送れる
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "決済 API" })).toBeVisible();
  await selectAnswerText(body, "二重に課金しない");
  await popup.getByRole("button", { name: "質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await expect(side.locator("blockquote")).toHaveText("二重に課金しない");
  await expect(composer).toBeFocused();
  await composer.fill("なぜ？");
  await composer.press("Enter");
  // 回答のあとに同じ文言の段落（ノートの Q&A など）も出ることがあるので、最初の 1 つで確かめる
  await expect(side.getByText("なぜ？", { exact: true }).first()).toBeVisible();
  await expect(side.locator("blockquote")).toHaveText("二重に課金しない");
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    "出典 1: Wiki「決済 API」",
  );

  // 開いたまま別の部分を選ぶと、次の質問に添える引用になり、外すこともできる
  await selectAnswerText(body, "冪等性キーを受け取る");
  await popup.getByRole("button", { name: "質問" }).click();
  await popup.getByRole("menuitem", { name: "前の会話に続ける" }).click();
  await expect(side.locator("blockquote")).toHaveCount(2);
  await expect(side.locator("blockquote").last()).toHaveText(
    "冪等性キーを受け取る",
  );
  await expect(composer).toBeFocused();
  await side.getByRole("button", { name: "引用を外す" }).click();
  await expect(side.locator("blockquote")).toHaveCount(1);
});

test("ノートの本文を引用して質問した範囲に、生成中の下線と通常の下線を引く（Wiki 画面・サイドパネル。#359）", async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 1560, height: 900 });
  await createTask(page, "引用の下線");
  await openWiki(page, "引用の下線");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("決済 API");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill(
      "決済 API は冪等性キーを受け取る。\n\n再送しても二重に課金しない。冪等性キーは 24 時間保持する。",
    );
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "決済 API" })).toBeVisible();
  const popup = page.getByRole("toolbar", { name: "選択範囲の操作" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const closeSide = side.getByRole("button", {
    name: "サイドチャットを閉じる",
  });
  const generating = page.locator(
    "[data-wiki-page-body][data-quote-generating]",
  );

  // Wiki 画面: 送った直後から生成中の下線を引き、サイドチャットを閉じても残る
  await selectAnswerText(
    page.locator("[data-wiki-page-body]"),
    "二重に課金しない",
  );
  await popup.getByRole("button", { name: "質問" }).click();
  await composer.fill("ゆっくり説明して");
  await composer.press("Enter");
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote-generating"))
    .toEqual(["二重に課金しない"]);
  await closeSide.click();
  await expect(side).toHaveCount(0);
  expect(await highlightTexts(page, "monet-side-quote-generating")).toEqual([
    "二重に課金しない",
  ]);
  await expect(generating).toHaveCount(1);
  expect(
    await generating.evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("monet-quote-generating");
  // 生成中でも、ポインターで質問をプレビューし、押してサイドチャットを開き直せる
  let point = await highlightPoint(page, "monet-side-quote-generating");
  await page.mouse.move(point.x, point.y);
  await expect(page.getByRole("tooltip")).toContainText("ゆっくり説明して");
  await page.mouse.click(point.x, point.y);
  await expect(
    side.getByText("ゆっくり説明して", { exact: true }),
  ).toBeVisible();
  await closeSide.click();
  // 生成が終わると、通常の下線に戻る
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote"), { timeout: 15_000 })
    .toEqual(["二重に課金しない"]);
  expect(await highlightTexts(page, "monet-side-quote-generating")).toEqual([]);
  await expect(generating).toHaveCount(0);

  // サイドパネル: チャットの用語から開いたノートにも、引用した範囲の下線を引く
  await openTask(page, "引用の下線");
  await newChat(page);
  await send(page, "決済 API を教えて");
  await idle(page);
  await page
    .locator("[data-assistant-message] button[data-wiki-term]", {
      hasText: "決済 API",
    })
    .last()
    .click();
  const note = page.getByRole("complementary", { name: "ノート" });
  const noteBody = note.locator("[data-wiki-page-body]");
  await expect(noteBody).toBeVisible();
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote"))
    .toEqual(["二重に課金しない"]);
  // パネルで別の範囲を引用して質問すると、その範囲だけ生成中の下線にする。
  // 同じ語句が 2 か所にあっても、選んだ方（2 段落目）に引く
  await selectAnswerText(noteBody, "冪等性キー", true);
  await note
    .getByRole("toolbar", { name: "選択範囲の操作" })
    .getByRole("button", { name: "質問" })
    .click();
  await note.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await composer.fill("ゆっくり教えて");
  await composer.press("Enter");
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote-generating"))
    .toEqual(["冪等性キー"]);
  expect(
    await page.evaluate(
      () =>
        (
          [
            ...(CSS.highlights.get("monet-side-quote-generating") ?? []),
          ][0] as Range
        ).startContainer.textContent,
    ),
  ).toContain("24 時間");
  expect(await highlightTexts(page, "monet-side-quote")).toEqual([
    "二重に課金しない",
  ]);
  await closeSide.click();
  await expect(side).toHaveCount(0);
  point = await highlightPoint(page, "monet-side-quote-generating");
  await page.mouse.move(point.x, point.y);
  await expect(page.getByRole("tooltip")).toContainText("ゆっくり教えて");
  await page.mouse.click(point.x, point.y);
  await expect(side.getByText("ゆっくり教えて", { exact: true })).toBeVisible();
  await expect
    .poll(async () => (await highlightTexts(page, "monet-side-quote")).sort(), {
      timeout: 15_000,
    })
    .toEqual(["二重に課金しない", "冪等性キー"].sort());
  expect(await highlightTexts(page, "monet-side-quote-generating")).toEqual([]);
});

test("タスク限定 Wiki を使い、環境の Wiki と切り替えられる（#332）", async ({
  page,
}) => {
  await open(page);
  const openTaskWiki = async (taskName: string) => {
    await openTask(page, taskName);
    await page
      .getByRole("main")
      .getByRole("button", { name: "Wiki を開く", exact: true })
      .click();
    await expect(page).toHaveURL(/\/wiki$/);
  };
  await createTask(page, "リリース");
  await openTaskWiki("リリース");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("チーム共有");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("チーム全体で使用する手順。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "チーム共有" })).toBeVisible();

  const switchWiki = async (enabled: boolean) => {
    await openTaskMenu(page, "リリース", "タスクの設定");
    const settings = page.getByRole("dialog", { name: "タスクの設定" });
    const radio = settings.getByRole("radio", {
      name: enabled ? "タスク限定 Wiki" : "環境の Wiki",
    });
    await radio.check();
    await expect(radio).toBeChecked();
    await expect(radio).toBeEnabled();
    await settings.getByRole("button", { name: "閉じる" }).first().click();
  };
  await switchWiki(true);
  await openTaskWiki("リリース");
  const notes = page.getByRole("navigation", { name: "ノート一覧" });
  await expect(notes.getByRole("button", { name: "チーム共有" })).toHaveCount(
    0,
  );
  await newChat(page);
  await send(page, "Wiki に書く: 検証メモ|このタスク限定の記録");
  await idle(page);
  await openTaskWiki("リリース");
  await expect(notes.getByRole("button", { name: "検証メモ" })).toBeVisible();

  await rowAction(
    environmentRow(page, "リリース"),
    "環境「リリース」の Wiki を開く",
  );
  await expect(page).toHaveURL(/\/environment-wiki$/);
  await expect(notes.getByRole("button", { name: "チーム共有" })).toBeVisible();
  await expect(notes.getByRole("button", { name: "検証メモ" })).toHaveCount(0);

  await notes.getByRole("button", { name: "チーム共有" }).click();
  await askNoteNew(page);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const composer = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await composer.fill("内容は？");
  await composer.press("Enter");
  await expect(side.locator("a[data-wiki-page]:visible")).toHaveAccessibleName(
    "出典 1: Wiki「チーム共有」",
  );

  await createTask(page, "移動先");
  await openTaskWiki("移動先");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("移動先の共有ノート");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "移動先の共有ノート" }),
  ).toBeVisible();
  await openTaskMenu(page, "リリース", "タスクの設定");
  const settings = page.getByRole("dialog", { name: "タスクの設定" });
  const environment = settings.getByRole("combobox", { name: "タスクの環境" });
  await environment.selectOption({ label: "移動先" });
  await expect(environment.locator("option:checked")).toHaveText("移動先");
  await settings.getByRole("button", { name: "閉じる" }).first().click();
  await openTaskWiki("リリース");
  await expect(notes.getByRole("button", { name: "検証メモ" })).toBeVisible();

  await switchWiki(false);
  await openTaskWiki("リリース");
  await expect(
    notes.getByRole("button", { name: "移動先の共有ノート" }),
  ).toBeVisible();
  await expect(notes.getByRole("button", { name: "検証メモ" })).toHaveCount(0);
  await switchWiki(true);
  await openTaskWiki("リリース");
  await notes.getByRole("button", { name: "検証メモ" }).click();
  await expect(
    page.getByText("このタスク限定の記録", { exact: true }),
  ).toBeVisible();
});

test("環境のタスクは Wiki を共有し、サイドバーで環境ごとにまとまる", async ({
  page,
}) => {
  await open(page);
  const taskNames = (environment: string) =>
    environmentItem(page, environment).locator(
      "li[data-task-id] > div.group > button:not([aria-expanded])",
    );

  // 1 つ目は新しい環境で作り、Wiki にページを書く
  await createTask(page, "共有元");
  await openWiki(page, "共有元");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("共有用語");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "共有用語" })).toBeVisible();

  // 2 つ目は環境の行から作ると、その環境に入る
  await rowAction(
    environmentRow(page, "共有元"),
    "環境「共有元」に新しいタスク",
  );
  await page.getByRole("textbox", { name: "タスクの名前" }).fill("共有先");
  await expect(
    page
      .getByRole("combobox", { name: "タスクの環境" })
      .locator("option:checked"),
  ).toHaveText("共有元");
  await page.getByRole("button", { name: "作成" }).click();
  await expect(taskNames("共有元")).toHaveText(["共有元", "共有先"]);

  // 同じページが見え、概要から参照しているタスクが分かる（#213）
  await openWiki(page, "共有元");
  await expect(page.getByRole("button", { name: "共有用語" })).toBeVisible();
  const header = page.locator("main > header");
  await header.getByRole("button", { name: "Wiki の概要" }).click();
  const overview = page.getByRole("dialog", { name: "Wiki の概要" });
  await expect(overview).toContainText("回答からの用語ノートの自動作成: オン");
  const referencing = overview.getByRole("list", {
    name: "この Wiki を参照しているタスク",
  });
  await expect(referencing).toHaveCount(0);
  await overview
    .getByRole("button", { name: "2件の参照しているタスクがあります" })
    .click();
  await expect(referencing.getByRole("button")).toHaveText([
    "共有元",
    "共有先",
  ]);
  // 押すとそのタスクを開く
  await referencing.getByRole("button", { name: "共有先" }).click();
  await expect(overview).toHaveCount(0);
  await expect(header).toContainText("共有先");
  await expect(header.getByRole("button", { name: "Wiki の概要" })).toHaveCount(
    0,
  );
  await openWiki(page, "共有元");
  // 操作ボタンはヘッダーの右側に並び、本文側の見出しと説明は出さない
  for (const name of [
    "元に戻す",
    "やり直す",
    "チェックポイント",
    "新しいノート",
  ]) {
    await expect(header.getByRole("button", { name })).toBeVisible();
  }
  await expect(page.getByRole("heading", { name: "Wiki: 共有元" })).toHaveCount(
    0,
  );
  await expect(page.getByText("と共有している Wiki")).toHaveCount(0);

  // 3 つ目は別の環境になる
  await createTask(page, "別の環境");
  await expect(taskNames("別の環境")).toHaveText(["別の環境"]);

  // まとめるのをやめると、タスクが環境の下ではなく平らに並ぶ（リロードしても保たれる）
  await expect.poll(() => currentGrouping(page)).toBe("environment");
  await setGrouping(page, "まとめない");
  await expect(environmentRow(page, "共有元")).toHaveCount(0);
  for (const name of ["共有元", "共有先", "別の環境"]) {
    await expect(
      sidebarTree(page)
        .locator(":scope > ul > li[data-task-id]")
        .filter({ has: rowMatching(page, `「${name}」の概要を開く`) }),
    ).toHaveCount(1);
  }
  await expect.poll(() => currentGrouping(page)).toBe("none");
  await page.reload();
  await expect(taskRow(page, "共有先")).toBeVisible();
  await setGrouping(page, "環境ごと");
  await expect(taskNames("共有元")).toHaveText(["共有元", "共有先"]);

  // 環境の行を押すと、その下のタスクを開閉する（リロードしても保たれる）
  const sharedToggle = environmentRow(page, "共有元").locator(
    ":scope > button[aria-expanded]",
  );
  await sharedToggle.click();
  await expect(taskRow(page, "共有先")).toHaveCount(0);
  await expect.poll(() => currentGrouping(page)).toBe("environment");
  await page.reload();
  await expect(sharedToggle).toHaveAttribute("aria-expanded", "false");
  await sharedToggle.click();
  await expect(taskNames("共有元")).toHaveText(["共有元", "共有先"]);

  // 環境の設定: 無いディレクトリは保存できない。フォルダを選んで追加し、名前と Wiki の名前を変える
  await openEnvironmentMenu(page, "共有元", "環境の設定");
  const settings = page.getByRole("dialog", { name: "環境の設定" });
  const directories = settings.getByRole("list", {
    name: "環境のディレクトリ",
  });
  await expect(directories.locator("[data-directory]")).toHaveAttribute(
    "data-directory",
    "/e2e",
  );
  await settings.getByRole("button", { name: "/e2e を外す" }).click();
  await settings
    .getByRole("textbox", { name: "追加するディレクトリのパス" })
    .fill("/no/such/directory");
  await settings.getByRole("button", { name: "追加", exact: true }).click();
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings.getByRole("alert")).toContainText(
    "ディレクトリが見つかりません: /no/such/directory",
  );
  await settings
    .getByRole("button", { name: "/no/such/directory を外す" })
    .click();
  await settings.getByRole("button", { name: "選ぶ" }).click();
  await expect(directories.getByRole("listitem")).toHaveCount(1);
  const picked =
    (await directories
      .locator("[data-directory]")
      .first()
      .getAttribute("data-directory")) ?? "";
  expect(picked).not.toBe("");
  await settings.getByRole("textbox", { name: "環境の名前" }).fill("共通環境");
  await settings
    .getByRole("textbox", { name: "Wiki の名前" })
    .fill("共通用語集");
  await settings.getByRole("button", { name: "保存", exact: true }).click();
  await expect(settings).toHaveCount(0);
  await expect(taskNames("共通環境")).toHaveText(["共有元", "共有先"]);
  await openWiki(page, "共通環境");
  await expect(page.locator("main header")).toContainText("Wiki: 共通用語集");

  // 環境のスレッドは、選んだディレクトリで動く
  await rowAction(taskRow(page, "共有先"), "「共有先」に新しいスレッド");
  await expect(page).toHaveURL(/\/c\/.+/);
  // 入力欄の下に環境名を出し、詳細に選んだディレクトリが出る（#192）
  const mainChat = page.getByRole("region", { name: "メインのチャット" });
  await mainChat
    .getByRole("button", { name: "環境: 共通環境（詳細を開く）" })
    .click();
  await expect(
    mainChat.getByRole("dialog", { name: "環境「共通環境」の詳細" }),
  ).toContainText(`${picked}（既定の作業ディレクトリ）`);
  await page.keyboard.press("Escape");

  // タスクを別の環境に移すと、その環境の下に移る
  await openTaskMenu(page, "共有先", "タスクの設定");
  await page
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "別の環境" });
  await page.getByRole("button", { name: "閉じる" }).click();
  await expect(taskNames("別の環境")).toHaveText(["共有先", "別の環境"]);
  await expect(taskNames("共通環境")).toHaveText(["共有元"]);

  // タスクのある環境は消せない。タスクを消すと消せて、Wiki もページごと消える
  await openEnvironmentMenu(page, "共通環境", "環境を削除");
  await expect(
    page.getByRole("dialog", { name: "この環境は削除できません" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "閉じる" }).click();
  await openTaskMenu(page, "共有元", "タスクを削除");
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(taskRow(page, "共有元")).toHaveCount(0);
  await expect(
    environmentItem(page, "共通環境").getByText("まだタスクがありません。"),
  ).toBeVisible();
  await openEnvironmentMenu(page, "共通環境", "環境を削除");
  await expect(
    page.getByText("Wiki「共通用語集」とそのノートも削除されます。", {
      exact: false,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(environmentRow(page, "共通環境")).toHaveCount(0);
});

test("コマンドパレットの「新しいスレッド」に作成先のタスク（または未所属）を出し、そこに作る（#379）", async ({
  page,
}) => {
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const option = palette.getByRole("option", { name: /^新しいスレッド/ });
  const openPalette = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible();
    await search.fill("新しいスレッド");
  };

  // タスクの概要から開くと、そのタスクを作成先として出し、そこに作る
  await createTask(page, "作成先の確認");
  await openPalette();
  await expect(option.locator("[data-command-detail]")).toHaveText(
    "作成先: 作成先の確認",
  );
  // キーボードで選んだときも、候補の名前（読み上げ）で作成先が分かる
  await expect(option).toHaveAccessibleName(
    "新しいスレッド 作成先: 作成先の確認",
  );
  await expect(search).toHaveAttribute(
    "aria-activedescendant",
    (await option.getAttribute("id")) ?? "",
  );
  await search.press("Enter");
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(taskItem(page, "作成先の確認")).toContainText("新しいスレッド");

  // タスクに属するスレッドから開いても、そのタスク
  await send(page, "作成先のスレッド");
  await idle(page);
  await openPalette();
  await expect(option.locator("[data-command-detail]")).toHaveText(
    "作成先: 作成先の確認",
  );
  await search.press("Escape");

  // タスク一覧から開くと「未所属」。実行すると未所属のスレッドを作る
  await openTaskList(page);
  await expect(page).toHaveURL(/\/tasks$/);
  await openPalette();
  await expect(option.locator("[data-command-detail]")).toHaveText(
    "作成先: 未所属",
  );
  await search.press("Enter");
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(unassignedItem(page)).toContainText("新しいスレッド");
});

test("未所属スレッドの保存済みの移動先をコマンドパレットの先頭に出す（#686）", async ({
  page,
}, testInfo) => {
  await open(page);
  await createTask(page, "引き継ぎ先 社内研修");
  await createTask(page, "引き継ぎ先 経費精算");
  await newUnassignedChat(page);
  await send(page, "引き継ぎ先 社内研修について相談したい");
  await idle(page);
  await expect(
    page.getByText("「引き継ぎ先 社内研修」に移動", { exact: true }),
  ).toBeVisible();

  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox", { name: "コマンドを検索" }).fill("所属");
  await palette
    .getByRole("option", { name: "所属タスクを変更", exact: true })
    .click();
  const options = palette.getByRole("option");
  await expect(options.first()).toContainText("引き継ぎ先 社内研修");
  await expect(options.first()).toContainText("推奨");
  await expect(
    palette.getByRole("option", { name: /^引き継ぎ先 経費精算/ }),
  ).not.toContainText("推奨");
  await testInfo.attach("保存済みの移動先の推奨", {
    body: await palette.screenshot(),
    contentType: "image/png",
  });

  await palette
    .getByRole("combobox", { name: "所属タスクを変更: 候補を検索" })
    .fill("引き継ぎ先");
  await expect(options).toHaveCount(2);
  await expect(options.first()).toContainText("引き継ぎ先 社内研修");
  await expect(options.first()).toContainText("推奨");
  await options.first().click();
  await expect(taskItem(page, "引き継ぎ先 社内研修")).toContainText(
    "について相談したい",
  );
});

test("コマンドパレットの「所属タスクを変更」で、開いているスレッドを別のタスクや未所属に移す（#476）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", { name: "所属タスクを変更" });
  const targets = palette.getByRole("combobox", {
    name: "所属タスクを変更: 候補を検索",
  });
  const target = (name: string | RegExp) =>
    palette.getByRole("option", { name });
  const openMove = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("所属");
    await expect(command).toBeVisible();
    await search.press("Enter");
    await expect(targets).toBeVisible();
    await expect(targets).toBeFocused();
  };

  // スレッドを開いていなければ押せない
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("所属");
  await expect(command).toHaveAttribute("aria-disabled", "true");
  await search.press("Enter");
  await expect(targets).toHaveCount(0);
  await search.press("Escape");
  await expect(palette).toHaveCount(0);

  await createTask(page, "移動先の候補");
  await createTask(page, "移動元");
  await newChat(page);
  await send(page, "移すスレッド");
  await idle(page);
  const url = page.url();

  // 移動先の一覧に切り替わり、今の所属タスクに印が付く
  await openMove();
  await expect(target(/^移動元/)).toContainText("現在の所属");
  await expect(target(/^移動先の候補/)).not.toContainText("現在の所属");
  await expect(target("未所属にする")).toBeVisible();
  // 入力が空のときの Backspace で操作の一覧に戻る。元の操作を選んだまま
  await targets.press("Backspace");
  await expect(palette).toBeVisible();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
  await expect(command).toHaveAttribute("aria-selected", "true");
  // 2 段目の Esc は、一覧に戻らずにパレットごと閉じる（#555）
  await search.press("Enter");
  await expect(targets).toBeVisible();
  await targets.press("Escape");
  await expect(palette).toHaveCount(0);

  // タスク名で絞り込んで Enter で移す。スレッドは開いたまま
  await openMove();
  await targets.fill("候補");
  await expect(palette.getByRole("option")).toHaveCount(1);
  await targets.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(taskItem(page, "移動先の候補")).toContainText("移すスレッド");
  await expect(taskItem(page, "移動元")).not.toContainText("移すスレッド");
  expect(page.url()).toBe(url);
  // 入力欄の下の環境名も、読み直さずに移動先の環境に変わる
  await expect(
    page.getByRole("button", { name: "環境: 移動先の候補（詳細を開く）" }),
  ).toBeVisible();
  await openMove();
  await expect(target(/^移動先の候補/)).toContainText("現在の所属");
  await targets.press("Escape");
  await expect(palette).toHaveCount(0);

  // 「未所属にする」で未所属のスレッドになる
  await openMove();
  await targets.fill("未所属");
  await targets.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(unassignedItem(page)).toContainText("移すスレッド");
  await expect(taskItem(page, "移動先の候補")).not.toContainText(
    "移すスレッド",
  );
  await openMove();
  await expect(target("未所属にする 現在の所属")).toBeVisible();
  await targets.press("Escape");
  await expect(palette).toHaveCount(0);

  // ヘッダーの「…」の「所属タスクを変更」からも、同じ移動先の一覧を直接開ける（#510）
  const headerMenu = page
    .locator("main > header")
    .getByRole("button", { name: "会話の操作" });
  const openMoveFromHeader = async () => {
    await headerMenu.click();
    await page.getByRole("menuitem", { name: "所属タスクを変更" }).click();
    await expect(targets).toBeVisible();
    await expect(targets).toBeFocused();
  };
  await openMoveFromHeader();
  await expect(target("未所属にする 現在の所属")).toBeVisible();
  await expect(target(/^移動元/)).toBeVisible();
  // 直接開いたときは、Esc で操作の一覧に戻らずにパレットを閉じる
  await targets.press("Escape");
  await expect(palette).toHaveCount(0);
  // 別のタスクへ移す。スレッドは開いたまま、左ペインとヘッダーに新しい所属が出る
  await openMoveFromHeader();
  await target(/^移動元/).click();
  await expect(palette).toHaveCount(0);
  await expect(taskItem(page, "移動元")).toContainText("移すスレッド");
  await expect(unassignedItem(page)).not.toContainText("移すスレッド");
  await expect(
    page.getByRole("button", { name: "「移動元」のタスク概要を開く" }),
  ).toBeVisible();
  expect(page.url()).toBe(url);
  await openMoveFromHeader();
  await expect(target(/^移動元/)).toContainText("現在の所属");
  await targets.press("Escape");

  // タスク管理スレッドでは出さない
  await setTaskEvents(page, true);
  await openTask(page, "移動元");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "進行中" });
  await expectProgressSaved(page);
  await openManagerThread(page);
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("所属");
  await expect(palette.getByRole("option")).toHaveCount(0);
  await search.press("Escape");
  await setTaskEvents(page, false);
});

test("コマンドパレットから、左ペインのタスクのスレッド一覧を一括で開閉する（#382）", async ({
  page,
}) => {
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const expand = palette.getByRole("option", {
    name: "タスクのスレッド一覧をすべて展開",
  });
  const collapse = palette.getByRole("option", {
    name: "タスクのスレッド一覧をすべて折りたたむ",
  });
  const run = async (option: Locator) => {
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("スレッド一覧");
    await expect(option).not.toHaveAttribute("aria-disabled", "true");
    await option.click();
    await expect(palette).toHaveCount(0);
  };
  /** パレットを開き直したときの、展開・折りたたみの有効・無効。 */
  const expectAvailable = async (canExpand: boolean, canCollapse: boolean) => {
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("スレッド一覧");
    for (const [option, enabled] of [
      [expand, canExpand],
      [collapse, canCollapse],
    ] as const) {
      if (enabled) {
        await expect(option).not.toHaveAttribute("aria-disabled", "true");
      } else {
        await expect(option).toHaveAttribute("aria-disabled", "true");
      }
    }
    await search.press("Escape");
  };
  const thread = (task: string, text: string) =>
    taskItem(page, task).getByText(text);

  await createTask(page, "一括開閉A");
  await newChat(page);
  await send(page, "Aの質問");
  await idle(page);
  await createTask(page, "一括開閉B");
  await newChat(page);
  await send(page, "Bの質問");
  await idle(page);
  await createTask(page, "スレッドの無いタスク");
  await openTaskList(page);
  await expect(thread("一括開閉A", "Aの質問")).toBeVisible();
  await expect(thread("一括開閉B", "Bの質問")).toBeVisible();

  // ほかのテストのタスクも同じ左ペインに出るので、まずすべて開いておく（すでに全部開いていれば展開は無効）
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("スレッド一覧");
  await expect(expand).toBeVisible();
  if ((await expand.getAttribute("aria-disabled")) === "true") {
    await search.press("Escape");
  } else {
    await expand.click();
  }
  await expect(palette).toHaveCount(0);
  // すべて開いているので、展開はできない。折りたたむと閉じ、再読み込みしても閉じたまま
  await expectAvailable(false, true);
  await run(collapse);
  await expect(thread("一括開閉A", "Aの質問")).toHaveCount(0);
  await expect(thread("一括開閉B", "Bの質問")).toHaveCount(0);
  await page.reload();
  await expect(taskRow(page, "一括開閉A")).toBeVisible();
  await expect(thread("一括開閉A", "Aの質問")).toHaveCount(0);
  await expectAvailable(true, false);

  // まとめない表示でも使える
  await openFilterForm(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await filter
    .getByRole("combobox", { name: "まとめ方" })
    .selectOption({ label: "まとめない" });
  await page.keyboard.press("Escape");
  await run(expand);
  await expect(thread("一括開閉A", "Aの質問")).toBeVisible();
  await expect(thread("一括開閉B", "Bの質問")).toBeVisible();
  await expectAvailable(false, true);
  // スレッドの状態で絞り込んで自動で開いていても、折りたためる
  await openFilterForm(page);
  await addFilterRule(filter, "スレッドの状態", "回答完了・既読");
  await page.keyboard.press("Escape");
  await expect(thread("一括開閉B", "Bの質問")).toBeVisible();
  await run(collapse);
  await expect(thread("一括開閉A", "Aの質問")).toHaveCount(0);
  await expect(thread("一括開閉B", "Bの質問")).toHaveCount(0);
  await page.reload();
  await expect(taskRow(page, "一括開閉B")).toBeVisible();
  await expect(thread("一括開閉B", "Bの質問")).toHaveCount(0);
  await expectAvailable(true, false);
  await run(expand);
  await expect(thread("一括開閉B", "Bの質問")).toBeVisible();

  // 後のテストのために、絞り込みとまとめ方を戻す（リセットでまとめ方も環境ごとに戻る。#537）
  await openFilterForm(page);
  await filter
    .getByRole("button", { name: "条件と表示の設定をリセット" })
    .click();
  await expect(filter.getByRole("combobox", { name: "まとめ方" })).toHaveValue(
    "environment",
  );
  await page.keyboard.press("Escape");
});

test("コマンドパレットは Esc 1 回で閉じ、開く前のフォーカスに戻る。背後の画面には Esc を伝えず、変換中の Esc では閉じない（#398）", async ({
  page,
}) => {
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const mainInput = page
    .getByRole("region", { name: "メインのチャット" })
    .getByRole("textbox", { name: "メッセージ", exact: true });

  // メッセージの入力途中で開き、検索欄が空のまま Esc 1 回で閉じる。入力欄に戻り、下書きが残る
  await newChat(page);
  await mainInput.fill("書きかけの下書き");
  await mainInput.press("ControlOrMeta+K");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toBeFocused();
  await expect(mainInput).toHaveValue("書きかけの下書き");

  // 文字を入力したあとも Esc 1 回で閉じる
  await mainInput.press("ControlOrMeta+K");
  await search.fill("タスク");
  await search.press("ArrowDown");
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toBeFocused();
  await expect(mainInput).toHaveValue("書きかけの下書き");

  // 日本語入力の変換中の Esc は変換の取り消しに使い、パレットは閉じない
  await mainInput.press("ControlOrMeta+K");
  await search.fill("たすく");
  await search.evaluate((input) =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  await expect(palette).toBeVisible();
  await search.press("Escape");
  await expect(palette).toHaveCount(0);

  // 絞り込みのパネルを開いたままパレットを開いて閉じても、パネルは閉じない（Esc を伝えない）
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await openFilterForm(page);
  await expect(filter).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(filter).toBeVisible();
  // パレットを閉じたあとの Esc は、今までどおりパネルを閉じる
  await page.keyboard.press("Escape");
  await expect(filter).toHaveCount(0);
});

test("macOS のコマンドパレットでは、Ctrl+P／Ctrl+N で検索欄から手を離さずに候補を選んで実行できる（#396）", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  });
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const options = palette.getByRole("option");
  await page.keyboard.press("Meta+K");
  await expect(search).toBeFocused();
  // キー操作の案内にも出す
  await expect(palette).toContainText(
    "↑↓・Ctrl+P／Ctrl+N で選択・Enter で実行・⌘K で開閉",
  );
  await search.fill("タスク");
  await expect(options).toHaveText([
    "スレッド・タスク・ノートを検索⌘⇧F",
    "タスク一覧",
    "タスクのWiki一覧を開く 所属タスクなし",
    "新しいタスク",
    "所属タスクを変更",
    "タスクのスレッド一覧をすべて展開",
    "タスクのスレッド一覧をすべて折りたたむ",
    "タスクのグルーピング 環境ごと",
  ]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await search.press("Control+n");
  await search.press("Control+n");
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await search.press("Control+p");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  // 先頭で Ctrl+P を押すと末尾に回る（上下キーと同じ）
  await search.press("Control+p");
  await search.press("Control+p");
  await expect(options.last()).toHaveAttribute("aria-selected", "true");
  await search.press("Control+n");
  await search.press("Control+n");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  // 検索文字列はそのまま
  await expect(search).toHaveValue("タスク");
  await expect(search).toBeFocused();
  await search.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/\/tasks$/);
});

test("全文検索のショートカットで検索欄を開閉する（#874、#1051）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const mod = await page.evaluate(() =>
    /Mac|iPhone|iPad/.test(navigator.platform) ? "Meta" : "Control",
  );
  const shortcut = mod + "+Shift+f";
  const event = {
    key: "F",
    shiftKey: true,
    ctrlKey: mod === "Control",
    metaKey: mod === "Meta",
  };
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  const input = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.focus();
  await input.dispatchEvent("keydown", { ...event, isComposing: true });
  await expect(input).toBeFocused();
  await input.press(shortcut);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const search = sidebar.getByRole("searchbox", { name: "検索" });
  const searchButton = sidebar.getByRole("button", {
    name: "検索",
    exact: true,
  });
  await expect(search).toBeFocused();
  await search.dispatchEvent("keydown", { ...event, repeat: true });
  await search.dispatchEvent("keydown", { ...event, isComposing: true });
  await expect(search).toBeFocused();

  // 空の検索欄でも閉じ、左ペイン自体は開いたまま。
  await search.press(shortcut);
  await expect(search).toHaveCount(0);
  await expect(searchButton).toBeFocused();
  await expect(sidebar).toBeVisible();
  await searchButton.press(shortcut);
  await expect(search).toBeFocused();

  // 検索中、検索条件を操作している状態でも閉じられる。
  await search.fill("検索語");
  const results = sidebar.getByRole("navigation", { name: "検索結果" });
  await expect(results).toBeVisible();
  const filters = sidebar.getByRole("button", { name: "検索条件" });
  await filters.click();
  const task = sidebar.getByRole("checkbox", { name: "タスク", exact: true });
  await task.uncheck();
  await task.press(shortcut);
  await expect(search).toHaveCount(0);
  await expect(results).toHaveCount(0);
  await expect(
    sidebar.getByRole("navigation", { name: "スレッド一覧" }),
  ).toBeVisible();
  await page.keyboard.press(shortcut);
  await expect(search).toHaveValue("");
  await expect(search).toBeFocused();
  await filters.click();
  await expect(task).not.toBeChecked();

  // 検索中に左ペインを閉じていた場合は、ショートカットで再び開く。
  await search.fill("開いたままの検索語");
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect(sidebar).not.toBeVisible();
  await page.keyboard.press(shortcut);
  await expect(sidebar).toBeVisible();
  await expect(search).toHaveValue("開いたままの検索語");
  await expect(search).toBeFocused();

  // パレットはショートカットで閉じず、検索コマンドは明示的に開いて選択する。
  await page.keyboard.press(mod + "+k");
  await page.keyboard.press(shortcut);
  const paletteSearch = page.getByRole("combobox", { name: "コマンドを検索" });
  await expect(paletteSearch).toBeFocused();
  await paletteSearch.fill("検索");
  await page
    .getByRole("option", { name: /スレッド・タスク・ノートを検索/ })
    .click();
  await expect(search).toBeFocused();
  await page.keyboard.type("new");
  await expect(search).toHaveValue("new");
  await search.press("Escape");
  await expect(search).toHaveCount(0);
  await searchButton.click();
  await expect(search).toBeFocused();
  await searchButton.click();
  await expect(search).toHaveCount(0);
});

test("⌘K（Ctrl+K）でコマンドパレットを開き、絞り込んだ操作をキーボードとクリックで実行できる（#243）", async ({
  page,
}) => {
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { name: "パレット確認用", directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  await open(page);
  const mac = await page.evaluate(() =>
    /Mac|iPhone|iPad/.test(navigator.platform),
  );
  const shortcut = mac ? "Meta+K" : "Control+K";
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const options = palette.getByRole("option");
  const mainInput = page
    .getByRole("region", { name: "メインのチャット" })
    .getByRole("textbox", { name: "メッセージ", exact: true });
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });

  // 入力途中のメッセージがあっても開け、Esc で閉じると入力欄に戻って内容が残る
  await newChat(page);
  await mainInput.fill("入力途中のメッセージ");
  await mainInput.press(shortcut);
  await expect(palette).toBeVisible();
  await expect(search).toBeFocused();
  await expect(options).toHaveText([
    "メインのチャットを別ウィンドウで開く メインのチャット",
    "新しいスレッド 作成先: 未所属",
    "Claudeのクラウドスレッドを開く・登録する",
    "Claudeのクラウドセッションを取り込む",
    mac ? "スレッドへ移動⌘P" : "スレッドへ移動Ctrl+P",
    `スレッド・タスク・ノートを検索${mac ? "⌘⇧F" : "Ctrl+Shift+F"}`,
    "タスク一覧",
    "CoSを開く",
    "タスクのWiki一覧を開く 所属タスクなし",
    "新しいタスク",
    "進捗の状態を変更…",
    "分岐・経路グラフを表示",
    "スレッドのタイトルをAIで更新",
    /^デフォルトで使うAI・モデルを設定 現在: Claude Code \/ .+（初期値）$/,
    "所属タスクを変更",
    "タスクのスレッド一覧をすべて展開",
    "タスクのスレッド一覧をすべて折りたたむ",
    "すべての回答を展開",
    "すべての回答を折りたたむ",
    "使用量",
    "推奨アクションのフィードバック",
    "タスクのグルーピング 環境ごと",
  ]);
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toBeFocused();
  await expect(mainInput).toHaveValue("入力途中のメッセージ");

  // 左ペインを閉じていても開ける。語句で絞り込み、上下キーと Enter だけで実行する
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect(sidebar).toBeHidden();
  await page.keyboard.press(shortcut);
  await search.fill("タスク");
  await expect(options).toHaveText([
    `スレッド・タスク・ノートを検索${mac ? "⌘⇧F" : "Ctrl+Shift+F"}`,
    "タスク一覧",
    "タスクのWiki一覧を開く 所属タスクなし",
    "新しいタスク",
    "所属タスクを変更",
    "タスクのスレッド一覧をすべて展開",
    "タスクのスレッド一覧をすべて折りたたむ",
    "タスクのグルーピング 環境ごと",
  ]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  // Ctrl+P／Ctrl+N の操作と案内は、ブラウザのプラットフォームに従う（#396）。
  await search.press("Control+n");
  await expect(options.nth(mac ? 1 : 0)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(palette).toContainText(
    mac
      ? "↑↓・Ctrl+P／Ctrl+N で選択・Enter で実行・⌘K で開閉"
      : "↑↓ で選択・Enter で実行・Ctrl+K で開閉",
  );
  if (mac) await search.press("Control+p");
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await search.press("ArrowUp");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/\/tasks$/);

  // タスク一覧から「新しいタスク」を実行すると、タスクの作成を始める
  await page.keyboard.press(shortcut);
  await search.fill("新しいタスク");
  await search.press("Enter");
  const taskName = page.getByRole("textbox", { name: "タスクの名前" });
  await expect(taskName).toBeVisible();
  await taskName.press("Escape");
  await expect(taskName).toHaveCount(0);

  // 「スレッド・タスク・ノートを検索」は左ペインを開いて検索欄に移る
  await page.keyboard.press(shortcut);
  await search.fill("けんさく");
  await expect(palette.getByRole("status")).toContainText(
    "一致する操作はありません",
  );
  await search.fill("検索");
  await search.press("Enter");
  await expect(sidebar).toBeVisible();
  await expect(sidebar.getByRole("searchbox", { name: "検索" })).toBeFocused();
  await page.keyboard.press("Escape");

  // Wiki からも開け、候補のクリックでも実行できる。「新しいスレッド」は入力欄に移る
  await createTask(page, "パレット");
  await openWiki(page, "パレット");
  await page.keyboard.press(shortcut);
  await expect(palette).toBeVisible();
  await search.fill("スレッド");
  await palette.getByRole("option", { name: "新しいスレッド" }).click();
  await expect(palette).toHaveCount(0);
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(mainInput).toBeFocused();
  await expect(taskItem(page, "パレット")).toContainText("新しいスレッド");
});

test("会話を Claude Desktop で開き、Desktop で足した発言があることを、送信せずに知らせる（#244）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const openDesktop = page.getByRole("button", {
    name: "Claude Desktopで開く",
  });
  const unimported = main.getByRole("status", {
    name: "未取り込みのメッセージ",
  });
  const branches = branchMenu(page);
  /** Monet の画面にフォーカスが戻ったことにする。 */
  const refocus = () =>
    page.evaluate(() => window.dispatchEvent(new Event("focus")));

  // セッションがまだ無い会話は開けず、理由を出す
  await newChat(page);
  await expect(openDesktop).toHaveAttribute("aria-disabled", "true");
  await expect(openDesktop).toHaveAttribute(
    "title",
    /まだ Claude Code のセッションがありません/,
  );
  // 押せない状態でも、押すと理由を出す（aria-disabled なので force で押す）
  await openDesktop.click({ force: true });
  await expect(main.getByRole("alert")).toContainText(
    "まだ Claude Code のセッションがありません",
  );

  await send(page, "Desktop に引き継ぐ質問");
  await idle(page);
  await expect(openDesktop).toHaveAttribute("aria-disabled", "false");
  await refocus();
  await expect(unimported).toHaveCount(0);

  // 開くと（E2E では Desktop で質問と回答を 1 組足したことになる）、戻ったときに知らせる
  await openDesktop.click();
  await expect(
    main
      .getByRole("status")
      .filter({ hasText: "Claude Desktop でこの会話を開きました" }),
  ).toBeVisible();
  await refocus();
  await expect(unimported).toContainText(
    "Claude Code 側に未取り込みのメッセージがあります（質問 1 件）",
  );

  // 開き直しても、再確認しても知らせ続ける。Monet の履歴と入力中の内容は変わらない
  await page.reload();
  await expect(unimported).toBeVisible();
  await openComposer(page);
  await mainInput.fill("入力中の下書き");
  await unimported.getByRole("button", { name: "再確認" }).click();
  await expect(unimported).toBeVisible();
  await expect(mainInput).toHaveValue("入力中の下書き");
  await expect(main.getByText("了解: Desktop に引き継ぐ質問")).toHaveCount(1);
  await expect(main.getByText("Desktop で足した質問")).toHaveCount(0);

  // 別の分岐には案内を出さない。分岐を切り替えると、その会話のセッションで確かめ直す
  await mainInput.fill("");
  await startBranch(
    page,
    main
      .locator("[data-assistant-message]")
      .last()
      .getByRole("button", { name: "ここから分岐" }),
  );
  await send(page, "分岐の質問");
  await expect(main.getByText("了解: 分岐の質問")).toBeVisible();
  await idle(page);
  await refocus();
  await expect(unimported).toHaveCount(0);
  await branches.select("元の会話");
  await expect(unimported).toBeVisible();
});

test("バックグラウンドタスクの完了通知がセッションにあっても未取り込みとして出さず、外で足した質問だけを数える（#464）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const openDesktop = page.getByRole("button", {
    name: "Claude Desktopで開く",
  });
  const unimported = main.getByRole("status", {
    name: "未取り込みのメッセージ",
  });
  const refocus = () =>
    page.evaluate(() => window.dispatchEvent(new Event("focus")));

  await newChat(page);
  await send(page, "バックグラウンド完了通知をテスト");
  await expect(
    main.getByText("了解: バックグラウンド完了通知をテスト"),
  ).toBeVisible();
  await idle(page);

  // <task-notification> がセッションに書き込まれていても、未取り込みの案内は出ない
  await refocus();
  await page.waitForTimeout(500);
  await expect(unimported).toHaveCount(0);

  // Desktop で利用者の質問を 1 件足すと、完了通知は数えず「質問 1 件」と出る
  await openDesktop.click();
  await refocus();
  await expect(unimported).toContainText(
    "Claude Code 側に未取り込みのメッセージがあります（質問 1 件）",
  );
});

test("セッション詳細で、会話のコンテキスト使用量・環境・タスク・参照した Wiki を確かめられる（#245）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const toggle = page.getByRole("button", {
    name: "セッション詳細",
    exact: true,
  });
  const details = page.getByRole("complementary", { name: "セッション詳細" });
  const usage = details.getByTestId("context-usage");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const branches = branchMenu(page);

  // タスク・関連リンク・Wiki ノートを用意する
  await createTask(page, "詳細の検証");
  await page
    .getByRole("textbox", { name: "URL" })
    .last()
    .fill("https://example.com/spec");
  await page
    .getByRole("textbox", { name: "表示名（任意）" })
    .last()
    .fill("仕様");
  await page.getByRole("button", { name: "追加", exact: true }).click();
  await openWiki(page, "詳細の検証");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("方式B");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("非同期で処理する方式。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await openTask(page, "詳細の検証");
  await newChat(page);

  // 新しい会話は未取得。開くだけでは送信しない
  await mainInput.fill("書きかけの質問");
  await expect(toggle).toHaveText("");
  await expect(toggle.locator("svg")).toBeVisible();
  await toggle.click();
  await expect(details).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  await expect(usage).toContainText("未取得");
  // まだ回答が無いので、キャッシュの内訳は出さない（#516）
  await expect(details.getByTestId("prompt-cache-breakdown")).toHaveCount(0);
  await expect(details).toContainText("詳細の検証");
  await expect(details.getByRole("link", { name: "仕様" })).toHaveAttribute(
    "href",
    "https://example.com/spec",
  );
  await expect(details).toContainText("/e2e");
  await toggle.click();
  await expect(details).toHaveCount(0);
  await expect(mainInput).toHaveValue("書きかけの質問");
  await expect(main.locator("[data-assistant-message]")).toHaveCount(0);

  // 回答のあとに取得した値を出し、次の回答で更新する
  await mainInput.fill("方式B とは？");
  await mainInput.press("Enter");
  await idle(page);
  await toggle.click();
  await expect(usage).toContainText("16,500 / 200,000 トークン");
  // 最後のリクエストのキャッシュの内訳（#516）
  const cacheTable = details
    .getByTestId("prompt-cache-breakdown")
    .getByRole("table", { name: "最後のリクエストのプロンプトキャッシュ" });
  await expect(cacheTable.getByRole("row")).toHaveText([
    "読み込み0",
    "書き込み（TTL 1 時間）100",
    "キャッシュなし10",
  ]);
  // 内訳（システム指示・ツールなど）は畳んでおき、「内訳」で開く
  const breakdown = usage.getByRole("button", { name: "内訳" });
  await expect(breakdown).toHaveAttribute("aria-expanded", "false");
  await expect(usage).not.toContainText("会話履歴");
  await breakdown.click();
  await expect(breakdown).toHaveAttribute("aria-expanded", "true");
  await expect(usage).toContainText("会話履歴");
  await expect(
    details.getByRole("list", { name: "この会話で使った Wiki ノート" }),
  ).toContainText("方式B");
  await page.keyboard.press("Escape");
  await expect(toggle).toBeFocused();
  await send(page, "続けて");
  await idle(page);
  await toggle.click();
  await expect(usage).toContainText("18,000 / 200,000 トークン");

  // 開き直しても、最後に取得した値を確かめられる
  await page.reload();
  await toggle.click();
  await expect(usage).toContainText("18,000 / 200,000 トークン");

  await page
    .locator("[data-session-backdrop]")
    .click({ position: { x: 8, y: 80 } });
  await expect(details).toHaveCount(0);
  await expect(toggle).toBeFocused();
  // 分岐を切り替えると、その会話の値に切り替わる
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await send(page, "分岐で質問");
  await expect(main.getByText("了解: 分岐で質問")).toBeVisible();
  await idle(page);
  await toggle.click();
  await expect(usage).toContainText("16,500 / 200,000 トークン");
  await toggle.click();
  await branches.select("元の会話");
  await toggle.click();
  await expect(usage).toContainText("18,000 / 200,000 トークン");

  // 参照した Wiki ノートを右側のペインで開ける
  await details
    .getByRole("list", { name: "この会話で使った Wiki ノート" })
    .getByRole("button", { name: "方式B" })
    .click();
  const note = page.getByRole("complementary", { name: "ノート" });
  await expect(note).toContainText("非同期で処理する方式。");
  await expect(details).toHaveCount(0);
  await toggle.click();
  await details.getByRole("button", { name: "セッション詳細を閉じる" }).click();
  await expect(toggle).toBeFocused();
  await expect(note).toBeVisible();
  await note.getByRole("button", { name: "ノートを閉じる" }).click();

  // サイドチャットの入力途中の内容は、セッション詳細を開け閉めしても残る
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("サイドの下書き");
  const columnCount = await page.locator("[data-column]").count();
  const width = await side.evaluate((el) => el.clientWidth);
  await toggle.click();
  await expect(details).toBeVisible();
  await expect(side).toBeVisible();
  await expect(page.locator("[data-column]")).toHaveCount(columnCount);
  expect(await side.evaluate((el) => el.clientWidth)).toBe(width);
  await details.getByRole("button", { name: "セッション詳細を閉じる" }).click();
  await expect(sideInput).toHaveValue("サイドの下書き");

  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();

  // 狭い画面でも開閉でき、タスクの概要を開ける
  await page.setViewportSize({ width: 800, height: 900 });
  await openComposer(page);
  await mainInput.fill("狭い画面の下書き");
  await toggle.click();
  await expect(details).toBeVisible();
  await expect(main).toBeVisible();
  await expect(page.locator("[data-session-backdrop]")).toBeVisible();
  expect(await details.evaluate((el) => el.getBoundingClientRect().right)).toBe(
    800,
  );
  await details.getByRole("button", { name: "セッション詳細を閉じる" }).click();
  await expect(details).toHaveCount(0);
  await expect(mainInput).toHaveValue("狭い画面の下書き");
  await toggle.click();
  await expect(details).toBeVisible();
  await details.getByRole("button", { name: "方式B" }).click();
  await expect(details).toHaveCount(0);
  await expectOnlyColumn(page, note, main);
  await note.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(mainInput).toHaveValue("狭い画面の下書き");
  await toggle.click();
  await details.getByRole("button", { name: "詳細の検証" }).click();
  await expect(details).toHaveCount(0);
  await expect(page).toHaveURL(/\/t\/[^/]+$/);
});

test("別のスレッドを挟んでも、サイドチャットとノートのカラムを復元する（#700）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "カラムを記憶する作業");
  await openWiki(page, "カラムを記憶する作業");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("認可");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("利用できる操作を制御する仕組み。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "認可", exact: true }),
  ).toBeVisible();
  await openTask(page, "カラムを記憶する作業");
  await newChat(page);
  const threadUrl = page.url();
  await send(page, "認可 の配置を確認");
  await idle(page);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const note = page.getByRole("complementary", { name: "ノート" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await input.fill("認可 とは");
  await input.press("Enter");
  const term = side.locator("button[data-wiki-term]", { hasText: "認可" });
  await expect(term.last()).toBeVisible();
  await input.fill("続きの質問の下書き");
  await term.last().click();
  await expect(note.getByRole("heading", { name: "認可" })).toBeVisible();

  const columns = page.locator("[data-column-stack] > [data-column]");
  const keys = await columns.evaluateAll((elements) =>
    elements.map((element) => element.getAttribute("data-column")),
  );
  await newChat(page);
  await expect(side).toHaveCount(0);
  await expect(note).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(threadUrl);
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "とは",
  );
  await openSideComposer(side);
  await expect(input).toHaveValue("続きの質問の下書き");
  await expect(note).toContainText("利用できる操作を制御する仕組み。");
  await expect
    .poll(() =>
      columns.evaluateAll((elements) =>
        elements.map((element) => element.getAttribute("data-column")),
      ),
    )
    .toEqual(keys);
});

test("タスク概要と Wiki のノートを別の画面から戻っても復元する（#700）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "概要カラムを記憶する作業");
  const overviewUrl = page.url();
  await newChat(page);
  await send(page, "タスク限定ノートに書く: 作業メモ|進捗を記録した。");
  await expect(
    page.getByText("タスク限定ノートの「作業メモ」に書きました。"),
  ).toBeVisible();
  await idle(page);
  await openTask(page, "概要カラムを記憶する作業");
  const note = page.getByRole("complementary", { name: "ノート" });
  await page
    .getByRole("list", { name: "このタスクのノート" })
    .getByRole("button", { name: /作業メモ/ })
    .click();
  await expect(note).toContainText("進捗を記録した。");

  await openWiki(page, "概要カラムを記憶する作業");
  await expect(note).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(overviewUrl);
  await expect(note).toContainText("進捗を記録した。");

  await openWiki(page, "概要カラムを記憶する作業");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("確認手順");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("提出前に一覧を照合します。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "確認手順", exact: true }),
  ).toBeVisible();
  const wikiUrl = page.url();
  await askNoteNew(page);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("照合の順番は");
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "照合の順番は",
  );

  await rowAction(
    taskRow(page, "概要カラムを記憶する作業"),
    "「概要カラムを記憶する作業」の概要を開く",
  );
  await expect(note).toContainText("進捗を記録した。");
  await page.goBack();
  await expect(page).toHaveURL(wikiUrl);
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "照合の順番は",
  );
});

test("サイドチャットと Wiki ノートを複数カラムで開き、横スクロールでたどれる（#248）", async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await createTask(page, "カラム");
  for (const [title, body] of [
    ["ロール", "認可 で使う、権限のまとまり。"],
    ["認可", "ロール で決める。"],
  ] as const) {
    await openWiki(page, "カラム");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }
  await openTask(page, "カラム");
  await newChat(page);
  await send(page, "認可 の方式を比べて");
  await idle(page);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const stack = page.locator("[data-column-stack]");
  const columns = stack.locator(":scope > [data-column]");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const notes = page.getByRole("complementary", { name: "ノート" });
  const noteTerm = (note: Locator, name: string) =>
    note
      .locator("[data-wiki-page-body] button[data-wiki-term]", {
        hasText: name,
      })
      .first();
  const highlighted = stack.locator("[data-column][data-highlighted]");
  /** カラムが横スクロールの見えている範囲に入っているか。 */
  const inView = (column: Locator) =>
    column.evaluate((element) => {
      const box = element.getBoundingClientRect();
      const area = element.parentElement?.getBoundingClientRect();
      return (
        area !== undefined &&
        box.left >= area.left - 1 &&
        box.right <= area.right + 1
      );
    });
  await mainInput.fill("メインの下書き");

  // メイン → サイドチャット → その回答からノート → ノートの用語から別のノート
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("認可 とは");
  await sideInput.press("Enter");
  const sideTerm = side.locator("button[data-wiki-term]", { hasText: "認可" });
  await expect(sideTerm.last()).toBeVisible({ timeout: 15_000 });
  await sideInput.fill("サイドの下書き");
  await sideTerm.last().click();
  await expect(notes).toHaveCount(1);
  await expect(notes.getByRole("heading", { name: "認可" })).toBeVisible();
  await noteTerm(notes.first(), "ロール").click();
  await expect(notes).toHaveCount(2);
  await expect(
    notes.last().getByRole("heading", { name: "ロール" }),
  ).toBeVisible();
  // 4 列（メイン・サイドチャット・ノート 2 つ）を並べ、右端のカラムまでスクロールしている
  await expect(columns).toHaveCount(4);
  await expect
    .poll(() => stack.evaluate((e) => e.scrollWidth > e.clientWidth))
    .toBe(true);
  await expect.poll(() => inView(columns.last())).toBe(true);
  await expect.poll(() => inView(columns.first())).toBe(false);

  // ノート A → ノート B → ノート A: 開き直さずに最初の A に移り、見出しを強調する
  await noteTerm(notes.last(), "認可").click();
  await expect(notes).toHaveCount(2);
  await expect(highlighted).toHaveCount(1);
  await expect(
    highlighted.getByRole("heading", { name: "認可" }),
  ).toBeVisible();
  await expect.poll(() => inView(columns.nth(2))).toBe(true);
  await expect(highlighted).toHaveCount(0, { timeout: 5000 });

  // 開いている会話を開き直すときも、そのカラムに移って強調する
  const branches = branchMenu(page);
  await branches.openSide("認可 とは");
  await expect(side).toHaveCount(1);
  await expect(highlighted).toHaveCount(1);
  await expect(highlighted).toContainText("サイドチャット");

  // 途中のカラム（ここではメイン）から開くと、そのすぐ右に開き、それより右は別の経路として隠す（#254）
  await selectAnswerParagraph(main.locator("[data-assistant-message]").last());
  await askSelectionIn(main);
  await expect(side).toHaveCount(1);
  await expect(sideInput).toHaveValue("");
  await expect(notes).toHaveCount(0);
  await expect(columns).toHaveCount(2);
  const switcher = page.locator("[data-path-switcher]");
  await expect(switcher).toContainText("経路 2 / 2");

  // 経路を切り替えると、サイドチャット → ノート A → ノート B が下書きや表示ごと戻る
  await page.getByRole("button", { name: "別の経路に切り替える" }).click();
  await page.getByRole("menuitem", { name: /^1\. / }).click();
  await expect(side).toHaveCount(1);
  await expect(notes).toHaveCount(2);
  await expect(columns).toHaveCount(4);
  await expect(sideInput).toHaveValue("サイドの下書き");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "とは",
  );
  await expect(switcher).toContainText("経路 1 / 2");

  // 途中のカラムを閉じると、それより右のカラムも閉じる
  await notes.first().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(notes).toHaveCount(0);
  await expect(columns).toHaveCount(2);
  await expect(sideInput).toHaveValue("サイドの下書き");

  // 「メインに戻る」ボタンは出さず、横スクロールで 1 列目へ戻る（#268）
  await expect(page.getByRole("button", { name: "メインに戻る" })).toHaveCount(
    0,
  );
  const backToMain = async () => {
    await stack.hover();
    for (let i = 0; i < 10 && !(await inView(columns.first())); i++) {
      await page.mouse.wheel(-2000, 0);
    }
  };
  await backToMain();
  await expect.poll(() => inView(columns.first())).toBe(true);
  await expect(mainInput).toHaveValue("メインの下書き");

  // 狭い画面: 1 列ずつ画面の幅で表示し、スクロールでカラムに移り、メインに戻れる
  await page.setViewportSize({ width: 700, height: 740 });
  await backToMain();
  await expect.poll(() => inView(columns.first())).toBe(true);
  await expect.poll(() => inView(columns.nth(1))).toBe(false);
  await columns.nth(1).scrollIntoViewIfNeeded();
  await expect.poll(() => inView(columns.nth(1))).toBe(true);
  await expectOnlyColumn(page, side, main);
  await backToMain();
  await expect.poll(() => inView(columns.first())).toBe(true);
  await expect(mainInput).toHaveValue("メインの下書き");
  await expect(sideInput).toHaveValue("サイドの下書き");
});

test("ルーティンのスレッドだけを左ペインから隠し、保存した絞り込みで復元する（#748）", async ({
  page,
}, testInfo) => {
  await open(page);
  await newUnassignedChat(page);
  await send(page, "手動で始めた質問");
  await idle(page);
  const openRoutines = async () => {
    await page.getByRole("button", { name: "設定", exact: true }).click();
    await page
      .getByRole("menuitem", { name: "ルーティン", exact: true })
      .click();
    return page.getByRole("dialog", { name: "ルーティン" });
  };

  const dialog = await openRoutines();
  await dialog.getByRole("button", { name: "新しいルーティン" }).click();
  await dialog
    .getByRole("textbox", { name: "名前", exact: true })
    .fill("毎朝のレポート");
  await dialog
    .getByRole("textbox", { name: "プロンプト" })
    .fill("昨日の作業をまとめて");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await dialog.getByRole("button", { name: "今すぐ実行" }).click();

  const history = dialog.getByRole("region", { name: "実行履歴" });

  await history.getByRole("link", { name: "スレッドを開く" }).click();
  await idle(page);
  const url = page.url();
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const row = tree
    .locator("[data-routine]")
    .filter({ hasText: "毎朝のレポート" });
  await expect(row.locator("li")).toHaveCount(1);
  await row
    .getByRole("button", { name: "毎朝のレポート", expanded: true })
    .hover();
  await row
    .getByRole("button", { name: "「毎朝のレポート」のメニュー" })
    .click();
  await page.getByRole("menuitem", { name: "ルーティンを開く" }).click();
  await expect(
    dialog.getByRole("textbox", { name: "名前", exact: true }),
  ).toHaveValue("毎朝のレポート");
  await page.keyboard.press("Escape");
  await expect(tree).toContainText("毎朝のレポート");
  const capture = async (name: string) => {
    await testInfo.attach(name, {
      body: await page.screenshot(),
      contentType: "image/png",
    });
  };
  await capture("一覧（表示）");
  await openFilterForm(page);
  await addFilterRule(filter, "所属元", "ルーティン", "≠");
  // 表示中のルーティンは例外となり、別の画面へ移ると隠れる（#1052）。
  await expect(tree).toContainText("毎朝のレポート");
  await expect(page).toHaveURL(url);
  await expect(tree).toContainText("手動で始めた質問");
  await expect(filter).toContainText("所属元 ≠ ルーティン");
  await expect(page.getByTestId("filter-dot")).toBeVisible();
  await capture("表示設定");
  await page.keyboard.press("Escape");
  await expect(filter).toBeHidden();
  await openTaskList(page);
  await expect(tree).not.toContainText("毎朝のレポート");
  await capture("一覧（非表示）");
  await openFilterForm(page);
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("手動のみ");
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await waitForSavedFilter(page, "手動のみ");
  await page.reload();
  await openFilterForm(page);
  await expect(filter).toContainText("所属元 ≠ ルーティン");
  await filter.getByRole("button", { name: "条件なしに戻す" }).click();
  await expect(tree).toContainText("毎朝のレポート");
  await filter
    .getByRole("combobox", { name: "保存した絞り込み" })
    .selectOption({ label: "手動のみ" });
  await expect(tree).not.toContainText("毎朝のレポート");
});

test("絞り込み中も未所属のスレッドを折りたたんで開き直せる（#822）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "折りたたみの確認");
  await idle(page);
  await openFilterForm(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await addFilterRule(filter, "スレッドの状態", "回答完了・既読");
  await page.keyboard.press("Escape");
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  const toggle = nav.getByRole("button", {
    name: "未所属のスレッド",
    exact: true,
  });
  const child = nav.getByText("折りたたみの確認", { exact: true });
  await expect(child).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(child).toHaveCount(0);
  await toggle.click();
  await expect(child).toBeVisible();
});

test("所属元で未所属を除外し、再読み込みとリセット後の表示を確認する", async ({
  page,
}) => {
  await open(page);
  await newUnassignedChat(page);
  const row = page.locator("li[data-unassigned]");
  await expect(row).toHaveCount(1);
  await openTaskList(page);
  await openFilterForm(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await addFilterRule(filter, "所属元", "未所属", "≠");
  await expect(row).toHaveCount(0);
  // 一覧には即時反映される。条件の追加・変更の途中ではなく、最後の値が DB に残るまで待つ。
  await expect
    .poll(async () => (await storedFilter(page))?.current.rules)
    .toMatchObject([{ field: "origin", operator: "!=", value: "unassigned" }]);
  await page.reload();
  await openFilterForm(page);
  await expect(filter).toContainText("所属元 ≠ 未所属");
  await expect(row).toHaveCount(0);
  await filter.getByRole("button", { name: "条件なしに戻す" }).click();
  await expect(row).toHaveCount(1);
});
test("コマンドパレットから、左ペインの保存済みの絞り込みを2 段目で切り替え、「条件なし」に戻せる（#690）", async ({
  page,
}) => {
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const unassigned = tree.locator("li[data-unassigned]");
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const saved = filter.getByRole("combobox", { name: "保存した絞り込み" });
  const sort = filter.getByRole("combobox", { name: "並び順" });
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", { name: /^フィルタを変更…/ });
  const subsearch = palette.getByRole("combobox", {
    name: "フィルタを変更…: 候補を検索",
  });

  await newUnassignedChat(page);
  await send(page, "未所属の質問");
  await idle(page);
  await expect(unassigned).toHaveCount(1);
  await openTaskList(page);

  // 保存した絞り込みが無く、絞り込んでもいなければ、切り替えの項目は出さない
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("フィルタ");
  await expect(command).toHaveCount(0);
  await search.press("Escape");

  // 保存済みの絞り込みを 2 つ用意する（未所属のスレッドを隠し、並び順を変えたもの）
  await page.evaluate(() => {
    const empty = { id: "g", combinator: "and", rules: [] };
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({
        current: empty,
        sort: "default",
        showUnassigned: true,
        saved: [
          {
            id: "tasks-only",
            name: "タスクだけ",
            filter: empty,
            sort: "priority_highest",
            showUnassigned: false,
          },
          {
            id: "newest",
            name: "新しい順",
            filter: empty,
            sort: "created_newest",
            showUnassigned: true,
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(filterButton).toHaveAccessibleName("フィルタ");

  // 名前で絞り込み、上下キーと Enter で選ぶ。条件（未所属を隠す）と並び順が左ペインに効く
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タスクだけ");
  await expect(command).toHaveAttribute("aria-selected", "true");
  await expect(command.locator("[data-command-detail]")).toHaveText("条件なし");
  await expect(palette.getByRole("option", { name: /^フィルタ:/ })).toHaveCount(
    0,
  );
  await expect(
    palette.getByRole("option", { name: "タスクだけ", exact: true }),
  ).toHaveCount(0);
  await search.press("Enter");
  await expect(subsearch).toBeFocused();
  await subsearch.fill("タスクだけ");
  await expect(
    palette.getByRole("option", { name: "タスクだけ", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await subsearch.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: タスクだけ）",
  );
  await expect(unassigned).toHaveCount(0);
  await openFilterForm(page);
  await expect(saved).toHaveValue("tasks-only");
  await expect(sort).toHaveValue("priority_highest");
  await page.keyboard.press("Escape");

  // 適用中のフィルタを変更すると、1 段目の詳細と 2 段目の印に反映する
  await openFilterForm(page);
  await sort.selectOption("created_newest");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タスクだけ");
  await expect(command.locator("[data-command-detail]")).toHaveText(
    "タスクだけ（変更あり）",
  );
  await command.click();
  await expect(
    palette.getByRole("option", { name: "タスクだけ 適用中（変更あり）" }),
  ).toBeVisible();
  await subsearch.press("ArrowDown");
  await expect(
    palette.getByRole("option", { name: "新しい順", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await subsearch.press("Enter");
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: 新しい順）",
  );
  await expect(unassigned).toHaveCount(1);

  // 再読み込みしても、フィルタパネルで選んだときと同じように残る
  await expect
    .poll(async () => (await storedFilter(page))?.appliedId)
    .toBe("newest");
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: 新しい順）",
  );
  await openFilterForm(page);
  await expect(saved).toHaveValue("newest");
  await expect(sort).toHaveValue("created_newest");
  await page.keyboard.press("Escape");

  // 「条件なし」に戻す
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("条件なし");
  await command.click();
  await palette.getByRole("option", { name: "条件なし", exact: true }).click();
  await expect(palette).toHaveCount(0);
  await expect(filterButton).toHaveAccessibleName("フィルタ");
  await openFilterForm(page);
  await expect(saved).toHaveValue("");
  await expect(sort).toHaveValue("default");
  await page.keyboard.press("Escape");
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("条件なし");
  await command.click();
  await expect(
    palette.getByRole("option", { name: "条件なし 適用中" }),
  ).toBeVisible();
});

test("フィルタパネルは編集フォームの開閉状態を覚え、折りたたんでも未保存の変更を保つ（#535、#780）", async ({
  page,
}) => {
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const unassigned = tree.locator("li[data-unassigned]");
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const saved = filter.getByRole("combobox", { name: "保存した絞り込み" });
  const toggle = filter.getByRole("button", { name: "条件を編集" });
  const sort = filter.getByRole("combobox", { name: "並び順" });
  const flag = filter.getByRole("checkbox", { name: "未所属のスレッドを表示" });

  await page.evaluate(() => {
    const empty = { id: "g", combinator: "and", rules: [] };
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({
        current: empty,
        sort: "default",
        showUnassigned: true,
        saved: [
          {
            id: "tasks-only",
            name: "タスクだけ",
            filter: empty,
            sort: "default",
            showUnassigned: false,
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  // 開いた直後は、保存した絞り込みの選択欄と開閉ボタンだけを出す
  await filterButton.click();
  await expect(saved).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(sort).toHaveCount(0);
  await expect(flag).toHaveCount(0);
  await expect(filter.getByRole("combobox", { name: "まとめ方" })).toHaveCount(
    0,
  );
  await expect(
    filter.getByRole("button", { name: "条件を追加", exact: true }),
  ).toHaveCount(0);
  await expect(
    filter.getByRole("button", { name: "名前を付けて保存" }),
  ).toHaveCount(0);
  // 展開しなくても、保存済みの絞り込みと「条件なし」を選べる
  await saved.selectOption({ label: "タスクだけ" });
  await expect(unassigned).toHaveCount(0);
  await saved.selectOption({ label: "条件なし" });
  await expect(unassigned).toHaveCount(1);
  await saved.selectOption({ label: "タスクだけ" });

  // 展開すると、条件・並び順・まとめ方・未所属のスレッドの表示・保存操作を出す
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(filter).toContainText("所属元 ≠ 未所属");
  await sort.selectOption("created_newest");
  await addFilterRule(filter, "タスクの進捗", "進行中");
  await expect(filter.getByText("変更あり")).toBeVisible();

  // 折りたたんでも適用中の条件と未保存の変更は残り、展開し直すと直前の入力を確認できる
  await toggle.click();
  await expect(sort).toHaveCount(0);
  await expect(filter.getByText("変更あり")).toBeVisible();
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: タスクだけ（変更あり））",
  );
  await toggle.click();
  await expect(sort).toHaveValue("created_newest");
  await expect(
    filter
      .locator("[data-filter-rule]")
      .last()
      .getByRole("combobox", { name: "値" }),
  ).toHaveValue("in_progress");

  // 上書き保存できる
  await filter.getByRole("button", { name: "上書き保存" }).click();
  await expect(filter.getByText("変更あり")).toHaveCount(0);

  // 開いた状態・閉じた状態のどちらも、パネルを開き直したときと再読み込み後に保つ
  await expect(toggle).toHaveAttribute("title", "条件を編集");
  await expect(
    filter.getByText("保存した絞り込み", { exact: true }),
  ).toHaveCount(0);
  for (const expanded of [true, false]) {
    await page.keyboard.press("Escape");
    await expect(filter).toHaveCount(0);
    await filterButton.click();
    await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
    await expect
      .poll(async () => (await storedFilter(page))?.saved[0]?.sort)
      .toBe("created_newest");
    await page.reload();
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
    await filterButton.click();
    await expect(toggle).toHaveAttribute("aria-expanded", String(expanded));
    if (expanded) await expect(sort).toHaveValue("created_newest");
    else await expect(sort).toHaveCount(0);
    await toggle.click();
  }
  await expect(sort).toHaveValue("created_newest");
});

test("まとめ方はフィルタの設定に含めて保存・復元し、コマンドパレットの「タスクのグルーピング」から切り替えられる（#537・#548）", async ({
  page,
}) => {
  await open(page);
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const saved = filter.getByRole("combobox", { name: "保存した絞り込み" });
  const sort = filter.getByRole("combobox", { name: "並び順" });
  const grouping = filter.getByRole("combobox", { name: "まとめ方" });
  const dot = filterButton.getByTestId("filter-dot");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });

  const progress = {
    id: "r",
    field: "taskStatus",
    operator: "!=",
    value: "done",
  };

  // 左ペイン上部の「環境ごとにまとめる」アイコンは無い
  await expect(
    page.getByRole("button", { name: "環境ごとにまとめる" }),
  ).toHaveCount(0);

  // まとめ方を持たない（以前に保存した）絞り込みは、移行時点のまとめ方（タグごと）を引き継ぐ
  await page.evaluate((rule) => {
    localStorage.setItem("monet.sidebarGrouping", "tag");
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({
        current: { id: "g", combinator: "and", rules: [] },
        sort: "default",
        showUnassigned: true,
        saved: [
          {
            id: "open",
            name: "未完了",
            filter: { id: "h", combinator: "and", rules: [rule] },
            sort: "created_newest",
            showUnassigned: true,
          },
        ],
      }),
    );
  }, progress);
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await openFilterForm(page);
  await expect(grouping).toHaveValue("tag");
  await saved.selectOption({ label: "未完了" });
  await expect(grouping).toHaveValue("tag");
  await expect(dot).toHaveCount(0);
  // 環境ごとにして上書き保存する
  await grouping.selectOption({ label: "環境ごと" });
  await expect(filter.getByText("変更あり")).toBeVisible();
  await expect(dot).toBeVisible();
  await filter.getByRole("button", { name: "上書き保存" }).click();
  await expect(dot).toHaveCount(0);
  await page.keyboard.press("Escape");

  // コマンドパレットのトップレベルには「タスクのグルーピング」を 1 件だけ出し、選ぶと 2 段目でまとめ方を選ぶ（#548）
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("まとめ");
  await expect(palette.getByRole("option")).toHaveText([
    "タスクのグルーピング 環境ごと",
  ]);
  await search.press("Enter");
  // 2 段目の検索欄
  const subSearch = palette.getByRole("combobox", {
    name: "タスクのグルーピング: 候補を検索",
  });
  await expect(subSearch).toHaveAttribute(
    "placeholder",
    "まとめ方を入力（例: タグ）",
  );
  await expect(palette.getByRole("option")).toHaveText([
    "環境ごと 選択中",
    "タグごと",
    "まとめない",
  ]);
  // 2 段目でも絞り込める
  await subSearch.fill("タグ");
  await expect(palette.getByRole("option")).toHaveText(["タグごと"]);
  await subSearch.fill("");
  // コマンドパレットでタグごとにすると、絞り込み・並び順を保ったまままとめ方だけが変わり、未保存の変更になる
  await palette.getByRole("option", { name: "タグごと" }).click();
  await expect(palette).toHaveCount(0);
  await expect(dot).toBeVisible();
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: 未完了（変更あり））",
  );
  await openFilterForm(page);
  await expect(grouping).toHaveValue("tag");
  await expect(sort).toHaveValue("created_newest");
  await expect(
    filter.locator("[data-filter-rule]").getByRole("combobox", { name: "値" }),
  ).toHaveValue("done");
  // 同じ保存済みの絞り込みを適用し直すと、保存したまとめ方（環境ごと）に戻る
  await saved.selectOption({ label: "条件なし" });
  await saved.selectOption({ label: "未完了" });
  await expect(grouping).toHaveValue("environment");
  await expect(dot).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 2 段目では、いまのまとめ方（タグごと → 環境ごとに戻した）に「選択中」と出る
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("グルーピング");
  await search.press("Enter");
  await expect(palette.getByRole("option")).toHaveText([
    "環境ごと 選択中",
    "タグごと",
    "まとめない",
  ]);
  // まとめないにして上書き保存すると、次に適用したときに復元され、再読み込みしても残る
  await palette.getByRole("option", { name: "まとめない" }).click();
  await expect(palette).toHaveCount(0);
  await openFilterForm(page);
  await expect(grouping).toHaveValue("none");
  await filter.getByRole("button", { name: "上書き保存" }).click();
  await saved.selectOption({ label: "条件なし" });
  await expect(grouping).toHaveValue("environment");
  await page.keyboard.press("Escape");
  await expect
    .poll(() => storedFilter(page))
    .toMatchObject({ grouping: "environment", saved: [{ grouping: "none" }] });
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("未完了");
  await search.press("Enter");
  const filterSearch = palette.getByRole("combobox", {
    name: "フィルタを変更…: 候補を検索",
  });
  await filterSearch.fill("未完了");
  await filterSearch.press("Enter");
  await openFilterForm(page);
  await expect(grouping).toHaveValue("none");
});

test("フィルタの「いずれかを含む」で値を複数選んで 1 行で絞り込み、ほかの条件と AND で組み合わせ、保存・再適用できる（#536）", async ({
  page,
}) => {
  await open(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const saved = filter.getByRole("combobox", { name: "保存した絞り込み" });
  const setStatus = async (label: string) => {
    await page.getByRole("combobox", { name: "状態" }).selectOption({ label });
    await expect(page.getByRole("region", { name: "進捗" })).not.toContainText(
      "最終更新: —",
    );
  };
  await createTask(page, "複数A未着手");
  await createTask(page, "複数B進行中");
  await setStatus("進行中");
  await createTask(page, "複数C要確認");
  await setStatus("要確認");
  await createTask(page, "複数D完了");
  await setStatus("完了");
  await createTask(page, "複数E保留");
  await setStatus("保留");
  const names = [
    "複数A未着手",
    "複数B進行中",
    "複数C要確認",
    "複数D完了",
    "複数E保留",
  ];
  const expectShown = async (shown: string[]) => {
    for (const name of names) {
      if (shown.includes(name)) await expect(taskRow(page, name)).toBeVisible();
      else await expect(taskRow(page, name)).toHaveCount(0);
    }
  };

  // タスクの進捗 → いずれかを含む → 未着手・進行中・要確認
  await openTaskList(page);
  await openFilterForm(page);
  await addFilterRule(filter, "タスクの進捗", "未着手");
  const rule = filter.locator("[data-filter-rule]").first();
  await rule.getByRole("combobox", { name: "比較" }).selectOption({
    label: "いずれかを含む",
  });
  const values = rule.getByRole("group", { name: "値" });
  // 選んでいた値から始める
  await expect(values.getByRole("checkbox", { name: "未着手" })).toBeChecked();
  await values.getByRole("checkbox", { name: "進行中" }).check();
  await values.getByRole("checkbox", { name: "要確認" }).check();
  await expectShown(["複数A未着手", "複数B進行中", "複数C要確認"]);
  await expect(filter).toContainText(
    "タスクの進捗 いずれかを含む 未着手・進行中・要確認",
  );

  // 値をすべて外すと、その行は判定に含めない
  for (const label of ["未着手", "進行中", "要確認"]) {
    await values.getByRole("checkbox", { name: label }).uncheck();
  }
  await expectShown(names);
  for (const label of ["未着手", "進行中", "要確認"]) {
    await values.getByRole("checkbox", { name: label }).check();
  }

  // ほかの項目の条件を AND で足すと、両方を満たすものだけが出る（タスクごとに環境を作っている）
  await addFilterRule(filter, "環境", "複数B進行中", "≠");
  await expectShown(["複数A未着手", "複数C要確認"]);

  // 保存して読み直すと、比較とすべての値を復元する
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("進行中のもの");
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await page.keyboard.press("Escape");
  await waitForSavedFilter(page, "進行中のもの");
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expectShown(["複数A未着手", "複数C要確認"]);
  await openFilterForm(page);
  await saved.selectOption({ label: "条件なし" });
  await expectShown(names);
  await saved.selectOption({ label: "進行中のもの" });
  await expectShown(["複数A未着手", "複数C要確認"]);
  await expect(rule.getByRole("combobox", { name: "比較" })).toHaveValue("in");
  for (const label of ["未着手", "進行中", "要確認"]) {
    await expect(values.getByRole("checkbox", { name: label })).toBeChecked();
  }
  await expect(
    values.getByRole("checkbox", { name: "完了" }),
  ).not.toBeChecked();
  // 「=」に戻すと、選んでいた最初の値の条件になる
  await rule
    .getByRole("combobox", { name: "比較" })
    .selectOption({ label: "=" });
  await expect(rule.getByRole("combobox", { name: "値" })).toHaveValue(
    "not_started",
  );
  await saved.selectOption({ label: "条件なし" });
});

test("フィルタの青いドットは、保存済みの絞り込みのどれとも違う条件を適用しているときだけ出す（#534）", async ({
  page,
}) => {
  await open(page);
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const sort = filter.getByRole("combobox", { name: "並び順" });
  const dot = filterButton.getByTestId("filter-dot");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });

  await page.evaluate(() => {
    const empty = { id: "g", combinator: "and", rules: [] };
    localStorage.setItem(
      "monet.threadFilter",
      JSON.stringify({
        current: empty,
        sort: "default",
        showUnassigned: true,
        saved: [
          {
            id: "tasks-only",
            name: "タスクだけ",
            filter: empty,
            sort: "default",
            showUnassigned: false,
          },
        ],
      }),
    );
  });
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(filterButton).toHaveAccessibleName("フィルタ");
  await expect(dot).toHaveCount(0);

  // コマンドパレットから保存済みの絞り込みを適用すると、ドットは出ない
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タスクだけ");
  await search.press("Enter");
  const filterSearch = palette.getByRole("combobox", {
    name: "フィルタを変更…: 候補を検索",
  });
  await filterSearch.fill("タスクだけ");
  await filterSearch.press("Enter");
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: タスクだけ）",
  );
  await expect(dot).toHaveCount(0);

  // 変えると出て、手動で同じ条件に戻すと消える
  await openFilterForm(page);
  await sort.selectOption("created_newest");
  await expect(dot).toBeVisible();
  await sort.selectOption("default");
  await expect(dot).toHaveCount(0);

  // 上書き保存で消える
  await sort.selectOption("created_newest");
  await expect(dot).toBeVisible();
  await filter.getByRole("button", { name: "上書き保存" }).click();
  await expect(dot).toHaveCount(0);

  // 新しい未保存の条件で出て、名前を付けて保存すると消える
  await filter.getByRole("button", { name: "条件を削除" }).click();
  await expect(dot).toBeVisible();
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("すべて新しい順");
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await expect(filterButton).toHaveAccessibleName(
    "フィルタ（適用中: すべて新しい順）",
  );
  await expect(dot).toHaveCount(0);

  // 未保存の条件からクリアすると消える
  await sort.selectOption("priority_highest");
  await expect(dot).toBeVisible();
  await filter
    .getByRole("button", { name: "条件と表示の設定をリセット" })
    .click();
  await expect(filterButton).toHaveAccessibleName("フィルタ");
  await expect(dot).toHaveCount(0);
});

test("未所属にもタスクの進捗条件を適用し、所属元との OR で再表示できる", async ({
  page,
}) => {
  await open(page);
  await newUnassignedChat(page);
  await send(page, "未所属の確認");
  await idle(page);
  await openTaskList(page);
  const row = page.locator("li[data-unassigned]");
  await openFilterForm(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await addFilterRule(filter, "タスクの進捗", "進行中");
  await expect(row).toHaveCount(0);
  await addFilterRule(filter, "所属元", "未所属");
  await filter
    .locator("select")
    .filter({ has: page.locator('option[value="or"]') })
    .first()
    .selectOption("or");
  await expect(row).toContainText("未所属の確認");
});
test("左ペインを環境・スレッドの状態・アーカイブで AND／OR に絞り込み、名前を付けて保存して切り替えられる（#256）", async ({
  page,
}) => {
  // 手順が多く、ほかのテストのタスク・スレッドが増えた後半では 30 秒を超えることがある
  test.setTimeout(60_000);
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const thread = (name: string) =>
    tree.locator("li:not(:has(li))").filter({ hasText: name });
  const filterButton = page.getByRole("button", { name: /^フィルタ/ });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  // 適用中の条件・保存した絞り込みの名前は、ボタンの名前で分かる（#286）
  const summary = {
    expect: (text: string | undefined) =>
      expect(filterButton).toHaveAccessibleName(
        text === undefined ? "フィルタ" : `フィルタ（適用中: ${text}）`,
      ),
  };
  const dot = filterButton.getByTestId("filter-dot");
  const saved = filter.getByRole("combobox", { name: "保存した絞り込み" });

  // 以前の進捗の絞り込みを引き継ぐ
  await page.evaluate(() => {
    localStorage.removeItem("monet.threadFilter");
    localStorage.setItem(
      "cc-manabu.sidebarStatusFilter",
      JSON.stringify(["on_hold"]),
    );
  });
  await page.reload();
  await summary.expect("タスクの進捗 = 保留");
  // フィルタは検索・設定と同じアイコン列に、同じ大きさのアイコンだけで出す（#286）
  const search = page.getByRole("button", { name: "検索", exact: true });
  const [filterBox, searchBox] = await Promise.all([
    filterButton.boundingBox(),
    search.boundingBox(),
  ]);
  expect(filterBox?.y).toBe(searchBox?.y);
  expect(filterBox?.height).toBe(searchBox?.height);
  expect(filterBox?.width).toBe(searchBox?.width);
  await expect(filterButton).not.toContainText("フィルタ");
  // 条件を適用している間は、パネルを閉じていてもドットを出す
  await expect(dot).toBeVisible();
  await openFilterForm(page);
  await expect(dot).toBeVisible();
  await filter.getByRole("button", { name: "条件なしに戻す" }).click();
  await expect(dot).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dot).toHaveCount(0);

  // 開発: 既読のスレッドと、生成中→未読になるスレッド。別件: 既読のスレッド
  await createTask(page, "開発");
  await newChat(page);
  await send(page, "読んだ質問");
  await idle(page);
  await createTask(page, "別件");
  await newChat(page);
  await send(page, "別件の質問");
  await idle(page);
  await openTask(page, "開発");
  await newChat(page);
  await send(page, "ゆっくり未読にする");
  await thread("読んだ質問").click();

  // 環境 = 開発 AND（スレッドの状態 = 回答生成中 OR 回答完了・未読）
  await openFilterForm(page);
  await addFilterRule(filter, "環境", "開発");
  await filter.getByRole("button", { name: "グループを追加" }).click();
  const group = filter.locator('[data-filter-group="nested"]');
  await setFilterRule(
    group.locator("[data-filter-rule]").first(),
    "スレッドの状態",
    "回答生成中",
  );
  await group.getByRole("button", { name: "グループに条件を追加" }).click();
  await setFilterRule(
    group.locator("[data-filter-rule]").last(),
    "スレッドの状態",
    "回答完了・未読",
  );
  await expect(
    group.getByRole("combobox", { name: "グループの組み合わせ" }),
  ).toHaveValue("or");
  await summary.expect(
    "環境 = 開発 かつ （スレッドの状態 = 回答生成中 または スレッドの状態 = 回答完了・未読）",
  );
  // 生成中のスレッドと、現在開いている既読スレッドだけが表示される（#1052）
  await expect(thread("ゆっくり未読にする")).toBeVisible();
  await expect(thread("読んだ質問")).toBeVisible();
  await expect(thread("別件の質問")).toHaveCount(0);
  await expect(taskRow(page, "開発")).toBeVisible();
  await expect(taskRow(page, "別件")).toHaveCount(0);

  // 名前を付けて保存する
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("開発の未読・生成中");
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await summary.expect("開発の未読・生成中");
  await page.keyboard.press("Escape");
  // 保存した絞り込みと同じ条件を適用している間は、ドットを出さない（#534）
  await expect(dot).toHaveCount(0);

  // 回答が終わると未読として出続け、開いて既読になっても開いている間は一覧に残り、離れると消える（#466）
  await expect(thread("ゆっくり未読にする")).toBeVisible();
  await expect
    .poll(() => unreadCount(page, ["ゆっくり未読にする"]), { timeout: 15_000 })
    .toBeGreaterThan(0);
  await expect(thread("ゆっくり未読にする")).toBeVisible();
  await thread("ゆっくり未読にする").click();
  await expect(thread("ゆっくり未読にする")).toBeVisible();
  await expect.poll(() => unreadCount(page, ["ゆっくり未読にする"])).toBe(0);
  await expect(thread("ゆっくり未読にする")).toBeVisible();
  // 別の画面へ離れると、既読なので一覧から消える
  await taskRow(page, "開発").click();
  await expect(thread("ゆっくり未読にする")).toHaveCount(0);

  // スレッドをアーカイブすると通常の一覧から消え、アーカイブの条件で見つけて復元できる
  await openFilterForm(page);
  await saved.selectOption({ label: "条件なし" });
  await page.keyboard.press("Escape");
  await summary.expect(undefined);
  const other = thread("別件の質問");
  await other.hover();
  await other
    .getByRole("button", { name: "「別件の質問」をアーカイブ" })
    .click();
  await expect(thread("別件の質問")).toHaveCount(0);
  await expect(taskRow(page, "別件")).toBeVisible();
  await openFilterForm(page);
  await addFilterRule(filter, "スレッドのアーカイブ", "アーカイブ済み");
  await expect(thread("別件の質問")).toContainText("アーカイブ済み");
  await expect(thread("読んだ質問")).toHaveCount(0);
  await filter.getByRole("button", { name: "名前を付けて保存" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("アーカイブ済み");
  await filter.getByRole("button", { name: "保存", exact: true }).click();
  await page.keyboard.press("Escape");
  await thread("別件の質問").hover();
  await thread("別件の質問")
    .getByRole("button", { name: "「別件の質問」を復元" })
    .click();
  await expect(thread("別件の質問")).toHaveCount(0);

  // 保存した絞り込みを選ぶだけで切り替え、条件なしに戻せる
  await openFilterForm(page);
  await saved.selectOption({ label: "開発の未読・生成中" });
  await summary.expect("開発の未読・生成中");
  await saved.selectOption({ label: "条件なし" });
  await summary.expect(undefined);
  await expect(thread("別件の質問")).toBeVisible();
  await expect(thread("読んだ質問")).toBeVisible();
  // 復元したスレッドは、所属と履歴を保つ
  await page.keyboard.press("Escape");
  await thread("別件の質問").click();
  await expect(page.getByText("了解: 別件の質問")).toBeVisible();
  await expect(taskItem(page, "別件")).toContainText("別件の質問");

  // 保存した絞り込みを更新（上書き保存）・名前の変更・削除できる
  await openFilterForm(page);
  await saved.selectOption({ label: "アーカイブ済み" });
  await setFilterRule(
    filter.locator("[data-filter-rule]").first(),
    "スレッドのアーカイブ",
    "アーカイブされていない",
  );
  await summary.expect("アーカイブ済み（変更あり）");
  await filter.getByRole("button", { name: "上書き保存" }).click();
  await summary.expect("アーカイブ済み");
  await filter.getByRole("button", { name: "名前を変更" }).click();
  await filter
    .getByRole("textbox", { name: "絞り込みの新しい名前" })
    .fill("アーカイブなし");
  await filter.getByRole("button", { name: "変更", exact: true }).click();
  await summary.expect("アーカイブなし");

  // 再読み込みしても、保存した絞り込みと最後に適用した条件を戻す
  await waitForSavedFilter(page, "アーカイブなし");
  await page.reload();
  await summary.expect("アーカイブなし");
  await openFilterForm(page);
  await expect(saved.locator("option")).toHaveText([
    "条件なし",
    "開発の未読・生成中",
    "アーカイブなし",
  ]);
  await filter.getByRole("button", { name: "削除", exact: true }).click();
  await expect(saved.locator("option")).toHaveText([
    "条件なし",
    "開発の未読・生成中",
  ]);
  await summary.expect("スレッドのアーカイブ = アーカイブされていない");
});

test("入力欄のプレースホルダーは狭い画面のメイン・サイドチャットでも 1 行に収まり、キー操作は説明と送信ボタンから分かる（#260）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  /** プレースホルダーが入力欄の幅に 1 行で収まるか。 */
  const fitsOneLine = (input: Locator) =>
    input.evaluate((element) => {
      const textarea = element as HTMLTextAreaElement;
      const style = getComputedStyle(textarea);
      const context = document.createElement("canvas").getContext("2d");
      if (context === null) return false;
      context.font = `${style.fontSize} ${style.fontFamily}`;
      const width =
        textarea.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      return context.measureText(textarea.placeholder).width <= width;
    });

  await newChat(page);
  await expect(mainInput).toHaveAttribute("placeholder", "メッセージを入力");
  await expect(mainInput).toHaveAccessibleDescription(
    /Enter で送信、Shift\+Enter で改行。(⌘|Ctrl\+)Enter で現在地を維持して送信。画像は貼り付け・ドロップ・添付ボタンで追加できます。/,
  );
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toHaveAttribute("title", /Enter.*Shift\+Enter で改行/);
  await send(page, "ゆっくり数えて");
  await expect(mainInput).toHaveAttribute("placeholder", "メッセージを予約");
  await main.getByRole("button", { name: "停止" }).click();
  await idle(page);
  await send(page, "引用する回答");
  await idle(page);

  // 狭い画面（左ペインを閉じたスマートフォンの幅）でも、メインとサイドチャットのプレースホルダーが 1 行に収まる
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await fitsOneLine(mainInput)).toBe(true);
  await page.setViewportSize({ width: 1280, height: 800 });
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  const sideInput = page
    .getByRole("complementary", { name: "サイドチャット" })
    .getByRole("textbox", { name: "サイドチャットのメッセージ" });
  await expect(sideInput).toHaveAttribute("placeholder", "メッセージを入力");
  expect(await fitsOneLine(sideInput)).toBe(true);
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await fitsOneLine(sideInput)).toBe(true);
  // 複数行で編集できる
  await sideInput.fill("1 行目");
  await sideInput.press("Shift+Enter");
  await sideInput.pressSequentially("2 行目");
  await expect(sideInput).toHaveValue("1 行目\n2 行目");
});

test("回答の本文に Web 検索・Slack・Cosense の出典バッジを付け、再読み込み・分岐のあとも同じ記述に付く（#258）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await newChat(page);
  await send(page, "出典を付けて答えて");
  await idle(page);
  const answer = main.locator("[data-assistant-message]").last();
  const badges = answer.locator("[data-citation]");

  const expectBadges = async () => {
    // 同じ箇所の複数の出典と、同じ出典の再引用（同じ番号）
    await expect(badges).toHaveText(["1", "2", "3", "1"]);
    await expect(badges.nth(0)).toHaveAccessibleName(
      "出典 1: Web「Welcome to Bun」",
    );
    await expect(badges.nth(0)).toHaveAttribute("href", "https://bun.sh/docs");
    await expect(badges.nth(0)).toHaveAttribute("target", "_blank");
    await expect(badges.nth(1)).toHaveAccessibleName("出典 2: Slack「dev」");
    await expect(badges.nth(1)).toHaveAttribute(
      "href",
      "https://example.slack.com/archives/C1/p1700000000000100",
    );
    await expect(badges.nth(2)).toHaveAccessibleName(
      "出典 3: Cosense「認可 設計」",
    );
    // バッジは根拠を付けた文・項目の末尾に付く
    await expect(
      answer
        .locator("p", { hasText: "ランタイムです" })
        .locator("[data-citation]"),
    ).toHaveText(["1"]);
    await expect(
      answer
        .locator("li", { hasText: "金曜にデプロイ" })
        .locator("[data-citation]"),
    ).toHaveText(["2", "3"]);
    // 検索結果に無い URL は、バッジにせず通常のリンクのまま
    await expect(
      answer
        .locator("li", { hasText: "検索結果に無い" })
        .locator("[data-citation]"),
    ).toHaveCount(0);
    await expect(
      answer.locator("li", { hasText: "検索結果に無い" }),
    ).toContainText("出典");
  };
  await expectBadges();

  // ホバーで種類・タイトル・抜粋を出す
  await badges.nth(1).hover();
  const card = page.getByRole("tooltip");
  await expect(card).toContainText("Slack");
  await expect(card).toContainText("金曜にデプロイします");

  // 再読み込みしても、同じ記述に同じ番号のバッジが付く
  await page.reload();
  await expectBadges();

  // 分岐した会話でも、引き継いだ回答の出典はそのまま
  await main.getByRole("button", { name: "ここから分岐" }).last().click();
  await send(page, "続けて");
  await idle(page);
  await expect(
    main.locator("[data-assistant-message]").first().locator("[data-citation]"),
  ).toHaveText(["1", "2", "3", "1"]);
});

test("サイドバーをボタンと ⌘B（Ctrl+B）で畳んで開け、リロードしても保たれる", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  await expect(sidebar).toBeVisible();
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect(sidebar).toBeHidden();
  const reopen = page.getByRole("button", { name: "サイドバーを開く" });
  await expect(reopen).toHaveAttribute("aria-expanded", "false");
  await page.reload();
  await expect(sidebar).toBeHidden();
  await page.keyboard.press("ControlOrMeta+B");
  await expect(sidebar).toBeVisible();

  // 入力欄で書いている途中でも効き、ヘッダーに開いているスレッドの名前が出る
  await newChat(page);
  await expect(page.getByRole("main").locator("header")).toContainText(
    "新しいスレッド",
  );
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("下書き");
  await box.press("ControlOrMeta+B");
  await expect(sidebar).toBeHidden();
  await expect(box).toHaveValue("下書き");
  await box.press("ControlOrMeta+B");
  await expect(sidebar).toBeVisible();
});

test("左サイドバーの幅をドラッグとキーボードで変え、開き直しや再読み込みでも保つ（#185）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const main = page.locator("main");
  const handle = page.getByRole("separator", { name: "サイドバーの幅" });
  const widthOf = async (locator: Locator) =>
    Math.round((await locator.boundingBox())?.width ?? 0);

  // 保存していなければ既定の幅
  await expect.poll(() => widthOf(sidebar)).toBe(256);

  // ドラッグの間、サイドバーとメインパネルが追従する
  const box = await handle.boundingBox();
  if (box === null) throw new Error("ハンドルが見えない");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 60, y, { steps: 4 });
  await expect.poll(() => widthOf(sidebar)).toBe(316);
  await expect.poll(() => widthOf(main)).toBe(1280 - 316);
  await page.mouse.move(x + 100, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => widthOf(sidebar)).toBe(356);
  await expect(handle).toHaveAttribute("aria-valuenow", "356");

  // キーボードでも変えられる
  await handle.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(handle).toHaveAttribute("aria-valuenow", "340");
  await expect.poll(() => widthOf(sidebar)).toBe(340);

  // 閉じて開き直しても、再読み込みしても戻る
  await page.keyboard.press("ControlOrMeta+B");
  await expect(sidebar).toBeHidden();
  await expect(handle).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+B");
  await expect.poll(() => widthOf(sidebar)).toBe(340);
  await page.reload();
  await expect(sidebar).toBeVisible();
  await expect.poll(() => widthOf(sidebar)).toBe(340);

  // 広げすぎてもメインパネルの幅は残し、画面を狭くしても収める
  await handle.focus();
  await page.keyboard.press("End");
  await expect.poll(() => widthOf(main)).toBe(360);
  await page.setViewportSize({ width: 800, height: 800 });
  await expect.poll(() => widthOf(main)).toBe(360);
  await expect.poll(() => widthOf(sidebar)).toBe(440);
  await page.keyboard.press("Home");
  await expect.poll(() => widthOf(sidebar)).toBe(232);
});

test("右側のペインの幅をドラッグとキーボードで変え、開き直しや再読み込みでも保つ（#209）", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  await open(page);
  await createTask(page, "右ペインの幅");
  await openWiki(page, "右ペインの幅");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("幅の検証");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("右側のペインと並べる。");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByRole("heading", { name: "幅の検証" })).toBeVisible();

  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const handle = page.getByRole("separator", { name: "右側のペインの幅" });
  const widthOf = async (locator: Locator) =>
    Math.round((await locator.boundingBox())?.width ?? 0);
  const rightOf = async (locator: Locator) => {
    const box = await locator.boundingBox();
    return Math.round((box?.x ?? 0) + (box?.width ?? 0));
  };

  // 閉じている間はハンドルを出さない。保存していなければ既定の幅（並べる領域の 42%）
  await expect(handle).toHaveCount(0);
  await askNoteNew(page);
  await expect(side).toBeVisible();
  // 並べる領域 = 1600 - サイドバー 256 = 1344（ノート一覧は既定で折りたたみ。#845）
  const baseWidth = Math.round(1344 * 0.42);
  await expect.poll(() => widthOf(side)).toBe(baseWidth);
  await expect(handle).toHaveAttribute("aria-valuemax", String(1344 - 360));

  // 左へドラッグすると広がり、右端は画面の端のまま
  const box = await handle.boundingBox();
  if (box === null) throw new Error("ハンドルが見えない");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 60, y, { steps: 4 });
  await expect.poll(() => widthOf(side)).toBe(baseWidth + 60);
  await page.mouse.move(x - 100, y, { steps: 4 });
  await page.mouse.up();
  await expect.poll(() => widthOf(side)).toBe(baseWidth + 100);
  await expect.poll(() => rightOf(side)).toBe(1600);
  await expect(handle).toHaveAttribute(
    "aria-valuenow",
    String(baseWidth + 100),
  );

  // キーボードでは → で狭まる
  await handle.focus();
  await page.keyboard.press("ArrowRight");
  await expect(handle).toHaveAttribute("aria-valuenow", String(baseWidth + 84));
  await expect.poll(() => widthOf(side)).toBe(baseWidth + 84);

  // 閉じて開き直しても、再読み込みしても戻る
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(handle).toHaveCount(0);
  await askNoteNew(page);
  await expect.poll(() => widthOf(side)).toBe(baseWidth + 84);
  await page.reload();
  await askNoteNew(page);
  await expect.poll(() => widthOf(side)).toBe(baseWidth + 84);

  // 左サイドバーを広げきっても、ノートの本文と右側のペインの幅を残す（ノート一覧展開時は一覧の幅も残す）
  const sidebarHandle = page.getByRole("separator", {
    name: "サイドバーの幅",
  });
  await sidebarHandle.focus();
  await page.keyboard.press("End");
  await expect(sidebarHandle).toHaveAttribute(
    "aria-valuenow",
    String(1600 - 360 - 320),
  );
  await expect.poll(() => widthOf(side)).toBe(320);
  await page.getByRole("button", { name: "ノート一覧を開く" }).click();
  await expect(sidebarHandle).toHaveAttribute(
    "aria-valuemax",
    String(1600 - 360 - 240 - 320),
  );
  await page.getByRole("button", { name: "ノート一覧を折りたたむ" }).click();
  // 右側のペインを閉じると、サイドバーはまた広げられる
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(sidebarHandle).toHaveAttribute(
    "aria-valuemax",
    String(1600 - 360),
  );
  await sidebarHandle.focus();
  await page.keyboard.press("Home");

  // 狭い画面では右側のペインを単独で、画面幅に合わせて表示する（ハンドルは出さない）
  await page.setViewportSize({ width: 800, height: 900 });
  await askNoteNew(page);
  await expect(side).toBeVisible();
  await expect(handle).toBeHidden();
});

test("macOS では Ctrl+B を入力欄に渡し、⌘B でサイドバーを開閉する", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "platform", { value: "MacIntel" });
  });
  await open(page);
  await newChat(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.focus();
  const defaultAllowed = await box.evaluate((input) =>
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    ),
  );
  expect(defaultAllowed).toBe(true);
  await expect(sidebar).toBeVisible();

  await box.press("Meta+B");
  await expect(sidebar).toBeHidden();
});

for (const width of [1440, 1280, 1100]) {
  test(`右側のペインを広げていても、サイドチャットから開いたノートはサイドチャットの隣に並ぶ（#298、幅 ${width}）`, async ({
    page,
  }) => {
    // 右側のペインを最大まで広げて保存してある
    await page.addInitScript(() =>
      localStorage.setItem("monet.sidePanelWidth", "5000"),
    );
    await page.setViewportSize({ width, height: 800 });
    await open(page);
    const name = `広げた幅 ${width}`;
    await createTask(page, name);
    await openWiki(page, name);
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("認可");
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("権限を決める仕組み。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: "認可" })).toBeVisible();
    await openTask(page, name);
    await newChat(page);
    await send(page, "認可 の方式を比べて");
    await idle(page);

    const main = page.getByRole("region", { name: "メインのチャット" });
    const stack = page.locator("[data-column-stack]");
    const columns = stack.locator(":scope > [data-column]");
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const sideInput = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    const notes = page.getByRole("complementary", { name: "ノート" });
    /** カラムの左右の端（横スクロールの見えている範囲と比べる）。 */
    const edges = (column: Locator) =>
      column.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const area = element.parentElement?.getBoundingClientRect();
        return {
          left: Math.round(box.left),
          right: Math.round(box.right),
          areaLeft: Math.round(area?.left ?? 0),
          areaRight: Math.round(area?.right ?? 0),
          areaWidth: Math.round(area?.width ?? 0),
        };
      });
    const inView = async (column: Locator) => {
      const box = await edges(column);
      return box.left >= box.areaLeft - 1 && box.right <= box.areaRight + 1;
    };

    await selectLastAnswerParagraph(page);
    await askSelectionIn(main);
    await sideInput.fill("認可 とは");
    await sideInput.press("Enter");
    const sideTerm = side.locator(
      "[data-assistant-message] button[data-wiki-term]",
      {
        hasText: "認可",
      },
    );
    await expect(sideTerm.last()).toBeVisible({ timeout: 15_000 });
    // 1 つだけ開いているときは、広げた幅（メインの最小幅を残すところまで）で出す
    const wide = await edges(columns.nth(1));
    expect(wide.right - wide.left).toBeGreaterThan(wide.areaWidth / 2);
    await sideInput.fill("サイドの下書き");

    await sideTerm.last().click();
    await expect(notes.getByRole("heading", { name: "認可" })).toBeVisible();
    // メイン・サイドチャット・ノートの 3 列で、ノートはサイドチャットのすぐ右に並び、
    // どちらも見えている範囲に収まる（サイドチャットがノートに入れ替わったように見えない）
    await expect(columns).toHaveCount(3);
    await expect.poll(() => inView(columns.nth(2))).toBe(true);
    await expect.poll(() => inView(columns.nth(1))).toBe(true);
    const sideBox = await edges(columns.nth(1));
    const noteBox = await edges(columns.nth(2));
    expect(Math.abs(noteBox.left - sideBox.right)).toBeLessThanOrEqual(1);
    expect(sideBox.right - sideBox.left).toBeLessThanOrEqual(
      sideBox.areaWidth / 2 + 1,
    );
    await expect(
      side
        .getByRole("heading", { level: 2 })
        .or(side.locator("header"))
        .first(),
    ).toBeInViewport();
    await expect(sideInput).toHaveValue("サイドの下書き");

    // ノートを閉じると、サイドチャットは広げた幅に戻り、続けて読める
    await notes.getByRole("button", { name: "ノートを閉じる" }).click();
    await expect(columns).toHaveCount(2);
    await expect
      .poll(async () => {
        const box = await edges(columns.nth(1));
        return box.right - box.left;
      })
      .toBe(wide.right - wide.left);
    await expect(sideInput).toHaveValue("サイドの下書き");
  });
}

test("開いているカラムの起点を、元のカラムの中でカラムと同じ色で強調し、番号は出さない（#267・#299）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "起点の強調");
  for (const [title, body] of [
    ["関係タプル", "主体と 認可モデル をつなぐ。"],
    ["認可モデル", "権限を決める仕組み。"],
  ] as const) {
    await openWiki(page, "起点の強調");
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page.getByRole("textbox", { name: "本文（Markdown）" }).fill(body);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(page.getByRole("heading", { name: title })).toBeVisible();
  }
  await openTask(page, "起点の強調");
  await newChat(page);
  await send(page, "関係タプル の話と、もう一度 関係タプル の話");
  await idle(page);

  const main = page.getByRole("region", { name: "メインのチャット" });
  const answer = main.locator("[data-assistant-message]").last();
  const tuples = answer.locator("[data-origin-anchor]", {
    has: page.locator("button[data-wiki-term]", { hasText: "関係タプル" }),
  });
  const pane = page.getByRole("complementary", { name: "ノート" });
  const origins = page.locator("[data-column-origin]");
  const bars = page.locator("[data-column-origin-bar]");
  const colorOf = (locator: Locator) =>
    locator.getAttribute("data-column-origin-color");
  // 番号は出さない（#299）。カラム上部の色付きラインと、起点の同じ色で対応を示す
  const expectNoNumbers = async () => {
    await expect(page.locator("[data-column-origin-badge]")).toHaveCount(0);
    // 起点にも番号を添えない（属性は空で、::after に数字を出さない）
    expect(
      await origins.evaluateAll((elements) =>
        elements.flatMap((element) => {
          const after = getComputedStyle(element, "::after").content;
          const value = element.getAttribute("data-column-origin");
          return after === "none" && value === "" ? [] : [`${value}:${after}`];
        }),
      ),
    ).toEqual([]);
  };
  await expect(tuples).toHaveCount(2);

  // 2 つ目の用語から開くと、押した方だけを強調し、カラムにも同じ色のラインを付ける
  await tuples.nth(1).locator("button[data-wiki-term]").click();
  await expect(pane.getByRole("heading", { name: "関係タプル" })).toBeVisible();
  await expect(origins).toHaveCount(1);
  await expect(tuples.nth(1)).toHaveAttribute("data-column-origin", "");
  await expect(tuples.nth(0)).not.toHaveAttribute("data-column-origin");
  await expect(bars).toHaveCount(1);
  expect(await colorOf(tuples.nth(1))).toBe(
    await bars.first().getAttribute("data-column-origin-bar"),
  );
  await expectNoNumbers();

  // 別の箇所から同じノートを開くと、そのカラムに移り、今押した箇所を同じ色で強調する
  await tuples.nth(0).locator("button[data-wiki-term]").click();
  await expect(pane).toHaveCount(1);
  await expect(tuples.nth(0)).toHaveAttribute("data-column-origin", "");
  await expect(tuples.nth(1)).not.toHaveAttribute("data-column-origin");
  expect(await colorOf(tuples.nth(0))).toBe(
    await bars.first().getAttribute("data-column-origin-bar"),
  );

  // ノートの中の用語から開くと、そのノートの中の起点を 2 つ目のカラムの色で強調する
  const paneTerm = pane.locator("[data-origin-anchor]", {
    has: page.locator("button[data-wiki-term]", { hasText: "認可モデル" }),
  });
  await paneTerm.locator("button[data-wiki-term]").click();
  await expect(pane).toHaveCount(2);
  await expect(paneTerm).toHaveAttribute("data-column-origin", "");
  await expect(tuples.nth(0)).toHaveAttribute("data-column-origin", "");
  await expect(bars).toHaveCount(2);
  // 色はカラムごとに分ける
  expect(await colorOf(paneTerm)).not.toBe(await colorOf(tuples.nth(0)));
  expect(await colorOf(paneTerm)).toBe(
    await bars.nth(1).getAttribute("data-column-origin-bar"),
  );
  await expectNoNumbers();

  // カラムを閉じると、その起点の強調を外す
  await pane.last().getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(paneTerm).not.toHaveAttribute("data-column-origin");
  await expect(tuples.nth(0)).toHaveAttribute("data-column-origin", "");
  await pane.getByRole("button", { name: "ノートを閉じる" }).click();
  await expect(origins).toHaveCount(0);
  await expect(bars).toHaveCount(0);

  // 紫の破線からサイドチャットを開くと、その破線をカラムと同じ色で強調する
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await selectAnswerText(answer, "もう一度");
  await askSelectionIn(page);
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await sideInput.fill("どういうこと？");
  await sideInput.press("Enter");
  await expect(side.getByText(/^了解: 以下は/)).toBeVisible();
  await expect
    .poll(() => highlightTexts(page, "monet-side-quote"))
    .toEqual(["もう一度"]);
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect
    .poll(() => highlightTexts(page, "monet-origin-quote-1"))
    .toEqual([]);
  const point = await page.evaluate(() => {
    const range = [
      ...(CSS.highlights.get("monet-side-quote") ?? []),
    ][0] as Range;
    range.startContainer.parentElement?.scrollIntoView({ block: "center" });
    const rect = range.getClientRects()[0];
    if (rect === undefined) throw new Error("no rect");
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(side).toBeVisible();
  await expect
    .poll(() => highlightTexts(page, "monet-origin-quote-1"))
    .toEqual(["もう一度"]);
  // ノートも開くと、それぞれの起点を別の番号・色で示す
  await tuples.nth(1).locator("button[data-wiki-term]").click();
  await expect(pane).toHaveCount(1);
  await expect(side).toHaveCount(0);
  await page.locator("[data-path-switcher]").getByRole("button").click();
  await page
    .getByRole("menuitem", { name: /サイドチャット|についての質問|会話/ })
    .click();
  await expect(side).toBeVisible();
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect
    .poll(() => highlightTexts(page, "monet-origin-quote-1"))
    .toEqual([]);
});

test("入力欄は読むために開いた会話では閉じておき、「メッセージを追加」から開く（#272）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("region", { name: "入力欄" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = main.getByTestId("open-composer");
  const notice = main.getByText("この回答の続きとして分岐します。");

  // 新しい空の会話では、最初のメッセージを書けるよう開いている
  await newChat(page);
  await expect(box).toBeVisible();
  await expect(opener).toHaveCount(0);
  await send(page, "最初の質問");
  await idle(page);
  await send(page, "二つ目の質問");
  await idle(page);

  // 開き直すと、入力欄は閉じている。回答がまだなくても「メッセージを追加」で開ける
  await page.reload();
  await expect(main.getByText("了解: 二つ目の質問")).toBeVisible();
  await expect(composer).toBeHidden();
  await expect(opener).toBeVisible();
  await opener.click();
  await expect(box).toBeFocused();

  // 閉じて開き直しても、下書きは残る
  await box.fill("書きかけ");
  await main.getByRole("button", { name: "入力欄を閉じる" }).click();
  await expect(composer).toBeHidden();
  await opener.click();
  await expect(box).toHaveValue("書きかけ");
  await main.getByRole("button", { name: "入力欄を閉じる" }).click();

  // 末尾の回答の「ここから分岐」も、途中の回答と同じくメニューを挟まずに新しい分岐として書き始める
  // （アイコンだけ。#287, #459）
  const lastAnswer = main.locator("[data-assistant-message]").last();
  const branchLast = lastAnswer.getByRole("button", { name: "ここから分岐" });
  await expect(branchLast).toHaveText("");
  await expect(branchLast).not.toHaveAttribute("aria-haspopup", "dialog");
  await expect(
    main.locator("[data-assistant-message]").getByRole("button", {
      name: "メッセージを追加",
    }),
  ).toHaveCount(0);
  await branchLast.click();
  await expect(notice).toBeVisible();
  await expect(box).toBeFocused();
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(notice).toHaveCount(0);

  // この会話の続きは「メッセージを追加」から書く（#459）
  await main.getByRole("button", { name: "入力欄を閉じる" }).click();
  await opener.click();
  await expect(box).toBeFocused();
  await expect(box).toHaveValue("書きかけ");
  await expect(notice).toHaveCount(0);
  await box.fill("続きの質問");
  await box.press("Enter");
  await expect(main.getByText("了解: 続きの質問")).toBeVisible();
  await idle(page);
  await expect(branchMenu(page).trigger).toHaveCount(0);

  // 途中の回答の「ここから分岐」は、その回答を起点に新しい分岐として書く。取り消せる
  await page.reload();
  await expect(composer).toBeHidden();
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await expect(notice).toBeVisible();
  await expect(main.getByTestId("branch-origin")).toContainText(
    "了解: 最初の質問",
  );
  await expect(box).toBeFocused();
  await main.getByRole("button", { name: "取り消す" }).click();
  await expect(notice).toHaveCount(0);
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await box.fill("途中から分岐");
  await box.press("Enter");
  await expect(main.getByText("了解: 途中から分岐")).toBeVisible();
  await idle(page);
  await expect(branchMenu(page).trigger).toContainText("途中から分岐");

  // 既存の分岐は、分岐のメニューから開ける
  await branchMenu(page).select("元の会話");
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await main
    .locator("[data-assistant-message]")
    .first()
    .getByRole("button", { name: "ここから分岐" })
    .click();
  await expect(
    page
      .getByRole("dialog", { name: "ここから分岐" })
      .getByRole("button", { name: "途中から分岐（元の会話 から分岐）" }),
  ).toBeVisible();
});

test("Codex の同じ会話を再試行して質問を一度だけ送る（#662）", async ({
  page,
}, testInfo) => {
  await open(page);
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { agent: "codex", model: CODEX_WRITER_FIXTURE_MODEL } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}`);
  await send(page, "Codex の最初の質問");
  await expect(
    page.getByText("Codex の回答: Codex の最初の質問", { exact: true }),
  ).toBeVisible();
  await idle(page);
  await send(page, "Codex で続ける質問");
  await expect(
    page.getByRole("alert").filter({ hasText: "別の処理がこの会話を使用" }),
  ).toBeVisible();
  await idle(page);

  await page.reload();
  const retry = page.getByRole("button", { name: "再試行", exact: true });
  await expect(retry).toBeVisible();
  await testInfo.attach("Codex の使用中の案内と再試行", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await retry.click();
  await expect(
    page.getByText("Codex の回答: Codex で続ける質問", { exact: true }),
  ).toBeVisible();
  await idle(page);
  await expect(
    page
      .locator("[data-user-message]")
      .filter({ hasText: "Codex で続ける質問" }),
  ).toHaveCount(1);
  await expect(retry).toHaveCount(0);
  await testInfo.attach("同じ会話で Codex の回答が返った状態", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("新規スレッドで会話に使う AI を選び、使えない AI は理由と手順を出す（#265）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI" });

  // 新規スレッドでは Claude Code が選ばれている
  await newChat(page);
  await expect(agent).toHaveValue("claude-code");

  // 使えない AI を選ぶと、理由と設定の手順を出し、切り替えない
  await agent.selectOption("copilot");
  const notice = main
    .getByRole("alert")
    .filter({ hasText: "GitHub Copilot は使えません" });
  await expect(notice).toContainText("見つかりません");
  await expect(notice).toContainText("GitHub Copilot CLI をインストールする");
  await expect(agent).toHaveValue("claude-code");
  await notice.getByRole("button", { name: "閉じる" }).click();
  await expect(notice).toHaveCount(0);

  // Codex を選ぶと、Codex のモデルを出す
  await agent.selectOption("codex");
  await expect(agent).toHaveValue("codex");
  await expect(modelButton(main)).toHaveAttribute("data-model", "gpt-test");
  await send(page, "Codex で質問");
  await expect(main.getByText("了解: Codex で質問")).toBeVisible();
  await idle(page);
  // 送ったあとも、現在の AI が分かり、変更できる（#679）
  await expect(agent).toHaveValue("codex");
  await expect(agent).toBeEnabled();

  // 再読み込みしても、同じ AI で続けられる
  await page.reload();
  await openComposer(page);
  await expect(agent).toHaveValue("codex");
  await send(page, "続きの質問");
  await expect(main.getByText("了解: 続きの質問")).toBeVisible();
  await idle(page);

  await newChat(page);
  await send(page, "Claude で質問");
  await idle(page);
  await expect(agent).toHaveValue("claude-code");
});

test("コマンドパレットで、選択中の会話の回答だけを一括で展開・折りたたみできる（#285）", async ({
  page,
}) => {
  await open(page);
  await page.setViewportSize({ width: 1600, height: 900 });
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const expandAll = palette.getByRole("option", { name: "すべての回答を展開" });
  const collapseAll = palette.getByRole("option", {
    name: "すべての回答を折りたたむ",
  });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const sides = page.getByRole("complementary", { name: "サイドチャット" });
  const openPalette = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible();
  };
  /** パレットの操作が有効か（無効なら aria-disabled）。 */
  const expectEnabled = async (expand: boolean, collapse: boolean) => {
    for (const [option, enabled] of [
      [expandAll, expand],
      [collapseAll, collapse],
    ] as const) {
      if (enabled) await expect(option).not.toHaveAttribute("aria-disabled");
      else await expect(option).toHaveAttribute("aria-disabled", "true");
    }
  };

  // 会話を開いていなければ、どちらも実行できない
  await openPalette();
  await expectEnabled(false, false);
  // 無効な操作は押しても実行しない（Playwright は無効な要素を待つので、強制的に押す）
  await expandAll.click({ force: true });
  await expect(palette).toBeVisible();
  await search.press("Escape");

  await newChat(page);
  await send(page, "一つ目の質問");
  await idle(page);
  await send(page, "二つ目の質問");
  await idle(page);
  await send(page, "三つ目の質問");
  await idle(page);
  const mainExpanded = main.locator(
    'button[aria-controls^="answer-"][aria-expanded="true"]',
  );
  const mainCollapsed = main.locator(
    'button[aria-controls^="answer-"][aria-expanded="false"]',
  );
  // 最新の回答だけ開いている（開閉が混在）ので、両方とも実行できる
  await expect(mainExpanded).toHaveCount(1);
  await openPalette();
  await expectEnabled(true, true);
  await search.fill("すべての回答を展開");
  await search.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(mainExpanded).toHaveCount(3);
  await expect(main.getByText("了解: 一つ目の質問")).toBeVisible();

  // すべて開いていれば、展開はグレーアウトし、キーボードでもクリックでも実行しない
  await openPalette();
  await expectEnabled(false, true);
  await search.fill("すべての回答を展開");
  await search.press("Enter");
  await expect(palette).toBeVisible();
  // 無効な操作は押しても実行しない（Playwright は無効な要素を待つので、強制的に押す）
  await expandAll.click({ force: true });
  await expect(palette).toBeVisible();
  await search.fill("");
  await collapseAll.click();
  await expect(palette).toHaveCount(0);
  await expect(mainCollapsed).toHaveCount(3);
  // 折りたたんでも質問は読める
  await expect(main.getByText("二つ目の質問", { exact: true })).toBeVisible();
  await expect(main.getByText("了解: 二つ目の質問")).toBeHidden();
  await openPalette();
  await expectEnabled(true, false);
  await search.press("Escape");

  // サイドチャットを開く
  const turnsIn = (scope: Locator) =>
    scope.locator('button[aria-controls^="answer-"]');
  await mainCollapsed.first().click();
  await selectAnswerParagraph(main.locator("[data-assistant-message]").first());
  await askSelectionIn(main);
  const firstSide = sides.first();
  const firstInput = firstSide.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await firstInput.fill("サイドの一つ目");
  await firstInput.press("Enter");
  await expect(turnsIn(firstSide)).toHaveCount(1);
  await expect(
    firstSide.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  await firstInput.fill("サイドの二つ目");
  await firstInput.press("Enter");
  await expect(turnsIn(firstSide)).toHaveCount(2);
  await expect(
    firstSide.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible({ timeout: 15_000 });
  const expandedIn = (scope: Locator) =>
    scope.locator('button[aria-controls^="answer-"][aria-expanded="true"]');
  const collapsedIn = (scope: Locator) =>
    scope.locator('button[aria-controls^="answer-"][aria-expanded="false"]');
  const mainOpenBefore = await expandedIn(main).count();

  // サイドチャットをクリックして選ぶと、その会話だけを開閉する
  await firstSide.getByText("サイドの二つ目", { exact: true }).first().click();
  await expect(collapsedIn(firstSide)).toHaveCount(1);
  await openPalette();
  await expectEnabled(true, true);
  await search.fill("すべての回答を展開");
  await search.press("Enter");
  await expect(collapsedIn(firstSide)).toHaveCount(0);
  await expect(expandedIn(main)).toHaveCount(mainOpenBefore);
  await openPalette();
  await expectEnabled(false, true);
  await search.fill("すべての回答を折りたたむ");
  await search.press("Enter");
  await expect(expandedIn(firstSide)).toHaveCount(0);
  await expect(expandedIn(main)).toHaveCount(mainOpenBefore);

  // キーボードフォーカスでメインに移ると、メインが対象になる。サイドチャットは変わらない
  await main.getByRole("button", { name: "回答を閉じる" }).first().focus();
  await openPalette();
  await expectEnabled(true, true);
  await collapseAll.click();
  await expect(expandedIn(main)).toHaveCount(0);
  await expect(collapsedIn(firstSide)).toHaveCount(2);

  // サイドチャットの入力欄にフォーカスすると、サイドチャットが対象になる
  await firstInput.focus();
  await openPalette();
  await expectEnabled(true, false);
  await expandAll.click();
  await expect(collapsedIn(firstSide)).toHaveCount(0);
  await expect(expandedIn(main)).toHaveCount(0);

  // サイドチャットを閉じると、メインに戻る
  await firstSide
    .getByRole("button", { name: "サイドチャットを閉じる" })
    .click();
  await openPalette();
  await expectEnabled(true, false);
  await search.press("Escape");
});

test("引き継いだ履歴の区切りに、分岐点のメッセージが最初に作られた会話を出す（#292）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const branches = branchMenu(page);
  const divider = main.getByText(/から引き継いだ履歴/);
  const answers = main.locator("[data-assistant-message]");
  const branchAt = (answer: Locator) =>
    answer.getByRole("button", { name: "ここから分岐", exact: true });

  await newChat(page);
  await send(page, "回答Aの質問");
  await idle(page);
  await send(page, "元の続き");
  await idle(page);

  // 元の会話の回答 A から分岐して、会話 B を作る
  await main.getByRole("button", { name: "回答を開く" }).click();
  await startBranch(page, branchAt(answers.first()));
  await send(page, "会話Bの質問");
  await idle(page);
  await expect(branches.trigger).toContainText("会話Bの質問");
  await expect(divider).toHaveText("ここまで「元の会話」から引き継いだ履歴");

  // 会話 B に引き継いだ回答 A から分岐した会話 C は、回答 A を作った元の会話を出す
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await startBranch(page, branchAt(answers.first()));
  await send(page, "会話Cの質問");
  await idle(page);
  await expect(branches.trigger).toContainText("会話Cの質問");
  await expect(divider).toHaveText("ここまで「元の会話」から引き継いだ履歴");
  // 開き直しても同じ
  await page.reload();
  await expect(divider).toHaveText("ここまで「元の会話」から引き継いだ履歴");
  // 会話名を押すと、その会話を開く
  await divider.getByRole("button", { name: "元の会話" }).click();
  await expect(branches.trigger).toContainText("元の会話");
  await expect(main.getByText("了解: 元の続き")).toBeVisible();

  // 会話 B で新しく作られた回答から分岐すると、会話 B を出す
  await branches.select("会話Bの質問（元の会話 から分岐）");
  await expect(main.getByText("了解: 会話Bの質問")).toBeVisible();
  await startBranch(page, branchAt(answers.last()));
  await send(page, "会話Dの質問");
  await idle(page);
  await expect(branches.trigger).toContainText("会話Dの質問");
  await expect(divider).toHaveText("ここまで「会話Bの質問」から引き継いだ履歴");

  // 複数段: 会話 D に引き継いだ回答 A から分岐しても、元の会話を出す
  await main.getByRole("button", { name: "回答を開く" }).first().click();
  await startBranch(page, branchAt(answers.first()));
  await send(page, "会話Eの質問");
  await idle(page);
  await expect(branches.trigger).toContainText("会話Eの質問");
  await expect(divider).toHaveText("ここまで「元の会話」から引き継いだ履歴");
});

test("閉じた回答は要約を幅いっぱいに出し、分岐のアイコンはその下に出す", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await newChat(page);
  await send(page, "一つ目の質問");
  await idle(page);
  await send(page, "二つ目の質問");
  await idle(page);
  const toggle = main.locator(
    'button[aria-controls^="answer-"][aria-expanded="false"]',
  );
  const question = main.getByText("一つ目の質問", { exact: true });
  const branch = main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first();
  await expect(toggle).toHaveCount(1);
  await expect(branch).toBeVisible();
  const [toggleBox, branchBox, answerBox] = await Promise.all([
    toggle.boundingBox(),
    branch.boundingBox(),
    main.locator("[data-assistant-message]").last().boundingBox(),
  ]);
  if (toggleBox === null || branchBox === null || answerBox === null) {
    throw new Error("要素の位置を取れませんでした");
  }
  // 分岐のアイコンは要約の下（左ではない）
  expect(branchBox.y).toBeGreaterThanOrEqual(
    toggleBox.y + toggleBox.height - 1,
  );
  expect(branchBox.x).toBeGreaterThanOrEqual(toggleBox.x - 1);
  // 要約は回答と同じ幅いっぱい
  expect(Math.round(toggleBox.x)).toBe(Math.round(answerBox.x));
  expect(Math.round(toggleBox.width)).toBe(Math.round(answerBox.width));
  await expect(question).toBeVisible();
});

test("タスク名の先頭に優先度アイコンを表示し、変更・解除に追従する（#406）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");

  const cases = [
    { name: "優先度アイコン高", value: "high", label: "優先度 高" },
    { name: "優先度アイコン中", value: "medium", label: "優先度 中" },
    { name: "優先度アイコン低", value: "low", label: "優先度 低" },
  ] as const;

  for (const item of cases) {
    await createTask(page, item.name);
    await page
      .getByRole("combobox", { name: "優先度" })
      .selectOption(item.value);
    await expectProgressSaved(page);

    // タスク概要の見出しと左ペインのタスク行に優先度アイコンが出る
    const headingIcon = main
      .getByRole("heading", { level: 1 })
      .getByRole("img", { name: item.label });
    await expect(headingIcon).toBeVisible();
    await expect(headingIcon).toHaveAttribute("title", item.label);
    await expect(headingIcon).toHaveAttribute("data-task-priority", item.value);

    const sidebarIcon = taskItem(page, item.name).getByRole("img", {
      name: item.label,
    });
    await expect(sidebarIcon).toBeVisible();
    await expect(sidebarIcon).toHaveAttribute("title", item.label);
    await expect(sidebarIcon.locator("svg")).toHaveClass(
      /lucide-layout-dashboard/,
    );
    await expect(
      taskRow(page, item.name).locator("[data-task-priority]"),
    ).toHaveCount(1);
  }

  await openTaskMenu(page, "優先度アイコン高", "ピン留め");
  await expect(
    taskRow(page, "優先度アイコン高")
      .getByRole("img", { name: "ピン留め中・優先度 高" })
      .locator("svg"),
  ).toHaveClass(/lucide-pin/);
  await openTaskMenu(page, "優先度アイコン高", "ピン留めを解除");
  // 未設定のタスクには優先度アイコンを出さない
  await createTask(page, "優先度アイコンなし");
  await expect(
    main.getByRole("heading", { level: 1 }).locator("[data-task-priority]"),
  ).toHaveCount(0);
  await expect(
    taskItem(page, "優先度アイコンなし").locator("[data-task-priority]"),
  ).toHaveCount(0);

  // カンバンのカードでも各優先度のアイコンを見分けられる
  await openTaskList(page);
  for (const item of cases) {
    const cardIcon = card(page, item.name).getByRole("img", {
      name: item.label,
    });
    await expect(cardIcon).toBeVisible();
    await expect(cardIcon).toHaveAttribute("title", item.label);
    await expect(cardIcon).toHaveAttribute("data-task-priority", item.value);
  }
  await expect(
    card(page, "優先度アイコンなし").locator("[data-task-priority]"),
  ).toHaveCount(0);

  // 優先度を変更・解除すると、概要見出し・左ペイン・カンバンすべてに反映される
  await card(page, "優先度アイコン高")
    .getByRole("button", { name: "優先度アイコン高", exact: true })
    .click();
  await editTask(page);
  await page.getByRole("combobox", { name: "優先度" }).selectOption("low");
  await expectProgressSaved(page);

  await expect(
    main
      .getByRole("heading", { level: 1 })
      .getByRole("img", { name: "優先度 低" }),
  ).toBeVisible();
  await expect(
    taskItem(page, "優先度アイコン高").getByRole("img", { name: "優先度 低" }),
  ).toBeVisible();

  await page.getByRole("combobox", { name: "優先度" }).selectOption("");
  await expectProgressSaved(page);

  await expect(
    main.getByRole("heading", { level: 1 }).locator("[data-task-priority]"),
  ).toHaveCount(0);
  await expect(
    taskItem(page, "優先度アイコン高").locator("[data-task-priority]"),
  ).toHaveCount(0);

  await openTaskList(page);
  await expect(
    card(page, "優先度アイコン高").locator("[data-task-priority]"),
  ).toHaveCount(0);
});

test("左ペインのタスク・スレッド行はハイライト範囲全体のどこを押しても選択でき、行内のボタンは独立して動く（#412）", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const nav = sidebar.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("main");

  // タグを作って、環境ごと・タグごと・フラット表示のすべてで確かめる
  await sidebar.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "タグ" }).click();
  const tagDialog = page.getByRole("dialog", { name: "タグ" });
  await tagDialog
    .getByRole("textbox", { name: "新しいタグのタイトル" })
    .fill("余白選択タグ");
  await tagDialog.getByRole("button", { name: "追加" }).click();
  await expect(
    tagDialog.getByRole("textbox", { name: "タグ「余白選択タグ」のタイトル" }),
  ).toBeVisible();
  await tagDialog.getByRole("button", { name: "閉じる" }).last().click();

  await createTask(page, "余白選択タグのタスクA");
  const tags = page.getByRole("list", { name: "付いているタグ" });
  await expect(tags).toContainText("余白選択タグ", { timeout: 15_000 });
  // タスク A にスレッドを 2 つ作る（開閉矢印とスレッド行のテストに使う）
  await newChat(page);
  await send(page, "余白スレッド1");
  await idle(page);
  await taskRow(page, "余白選択タグのタスクA").click();
  await expect(
    main.getByRole("heading", { name: "余白選択タグのタスクA" }),
  ).toBeVisible();
  await newChat(page);
  await send(page, "余白スレッド2");
  await idle(page);

  await createTask(page, "余白選択タスクB");
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();

  const rowContainerOfTask = (name: string) =>
    taskItem(page, name).locator(":scope > div.group").first();

  /**
   * 行の point の位置を押し、expected が出るのを確かめる。押した直後に左ペインが並べ替わると
   * （前に開いたタスクの更新など）、測った位置に別の行が来て別の画面が開くことがあるので、
   * 出なければ測り直して押し直す（#693。CI でときどき別のタスクを開いていた）。
   */
  const clickAt = async (
    locator: Locator,
    point: (box: { x: number; y: number; width: number; height: number }) => {
      x: number;
      y: number;
    },
    expected: Locator,
  ) => {
    await expect(async () => {
      await locator.scrollIntoViewIfNeeded();
      // 行の上端・下端の 1px を押すので、左ペインの更新（タイトルの付与など）で位置が動いている間は待つ
      let box = await locator.boundingBox();
      await expect(async () => {
        const next = await locator.boundingBox();
        const stable =
          box !== null &&
          next !== null &&
          box.x === next.x &&
          box.y === next.y &&
          box.width === next.width &&
          box.height === next.height;
        box = next;
        expect(stable).toBe(true);
      }).toPass({ timeout: 5_000 });
      if (box === null) throw new Error("行の位置を取れませんでした");
      const { x, y } = point(box);
      await page.mouse.click(x, y);
      await expect(expected).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
  };

  // 環境別・タグ別・フラット表示のすべてで、タスク行のハイライト余白（上端・下端・左端）からタスク概要を開ける
  const setGrouping = async (label: string) => {
    const filter = page.getByRole("dialog", { name: "絞り込み" });
    await openFilterForm(page);
    await filter.getByRole("combobox", { name: "まとめ方" }).selectOption({
      label,
    });
    await page.keyboard.press("Escape");
  };

  for (const groupingLabel of ["環境ごと", "タグごと", "まとめない"]) {
    await setGrouping(groupingLabel);

    // タスク B を開いた状態から、タスク A の余白をクリックしてタスク A を開く
    await taskRow(page, "余白選択タスクB").click();
    await expect(
      main.getByRole("heading", { name: "余白選択タスクB" }),
    ).toBeVisible();
    // 環境ごと・タグごと（level=1）では左の字下げ余白、まとめない（level=0）では右端の余白（pr-1）
    await clickAt(
      rowContainerOfTask("余白選択タグのタスクA"),
      (box) =>
        groupingLabel === "まとめない"
          ? { x: box.x + box.width - 2, y: box.y + box.height / 2 }
          : { x: box.x + 2, y: box.y + box.height / 2 },
      main.getByRole("heading", { name: "余白選択タグのタスクA" }),
    );

    // タスク B（矢印なし）の左余白（矢印スペーサー部分）をクリックしてタスク B を開く
    await clickAt(
      rowContainerOfTask("余白選択タスクB"),
      (box) => ({
        x: box.x + 6,
        y: box.y + box.height / 2,
      }),
      main.getByRole("heading", { name: "余白選択タスクB" }),
    );

    // タスク A の下余白をクリックしてタスク A を開く
    await clickAt(
      rowContainerOfTask("余白選択タグのタスクA"),
      (box) => ({
        x: box.x + box.width / 2,
        y: box.y + box.height - 1,
      }),
      main.getByRole("heading", { name: "余白選択タグのタスクA" }),
    );

    // タスク B の上余白をクリックしてタスク B を開く
    await clickAt(
      rowContainerOfTask("余白選択タスクB"),
      (box) => ({
        x: box.x + box.width / 2,
        y: box.y + 1,
      }),
      main.getByRole("heading", { name: "余白選択タスクB" }),
    );
  }

  // スレッド行の余白（左端・上端・下端）をクリックして該当スレッドを開ける
  await setGrouping("環境ごと");
  const taskAChevron = nav.getByRole("button", {
    name: "「余白選択タグのタスクA」のスレッド一覧",
    exact: true,
  });
  if ((await taskAChevron.getAttribute("aria-expanded")) !== "true") {
    await taskAChevron.click();
  }
  const threadRowOf = (title: string) =>
    nav
      .locator("li > div")
      .filter({ has: page.getByRole("button", { name: title }) })
      .first();

  await clickAt(
    threadRowOf("余白スレッド1"),
    (box) => ({
      x: box.x + 2,
      y: box.y + box.height / 2,
    }),
    main.getByText("了解: 余白スレッド1"),
  );

  await clickAt(
    threadRowOf("余白スレッド2"),
    (box) => ({
      x: box.x + box.width / 2,
      y: box.y + 1,
    }),
    main.getByText("了解: 余白スレッド2"),
  );

  await clickAt(
    threadRowOf("余白スレッド1"),
    (box) => ({
      x: box.x + box.width / 2,
      y: box.y + box.height - 1,
    }),
    main.getByText("了解: 余白スレッド1"),
  );

  // 行内の独立したボタンは、行の選択を発火せずその操作だけを行う
  await taskRow(page, "余白選択タスクB").click();
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();

  // 1) 開閉矢印: スレッド一覧を閉じてもタスク B の概要のまま
  await taskAChevron.click();
  await expect(taskAChevron).toHaveAttribute("aria-expanded", "false");
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();
  await taskAChevron.click();
  await expect(taskAChevron).toHaveAttribute("aria-expanded", "true");
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();

  // 2) タスクのメニューボタン: メニューが開くだけでタスク B の概要のまま
  const taskARow = rowContainerOfTask("余白選択タグのタスクA");
  await taskARow.hover();
  await taskARow
    .getByRole("button", {
      name: "「余白選択タグのタスクA」のメニュー",
      exact: true,
    })
    .click();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // 3) スレッドのインライン編集ボタン: 編集欄が開くだけでタスク B の概要のまま
  const thread1Row = threadRowOf("余白スレッド1");
  await thread1Row.hover();
  await thread1Row
    .getByRole("button", { name: "「余白スレッド1」の名前を変える" })
    .click();
  await expect(
    nav.getByRole("textbox", { name: "スレッドの名前" }),
  ).toBeVisible();
  await expect(
    main.getByRole("heading", { name: "余白選択タスクB" }),
  ).toBeVisible();
  await nav.getByRole("button", { name: "キャンセル" }).click();
});

test("cosense コードブロックをチャット回答と Wiki ノートの両方で太字と階層付き箇条書きとして表示する（#410）", async ({
  page,
}) => {
  await open(page);
  const cosenseSample = [
    "```cosense",
    "[* リリース準備]",
    " 変更点を確認する",
    "  [[テスト]]を実行する",
    " リリースノートを書く",
    "",
    "[/ 斜体]はそのまま表示する",
    "```",
  ].join("\n");

  const expectCosenseBlock = async (scope: Locator) => {
    const block = scope.locator("[data-cosense-block]");
    await expect(block).toHaveCount(1);
    await expect(block.locator("strong")).toHaveText([
      "リリース準備",
      "テスト",
    ]);
    const topItems = block.locator("div > ul > li");
    await expect(topItems).toHaveCount(2);
    await expect(topItems.nth(0).locator("> span")).toHaveText(
      "変更点を確認する",
    );
    await expect(topItems.nth(0).locator("> ul > li > span")).toHaveText(
      "テストを実行する",
    );
    await expect(topItems.nth(1).locator("> span")).toHaveText(
      "リリースノートを書く",
    );
    await expect(block).toContainText("[/ 斜体]はそのまま表示する");
  };

  // 1) チャット回答でレンダリングされる
  await newChat(page);
  await send(page, `出力して\n\n${cosenseSample}`);
  await idle(page);
  const answer = page.getByRole("main").locator("[data-assistant-message]");
  await expectCosenseBlock(answer);

  // 2) Wiki ノートでも同じようにレンダリングされる
  await createTask(page, "Cosense表示の確認");
  await openWiki(page, "Cosense表示の確認");
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page
    .getByRole("textbox", { name: "ノートのタイトル" })
    .fill("Cosenseメモ");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill(`メモの本文:\n\n${cosenseSample}`);
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Cosenseメモ" }),
  ).toBeVisible();
  await expectCosenseBlock(page.getByRole("main"));
});

test("会話のタスクツールで属するタスクを承認のうえでアーカイブ・復元・削除でき、左ペインとカンバンに即反映される（#415）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");

  await createTask(page, "ツール片付けタスク");
  await newChat(page);

  // 1) アーカイブ: 承認カードが出て、許可するとカンバンのアーカイブ済みへ移る（再読み込みなし）。
  // 会話が開いている間は左ペインに残る（#1052）
  await send(page, "ツールでタスクをアーカイブして");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: アーカイブ");
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("タスクをアーカイブしました。");
  await expect(taskRow(page, "ツール片付けタスク")).toBeVisible();

  // カンバン（通常一覧）には出ず、アーカイブ済みにある
  const chatUrl = page.url();
  await openTaskList(page);
  await expect(taskRow(page, "ツール片付けタスク")).toHaveCount(0);
  await expect(card(page, "ツール片付けタスク")).toHaveCount(0);
  await page.getByRole("button", { name: /^アーカイブ済み/ }).click();
  await expect(main).toContainText("ツール片付けタスク");

  // 2) 復元: 同じ会話から復元すると左ペインとカンバンに戻る
  await page.goto(chatUrl);
  await send(page, "ツールでタスクを復元して");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: アーカイブ");
  await expect(approval).toContainText("アーカイブから復元");
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("タスクを復元しました。");
  await expect(taskRow(page, "ツール片付けタスク")).toHaveCount(1);

  // 3) 削除: 取り消せない削除だと分かる承認カードが出て、許可するとタスクが消え、会話は未所属に戻る
  await send(page, "ツールでタスクを削除して（削除後に再確認）");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: 削除");
  await expect(approval).toContainText("この操作は取り消せません");
  await approval
    .getByRole("button", { name: "削除を許可", exact: true })
    .click();
  await idle(page);
  await expect(main).toContainText("タスクを削除しました。");
  await expect(taskRow(page, "ツール片付けタスク")).toHaveCount(0);

  // 所属していた会話は消えず「未所属のスレッド」に移る
  const unassigned = sidebarTree(page).locator("li[data-unassigned]");
  await expect(unassigned).toContainText("ツールでタスクをアーカイブして");

  // 削除後に同じターン内で get_task を呼ぶと、タスクが見つからないエラーが返る
  await main
    .getByRole("button", { name: /タスク: 情報を読む|作業の経過/ })
    .first()
    .click();
  await expect(main).toContainText("タスクが見つかりません");

  // カンバンにもアーカイブ済みにも残っていない
  await openTaskList(page);
  await expect(taskRow(page, "ツール片付けタスク")).toHaveCount(0);
  await expect(card(page, "ツール片付けタスク")).toHaveCount(0);
});

test("会話のタスクツールで、承認のうえでタスクを作成でき、左ペインとカンバンに即反映される（#436）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });

  // 1) タスクに属さないスレッド: 一覧は承認なしで読み、作成は承認を求める。環境はタスクと同じ名前で新しく作る
  await newChat(page);
  await send(page, "ツールで新しいタスクを作成して「面接の日程調整」");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: 作成");
  await expect(approval).toContainText("面接の日程調整");
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("タスク「面接の日程調整」を作成しました。");
  await expect(taskRow(page, "面接の日程調整")).toHaveCount(1);
  await expect(environmentRow(page, "面接の日程調整")).toHaveCount(1);

  // 2) タスクのスレッド: 環境を省くと、そのタスクと同じ環境に作る（新しい環境を作らない）
  await createTask(page, "採用活動");
  await newChat(page);
  await send(
    page,
    "ツールで新しいタスクを作成して「二次面接の準備」\n説明: 候補者と面接の日程を調整する。\n面接官と評価項目を共有する。",
  );
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("タスク「二次面接の準備」を作成しました。");
  await expect(taskRow(page, "二次面接の準備")).toHaveCount(1);
  await expect(environmentRow(page, "二次面接の準備")).toHaveCount(0);
  await expect(environmentItem(page, "採用活動")).toContainText(
    "二次面接の準備",
  );
  await rowAction(
    taskRow(page, "二次面接の準備"),
    "「二次面接の準備」の概要を開く",
  );
  const description = main.locator('[data-task-field="description"]');
  await expect(description).toContainText("候補者と面接の日程を調整する。");
  await expect(description).toContainText("面接官と評価項目を共有する。");

  // カンバンにも出る
  await openTaskList(page);
  await expect(card(page, "面接の日程調整")).toHaveCount(1);
  await expect(card(page, "二次面接の準備")).toHaveCount(1);
});

test("「タスク作成時に作業を開始」がオンなら、会話のツールで作ったタスクも、推奨アクションの 1 件目を新しいスレッドで始める。始められなければ理由を概要に出す（#503）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await open(page);
  const main = page.getByRole("main");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });
  await setStartWorkOnCreate(page, true);

  const createByTool = async (name: string) => {
    await newUnassignedChat(page);
    await send(page, `ツールで新しいタスクを作成して「${name}」`);
    await approval.getByRole("button", { name: "許可", exact: true }).click();
    await idle(page);
    await expect(main).toContainText(`タスク「${name}」を作成しました。`);
    // ツールの結果に、作業の開始を受け付けたことを返す
    await main
      .getByRole("button", { name: /タスク: 作成|作業の経過/ })
      .first()
      .click();
    await expect(main).toContainText("作業の開始を受け付けました");
    await rowAction(taskRow(page, name), `「${name}」の概要を開く`);
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
  };

  // ゴールが空なので、サーバが推奨アクションを作り、1 件目の依頼を送った新しいスレッドを作る
  await createByTool("会話から作って始める");
  const threads = page.getByRole("region", { name: "最近のスレッド" });
  await expect(
    threads.getByText(
      /^推奨アクション: 会話から作って始める の残りの作業を洗い出して/,
    ),
  ).toHaveCount(1, { timeout: 15_000 });
  const notice = main.locator("[data-auto-start-state]");
  await expect(notice).toHaveAttribute("data-auto-start-state", "started");
  await expect(notice).toContainText(
    "作成時に推奨アクション「会話から作って始める の残りの作業を洗い出す」を新しいスレッドで始めました。",
  );
  await notice.getByRole("button", { name: "スレッドを開く" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await rowAction(
    taskRow(page, "会話から作って始める"),
    "「会話から作って始める」の概要を開く",
  );
  // 閉じると消え、スレッドは 1 つのまま
  await notice.getByRole("button", { name: "閉じる" }).click();
  await expect(notice).toHaveCount(0);
  await expect(
    threads.getByText(/^推奨アクション: 会話から作って始める/),
  ).toHaveCount(1);

  // 候補が無ければタスクを残し、理由を出す
  await createByTool("推奨なしで作成（会話）");
  await expect(notice).toHaveAttribute("data-auto-start-state", "failed", {
    timeout: 15_000,
  });
  await expect(notice).toContainText(
    "作成時に作業を始められませんでした: 推奨アクションの候補がありませんでした",
  );
  await expect(threads).toContainText("まだスレッドがありません。");

  // 後のテストに影響しないよう戻す
  await setStartWorkOnCreate(page, false);
});

test("タスクに属さないスレッドで、承認のうえで Claude がスレッドを既存のタスクに移し、次の質問から移動先のタスクの情報とツールが渡る（#494）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });

  await createTask(page, "打ち合わせの対応");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("議事録を共有した");
  await finishEditing(page);
  await newUnassignedChat(page);
  const url = page.url();
  await send(page, "これは打ち合わせの話だった");
  await idle(page);
  // 未所属の会話には、所属タスク専用のツール（get_task 等）は渡らず、move_thread_to_task や task_id 指定の update_task が渡る（#494・#614）
  await send(page, "タスクのツールを確かめて");
  await idle(page);
  await expect(main).toContainText("move_thread_to_task");
  await expect(main).toContainText("update_task");
  await expect(main).not.toContainText("get_task");

  // 拒否すると移さない
  await send(page, "ツールでスレッドを移す「打ち合わせの対応」");
  await expect(approval).toBeVisible();
  await approval.getByRole("button", { name: "拒否", exact: true }).click();
  await approval.getByRole("button", { name: "拒否する", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("移動を中止しました。");
  await expect(unassignedItem(page)).toContainText(
    "これは打ち合わせの話だった",
  );

  // 承認のカードに、移動先のタスク名と環境名を出す。許可すると移り、再読み込みなしで左ペインに出る
  await send(page, "ツールでスレッドを移す「打ち合わせの対応」");
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: スレッドを移す");
  await expect(approval).toContainText(
    "移動先: タスク「打ち合わせの対応」（環境: 打ち合わせの対応）",
  );
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText(
    "スレッドを「打ち合わせの対応」に移しました。",
  );
  await expect(taskItem(page, "打ち合わせの対応")).toContainText(
    "これは打ち合わせの話だった",
  );
  await expect(unassignedItem(page)).not.toContainText(
    "これは打ち合わせの話だった",
  );
  expect(page.url()).toBe(url);
  // 入力欄の下の環境名も、読み直さずに移動先の環境に変わる
  await expect(
    page.getByRole("button", {
      name: "環境: 打ち合わせの対応（詳細を開く）",
    }),
  ).toBeVisible();
  // ツールの結果で、次の質問から所属タスクのツールを使えることを Claude に伝える
  await main
    .getByRole("button", { name: /作業の経過/ })
    .last()
    .click();
  await main
    .getByRole("button", { name: /件の手順/ })
    .last()
    .click();
  await main
    .getByText("タスク: スレッドを移す", { exact: true })
    .last()
    .click();
  await expect(main).toContainText("次の質問から");

  // 次の質問から、移動先のタスクの情報と、所属タスクのツールが渡る
  await send(page, "タスクの情報を教えて");
  await idle(page);
  await expect(main).toContainText("タスク名: 打ち合わせの対応");
  await expect(main).toContainText("議事録を共有した");
  await send(page, "タスクのツールを確かめて");
  await idle(page);
  await expect(
    main.getByText(/^タスクのツール: get_task, search_links, update_task/),
  ).toBeVisible();
});

test("タスク概要に推奨アクションを出し、「実行」でその依頼を送った新しいスレッドを開く。候補が無ければ欄ごと出さない（#437）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const section = main.getByRole("region", { name: "推奨アクション" });

  // 進捗メモもやりとりも無いタスクには出さない
  await createTask(page, "推奨の確認");
  await finishEditing(page);
  await expect(main.getByRole("heading", { name: "推奨の確認" })).toBeVisible();
  await page.waitForTimeout(1500);
  await expect(section).toHaveCount(0);

  // 進捗メモを書くと、閲覧モードで候補が並び、それぞれに「実行」がある
  await editTask(page);
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("一次面接が終わった");
  await finishEditing(page);
  await expect(section).toBeVisible({ timeout: 10_000 });
  await expect(section.getByRole("listitem")).toHaveCount(2);
  await expect(section).toContainText("推奨の確認 の残りの作業を洗い出す");
  await expect(section).toContainText("推奨の確認 の進捗を報告用にまとめる");
  const action = section.getByRole("button", {
    name: "推奨の確認 の残りの作業を洗い出す",
    exact: true,
  });
  await action.hover();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText(
    "完了までに必要な作業がまだ整理されていないため。",
  );
  await expect(tooltip).toContainText(
    "推奨アクション: 推奨の確認 の残りの作業を洗い出して",
  );
  await expect(
    section.getByText("推奨の確認 の進捗を報告用にまとめる", { exact: true }),
  ).toHaveAttribute(
    "title",
    "推奨アクション: 推奨の確認 の進捗を報告用にまとめて",
  );
  // 編集モードでは出さない
  await editTask(page);
  await expect(section).toHaveCount(0);
  await finishEditing(page);
  await expect(section).toBeVisible();

  // 2 つ目の「実行」で、その依頼を最初のメッセージにした新しいスレッドが開き、回答が始まる
  await section
    .getByRole("button", {
      name: "「推奨の確認 の進捗を報告用にまとめる」を実行",
    })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(main).toContainText(
    "了解: 推奨アクション: 推奨の確認 の進捗を報告用にまとめて",
  );
  await idle(page);
  await expect(taskItem(page, "推奨の確認")).toContainText(
    "推奨アクション: 推奨の確認 の進捗を報告用にまとめて",
  );

  // 候補が 0 件になったら、見出しを含めて欄を出さない
  await openTask(page, "推奨の確認");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("推奨なし: 今は待つだけ");
  await finishEditing(page);
  await expect(section).toHaveCount(0, { timeout: 10_000 });
  await page.waitForTimeout(2500);
  await expect(section).toHaveCount(0);
  await expect(main.getByText("推奨アクション", { exact: true })).toHaveCount(
    0,
  );
});

test("推奨アクションの候補がまだ無くても、生成中は見出しと「生成中…」を出す（#496）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const section = main.getByRole("region", { name: "推奨アクション" });

  // タスク概要: 初めての生成の間は、見出しと「生成中…」を出し、終わると候補に置き換える
  await createTask(page, "初回生成の表示");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("一次面接が終わった");
  await finishEditing(page);
  await expect(section).toBeVisible({ timeout: 10_000 });
  await expect(section.getByRole("status")).toHaveText("生成中…");
  await expect(section.getByRole("listitem")).toHaveCount(0);
  await expect(section.getByRole("listitem")).toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(section.getByText("生成中…")).toHaveCount(0);
  await expect(section.getByText("更新中…")).toHaveCount(0);

  // 生成した結果が 0 件なら、生成が終わると欄ごと消える
  await createTask(page, "推奨なしの初回生成");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("推奨なし: 今は待つだけ");
  await finishEditing(page);
  await expect(section.getByRole("status")).toHaveText("生成中…", {
    timeout: 10_000,
  });
  await expect(section).toHaveCount(0, { timeout: 10_000 });

  // スレッド: 回答が終わったあとの初めての生成の間も、見出しと「生成中…」を出す
  const chat = page.getByRole("region", { name: "メインのチャット" });
  const threadSection = chat.getByRole("region", { name: "推奨アクション" });
  await openTask(page, "初回生成の表示");
  await newChat(page);
  await send(page, "設計案を整理して");
  await expect(chat).toContainText("了解: 設計案を整理して");
  await idle(page);
  await expect(threadSection.getByRole("status")).toHaveText("生成中…", {
    timeout: 10_000,
  });
  await expect(threadSection.getByRole("listitem")).toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(threadSection.getByText("生成中…")).toHaveCount(0);
});

test("推奨アクションを既存のスレッドで実行すると、選んだスレッドの続きとして送り、生成中なら予約にする（#446）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const section = main.getByRole("region", { name: "推奨アクション" });
  const dialog = page.getByRole("dialog", { name: "既存のスレッドで実行" });
  const chooseExisting = async () => {
    await section
      .getByRole("button", {
        name: "「送り先の確認 の進捗を報告用にまとめる」の実行先",
      })
      .click();
    await page.getByRole("menuitem", { name: "既存のスレッドで実行…" }).click();
    await expect(dialog).toBeVisible();
  };

  await createTask(page, "送り先の確認");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("一次面接が終わった");
  await finishEditing(page);
  await expect(section).toBeVisible({ timeout: 10_000 });

  // スレッドがまだ無いうちは、既存のスレッドを選べない
  await section
    .getByRole("button", {
      name: "「送り先の確認 の進捗を報告用にまとめる」の実行先",
    })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "既存のスレッドで実行…" }),
  ).toHaveAttribute("aria-disabled", "true");
  // メニューの「新しいスレッドで実行」は、これまでの「実行」と同じく新しいスレッドを作る
  await page.getByRole("menuitem", { name: "新しいスレッドで実行" }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const threadUrl = page.url();
  await expect(main).toContainText(
    "了解: 推奨アクション: 送り先の確認 の進捗を報告用にまとめて",
  );
  await idle(page);

  // 既存のスレッドを選ぶと、そのスレッドの続きとして送り、そのスレッドを開く
  await openTask(page, "送り先の確認");
  await finishEditing(page);
  await expect(section).toBeVisible({ timeout: 10_000 });
  await chooseExisting();
  const targets = dialog.getByRole("list", { name: "送り先のスレッド" });
  await expect(targets.getByRole("listitem")).toHaveCount(1);
  await dialog
    .getByRole("button", { name: /^「推奨アクション: 送り先の確認.*」に送る$/ })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(threadUrl);
  await expect(
    main.getByText(
      "了解: 推奨アクション: 送り先の確認 の進捗を報告用にまとめて",
    ),
  ).toHaveCount(2, { timeout: 10_000 });
  await idle(page);
  // 生成中のスレッドを選ぶと予約に入り、今の回答が終わってから送られる
  await send(page, "ゆっくり数えて");
  await expect(main).toContainText("1");
  await openTask(page, "送り先の確認");
  await finishEditing(page);
  await chooseExisting();
  // スレッドは増えていない（送り先は同じスレッド 1 つ）。生成中なので「予約」で送る
  await expect(targets.getByRole("listitem")).toHaveCount(1);
  await expect(targets).toContainText("予約に入ります");
  await dialog.getByRole("button", { name: /」に送る$/ }).click();
  await expect(page).toHaveURL(threadUrl);
  const queued = page.getByRole("region", { name: "予約したメッセージ" });
  await expect(queued).toContainText("予約 1 件");
  await expect(
    main.getByText(
      "了解: 推奨アクション: 送り先の確認 の進捗を報告用にまとめて",
    ),
  ).toHaveCount(3, { timeout: 20_000 });
  const text = (await main.textContent()) ?? "";
  expect(text.indexOf("40")).toBeLessThan(
    text.lastIndexOf("了解: 推奨アクション: 送り先の確認"),
  );
  await idle(page);
});

test("未所属のスレッドから関連する既存タスクへ推奨アクションで移動できる", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const name = "面接官の割り当て";
  await createTask(page, name);
  await finishEditing(page);
  await newUnassignedChat(page);
  const url = page.url();
  const question = `${name}の進め方を整理して`;
  await send(page, question);
  await expect(main).toContainText(`了解: ${question}`);
  await idle(page);

  const move = main.getByRole("button", {
    name: `「${name}」に移動（スレッド全体）`,
  });
  await expect(move).toBeVisible();
  await expect(unassignedItem(page)).toContainText(question);
  await expect(main.getByRole("button", { name: "移動先を選ぶ" })).toHaveCount(
    0,
  );
  await move.click();

  await expect(page).toHaveURL(url);
  await expect(taskItem(page, name)).toContainText(question);
  await expect(unassignedItem(page)).not.toContainText(question);
  await expect(move).toHaveCount(0);
  await expect(main).toContainText(`了解: ${question}`);
});

test("未所属のスレッドから移動先をメニューで選べる", async ({ page }) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const name = "面接資料の準備";
  await createTask(page, name);
  await finishEditing(page);
  const other = "面接日程の確認";
  await createTask(page, other);
  await finishEditing(page);
  await newUnassignedChat(page);
  const url = page.url();
  const question = `${name}と${other}の進め方を整理して`;
  await send(page, question);
  await expect(main).toContainText(`了解: ${question}`);
  await idle(page);

  const move = main.getByRole("button", { name: /に移動（スレッド全体）/ });
  await expect(move).toHaveCount(1);
  await main.getByRole("button", { name: "移動先を選ぶ" }).click();
  const items = page.getByRole("menuitem");
  await expect(items).toHaveCount(2);
  const first = await items.first().innerText();
  await expect(move).toHaveAccessibleName(first + "（スレッド全体）");
  const target = first.includes(name) ? other : name;
  await items.filter({ hasText: target }).click();

  await expect(page).toHaveURL(url);
  await expect(taskItem(page, target)).toContainText(question);
  await expect(unassignedItem(page)).not.toContainText(question);
  await expect(move).toHaveCount(0);
  await expect(main).toContainText(`了解: ${question}`);
});

test("未所属のスレッドで作成したタスクへ推奨アクションで移動できる", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const name = "会話から作る移動先";
  await newUnassignedChat(page);
  const url = page.url();
  await send(
    page,
    `ツールで新しいタスクを作成して「${name}」（作業は始めない）`,
  );
  await main.getByRole("button", { name: "許可", exact: true }).click();
  await expect(main).toContainText(`タスク「${name}」を作成しました。`);
  await idle(page);

  const section = main.getByRole("region", { name: "推奨アクション" });
  await section
    .getByRole("button", { name: `「${name}」に移動`, exact: true })
    .focus();
  await expect(page.getByRole("tooltip")).toContainText(
    "このスレッドのやりとりから作成したタスクです。",
  );
  await page.keyboard.press("Escape");
  await section
    .getByRole("button", { name: `「${name}」に移動（スレッド全体）` })
    .click();

  await expect(page).toHaveURL(url);
  await expect(
    page.getByRole("button", { name: `環境: ${name}（詳細を開く）` }),
  ).toBeVisible();
  await expect(main).toContainText(`タスク「${name}」を作成しました。`);
});

test("スレッドで回答が終わるとそのスレッドの推奨アクションが出て、「実行」で同じ会話の続きとして送れる（#457）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });

  await createTask(page, "スレッド推奨の確認");
  await finishEditing(page);
  await newChat(page);
  const threadUrl = page.url();

  // 回答が終わるまでは出ない
  await expect(section).toHaveCount(0);

  // 質問を送って回答が終わると、スレッドの推奨アクションが出る
  await send(page, "設計案を整理して");
  await expect(main).toContainText("了解: 設計案を整理して");
  await idle(page);
  await expect(section).toBeVisible({ timeout: 10_000 });
  await expect(section).toContainText("スレッド推奨の確認 の続きを進める");
  await expect(section).toContainText("スレッド推奨の確認 の結果を検証する");

  await section
    .getByRole("button", {
      name: "スレッド推奨の確認 の続きを進める",
      exact: true,
    })
    .focus();
  const tooltip = page.getByRole("tooltip");
  await expect(tooltip).toContainText(
    "直前の回答で確認した内容をもとに、次の作業に進めるため。",
  );
  await expect(tooltip).toContainText(
    "続きの依頼: 設計案を整理して の次を進めて",
  );
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  // 実行を押すと、新しいスレッドを作らず同じ会話の続きとして送られる
  await section
    .getByRole("button", {
      name: "「スレッド推奨の確認 の続きを進める」を実行",
    })
    .click();
  await expect(page).toHaveURL(threadUrl);
  await expect(main).toContainText(
    "了解: 続きの依頼: 設計案を整理して の次を進めて",
    { timeout: 10_000 },
  );
  await idle(page);
  await expect(section).toBeVisible({ timeout: 10_000 });

  // タスクの進捗メモが変わると、タスク情報を踏まえて候補を作り直す
  await openTask(page, "スレッド推奨の確認");
  await page
    .getByRole("textbox", { name: "進捗メモ" })
    .fill("検証メモを更新した");
  await finishEditing(page);
  await page.goto(threadUrl);
  await expect(section).toContainText("検証メモを更新した を確認する", {
    timeout: 10_000,
  });

  // 候補の生成が失敗しても、会話の送信はふだんどおり使える
  await send(page, "スレッド推奨失敗");
  await expect(main).toContainText("了解: スレッド推奨失敗");
  await idle(page);
  await send(page, "失敗したあとの質問");
  await expect(main).toContainText("了解: 失敗したあとの質問");
  await idle(page);
});

test("スレッドの推奨アクションは生成中には出さず、生成中に実行すると予約に入って今の回答のあとに送られる（#457）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const section = main.getByRole("region", { name: "推奨アクション" });

  await createTask(page, "スレッド推奨と予約");
  await finishEditing(page);
  await newChat(page);
  const threadUrl = page.url();
  const chatId = /\/c\/([^/?#]+)/.exec(threadUrl)?.[1] ?? "";
  expect(chatId).not.toBe("");

  await send(page, "最初の確認");
  await expect(main).toContainText("了解: 最初の確認");
  await idle(page);
  // 候補が出るまで待つ（生成中は候補が無くても欄と「生成中…」を出す。#496）
  await expect(section.getByRole("listitem")).toHaveCount(2, {
    timeout: 10_000,
  });
  await expect(section.getByText("更新中…")).toHaveCount(0, {
    timeout: 10_000,
  });

  // サーバ側で生成中になっているときに実行を押すと、予約に入り今の回答のあとに送られる
  // （ポーリングでボタンが消える前に押すため、押してリクエストが届くまでポーリングだけ保留する）
  let releasePolling: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    releasePolling = resolve;
  });
  const holdPolling = async (route: { continue: () => Promise<void> }) => {
    await held;
    await route.continue();
  };
  await page.route("**/orpc/queue/list", holdPolling);
  await page.route("**/orpc/chats/list", holdPolling);
  await page.route("**/orpc/chats/recommendations", holdPolling);
  try {
    const started = await page.request.post("/orpc/queue/add", {
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "Content-Type": "application/json",
      },
      data: {
        json: {
          chatId,
          message: {
            id: crypto.randomUUID(),
            role: "user",
            parts: [{ type: "text", text: "ゆっくり数えて" }],
          },
        },
      },
    });
    expect(started.ok()).toBe(true);
    const queuedResponse = page.waitForResponse("**/orpc/queue/add");
    await section
      .getByRole("button", {
        name: "「スレッド推奨と予約 の結果を検証する」を実行",
      })
      .click();
    await queuedResponse;
  } finally {
    releasePolling?.();
    await page.unroute("**/orpc/queue/list", holdPolling);
    await page.unroute("**/orpc/chats/list", holdPolling);
    await page.unroute("**/orpc/chats/recommendations", holdPolling);
  }
  // 生成中は候補を出さず、予約パネルに 1 件入る
  const queued = page.getByRole("region", { name: "予約したメッセージ" });
  await expect(queued).toContainText("予約 1 件", { timeout: 10_000 });
  await expect(section).toHaveCount(0);
  // 今の回答が終わったあとに、予約した推奨アクションが送られて回答が届く
  await expect(main).toContainText(
    "了解: 続きの検証: スレッド推奨と予約 の結果を確かめて",
    { timeout: 20_000 },
  );
  await idle(page);
  await expect(section).toBeVisible({ timeout: 10_000 });
});

test("会話のタスクのツールで、承認してから所属タスクをスヌーズ・解除でき、再読み込みなしで概要・カンバンに出る（#458）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  await createTask(page, "ツールでスヌーズするタスク");
  await newChat(page);
  const chatUrl = page.url();

  // 承認カードに、終了日時と終了後の状態を出す
  await send(page, "ツールでスヌーズ: 2099-01-02T09:30:00+09:00|needs_review");
  const approval = main.getByRole("region", { name: "ツール実行の承認" });
  await expect(approval).toBeVisible();
  await expect(approval).toContainText("タスク: スヌーズ");
  const until = new Date("2099-01-02T09:30:00+09:00");
  const pad = (value: number) => String(value).padStart(2, "0");
  const weekday = ["日", "月", "火", "水", "木", "金", "土"][until.getDay()];
  await expect(approval).toContainText(
    `${until.getFullYear()}/${until.getMonth() + 1}/${until.getDate()}（${weekday}）${pad(until.getHours())}:${pad(until.getMinutes())} までスヌーズ（終了後: 要確認）`,
  );
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(main).toContainText("スヌーズを反映しました。");

  // 再読み込みなしで、カンバンの列が保留になる
  await openTaskList(page);
  await expect(column(page, "保留")).toContainText(
    "ツールでスヌーズするタスク",
  );

  // タスク概要のスヌーズに、終了日時と終了後の状態が出る
  await openTask(page, "ツールでスヌーズするタスク");
  const snooze = main.getByRole("region", { name: "スヌーズ" });
  await expect(snooze).toContainText(
    `${until.toLocaleString("ja-JP")} に「要確認」へ変更`,
  );

  // 解除すると予約だけを取り消し、保留のまま
  await page.goto(chatUrl);
  await send(page, "ツールでスヌーズを解除");
  await expect(approval).toContainText("スヌーズを解除");
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await openTask(page, "ツールでスヌーズするタスク");
  await expect(snooze).not.toContainText("へ変更");
  await expect(snooze.getByRole("button", { name: "スヌーズ" })).toBeVisible();
});

test("左ペインの絞り込みで、開いているスレッドは既読や生成中になっても離れるまで一覧に残る（#466）", async ({
  page,
}) => {
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const thread = (title: string) =>
    tree.getByRole("button", { name: title }).first();

  // タスク A・B に未読のスレッドを 1 つずつ作る
  await createTask(page, "未読残しA");
  await finishEditing(page);
  await newChat(page);
  await send(page, "ゆっくり未読A");

  await createTask(page, "未読残しB");
  await finishEditing(page);
  await newChat(page);
  await send(page, "ゆっくり未読B");
  // 両方から離れて、回答が終わるのを待つ（両方とも未読になる）
  await openTask(page, "未読残しA");
  await finishEditing(page);
  await expect
    .poll(() => unreadCount(page, ["ゆっくり未読A", "ゆっくり未読B"]), {
      timeout: 15_000,
    })
    .toBeGreaterThanOrEqual(2);

  // 「スレッドの状態 = 回答完了・未読」で絞り込む
  await openFilterForm(page);
  await addFilterRule(filter, "スレッドの状態", "回答完了・未読");
  await page.keyboard.press("Escape");
  await expect(taskRow(page, "未読残しA")).toBeVisible();
  await expect(thread("ゆっくり未読A")).toBeVisible();
  await expect(taskRow(page, "未読残しB")).toBeVisible();
  await expect(thread("ゆっくり未読B")).toBeVisible();

  // 未読スレッド A を開くと既読になるが、スレッド A とタスク A の行は一覧に残る
  await thread("ゆっくり未読A").click();
  await expect(main).toContainText("1");
  await expect(
    taskItem(page, "未読残しA").getByRole("status", { name: "未読" }),
  ).toHaveCount(0);
  await expect(taskRow(page, "未読残しA")).toBeVisible();
  await expect(thread("ゆっくり未読A")).toBeVisible();

  // 開いているスレッド A で質問を送って回答生成中になっても、一覧から消えない
  await send(page, "ゆっくり生成中にする");
  await expect(taskRow(page, "未読残しA")).toBeVisible();
  await expect(thread("ゆっくり未読A")).toBeVisible();

  // 別のスレッド B を開くと、スレッド A（とタスク A）は一覧から消え、スレッド B が残る
  await thread("ゆっくり未読B").click();
  await expect(thread("ゆっくり未読A")).toHaveCount(0);
  await expect(taskRow(page, "未読残しA")).toHaveCount(0);
  await expect(taskRow(page, "未読残しB")).toBeVisible();
  await expect(thread("ゆっくり未読B")).toBeVisible();
});

test("URL でタスクを作ると完了前にダイアログが閉じて作業を続けられ、移動や再読み込み後も画面を切り替えずに反映される（#465）", async ({
  page,
}) => {
  const SLOW = "https://slack.example.com/archives/C1/slow?case=nav&ms=3000";
  await open(page);
  await createTask(page, "作業中のタスク");
  await finishEditing(page);
  const workingTaskUrl = page.url();
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const main = page.getByRole("main");
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const openTaskOverview = async (item: Locator) => {
    const group = item.locator(":scope > div.group");
    await group.hover();
    await group.getByRole("button", { name: /の概要を開く$/ }).click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
  };

  // タスク一覧を開いた状態で URL から作成すると、完了を待たずにダイアログが閉じる
  await openTaskList(page);
  await expect(page).toHaveURL(/\/tasks$/);
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await dialog.getByRole("textbox", { name: "タスクの名前" }).fill(SLOW);
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/tasks$/);

  // タスク一覧で生成中と分かり、完了前に別のタスクへ移動して再読み込みしても処理が続く
  const card = main
    .locator("li[data-task-card]")
    .filter({ hasText: SLOW })
    .first();
  await expect(card.locator('[data-url-draft-status="running"]')).toContainText(
    "自動入力中…",
  );
  const createdId = await card.getAttribute("data-task-card");
  expect(createdId).toBeTruthy();
  const createdItem = tree.locator(`li[data-task-id="${createdId}"]`);
  await openTaskOverview(taskItem(page, "作業中のタスク"));
  await expect(page).toHaveURL(workingTaskUrl);
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect(page).toHaveURL(workingTaskUrl);

  // 自動入力が終わっても閲覧中の画面は切り替わらず、作成済みタスクに反映される
  await expect(createdItem).toContainText("ログイン失敗時の 500 エラーを直す", {
    timeout: 10_000,
  });
  await expect(page).toHaveURL(workingTaskUrl);
  await openTaskOverview(createdItem);
  await expect(main.locator('[data-task-field="description"]')).toHaveText(
    "パスワードを間違えると 500 エラーになると、Slack で依頼があった。パスワードを間違えたとき、500 ではなくエラーメッセージが表示される状態にする。",
  );
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(2);
});

test("URL 自動入力中の手動編集を保持し、失敗後の再試行でも重複せず、自動開始オンなら保存後に推奨アクションを 1 回実行する（#465・#607）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "ログイン基盤の自動開始");
  await finishEditing(page);
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  const main = page.getByRole("main");
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const openTaskOverview = async (item: Locator) => {
    const group = item.locator(":scope > div.group");
    await group.hover();
    await group.getByRole("button", { name: /の概要を開く$/ }).click();
    await expect(page).toHaveURL(/\/t\/[^/]+$/);
  };
  const createFromUrl = async (url: string) => {
    const existingIds = await tree
      .locator("li[data-task-id]")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-task-id")));
    await page
      .getByRole("button", { name: "新しいタスク", exact: true })
      .click();
    await dialog.getByRole("textbox", { name: "タスクの名前" }).fill(url);
    await dialog.getByRole("button", { name: "作成" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(tree.locator("li[data-task-id]")).toHaveCount(
      existingIds.length + 1,
    );
    const createdId = await tree
      .locator("li[data-task-id]")
      .evaluateAll((els, known) => {
        const set = new Set(known);
        return (
          els
            .map((el) => el.getAttribute("data-task-id"))
            .find((id) => id !== null && !set.has(id)) ?? null
        );
      }, existingIds);
    expect(createdId).toBeTruthy();
    return tree.locator(`li[data-task-id="${createdId}"]`);
  };

  // 1. 生成中に手動で編集した説明と手動追加リンクが保持され、候補リンクは反映される
  const SLOW_EDIT =
    "https://slack.example.com/archives/C1/slow?case=edit&ms=4000";
  const editItem = await createFromUrl(SLOW_EDIT);
  await openTaskOverview(editItem);
  await expect(main.locator('[data-url-draft-status="running"]')).toBeVisible();
  await editTask(page);
  await main
    .getByRole("textbox", { name: "説明", exact: true })
    .fill("生成中に手で書いた説明");
  await main
    .getByRole("textbox", { name: "URL" })
    .last()
    .fill("https://example.com/manual");
  await main
    .getByRole("textbox", { name: "表示名（任意）" })
    .last()
    .fill("手動リンク");
  await main.getByRole("button", { name: "追加", exact: true }).click();
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(2);
  await finishEditing(page);
  // 完了を待つと、手動の説明・手動リンク・元の URL は残り、タイトル・候補リンクが反映される
  await expect(main.locator("[data-url-draft-status]")).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(
    main.getByRole("heading", { name: "ログイン失敗時の 500 エラーを直す" }),
  ).toBeVisible();
  await expect(main.locator('[data-task-field="description"]')).toHaveText(
    "生成中に手で書いた説明",
  );
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(3);
  await expect(
    page
      .getByRole("list", { name: "関連リンク" })
      .getByRole("link", { name: /手動リンク/ }),
  ).toHaveAttribute("href", "https://example.com/manual");

  // 2. 失敗しても作成済みタスクと元の URL を残し、同じタスクに対して再試行してもタスクは増えない
  const FLAKY = "https://slack.example.com/archives/C1/flaky?case=retry";
  const flakyItem = await createFromUrl(FLAKY);
  const countBeforeRetry = await tree.locator("li[data-task-id]").count();
  await openTaskOverview(flakyItem);
  const failedUrl = page.url();
  const failedBanner = main.locator('[data-url-draft-status="failed"]');
  await expect(failedBanner).toBeVisible({ timeout: 10_000 });
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveAttribute("href", FLAKY);
  await failedBanner.getByRole("button", { name: "再試行" }).click();
  await expect(main.locator("[data-url-draft-status]")).toHaveCount(0, {
    timeout: 10_000,
  });
  await expect(page).toHaveURL(failedUrl);
  await expect(tree.locator("li[data-task-id]")).toHaveCount(countBeforeRetry);
  await expect(
    main.getByRole("heading", { name: "ログイン失敗時の 500 エラーを直す" }),
  ).toBeVisible();
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(2);

  // 3. 「タスク作成時に作業を開始」がオンなら、保存された環境と説明で推奨アクションを 1 回だけ自動実行する
  await setStartWorkOnCreate(page, true);
  try {
    const AUTO_START =
      "https://slack.example.com/archives/C1/p1?case=auto-start";
    const autoItem = await createFromUrl(AUTO_START);
    await openTaskOverview(autoItem);
    await expect(
      main.getByRole("heading", { name: "ログイン失敗時の 500 エラーを直す" }),
    ).toBeVisible({ timeout: 10_000 });
    await expect(main.locator('[data-auto-start-state="started"]')).toBeVisible(
      { timeout: 15_000 },
    );
    const threads = page.getByRole("region", { name: "最近のスレッド" });
    await expect(
      threads.getByText(
        /^推奨アクション: ログイン失敗時の 500 エラーを直す の残りの作業を洗い出/,
      ),
    ).toHaveCount(1, { timeout: 10_000 });
    // 保存した環境（ログイン基盤）が使われている
    await autoItem.locator(":scope > div.group").hover();
    await autoItem
      .locator(":scope > div.group")
      .getByRole("button", { name: /のメニュー$/ })
      .click();
    await page.getByRole("menuitem", { name: "タスクの設定" }).click();
    const taskSettings = page.getByRole("dialog", { name: "タスクの設定" });
    await expect(
      taskSettings
        .getByRole("combobox", { name: "タスクの環境" })
        .locator("option:checked"),
    ).toHaveText(/ログイン基盤/);
    await taskSettings.getByRole("button", { name: "閉じる" }).click();
  } finally {
    await setStartWorkOnCreate(page, false);
  }
});

test("左ペインの「未所属に新しいスレッド」とタスク行の新しいスレッドで開いたら、入力欄にフォーカスする（#468）", async ({
  page,
}) => {
  await open(page);
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });

  // 1. 「未所属に新しいスレッド」を押すと、開いたスレッドの入力欄にフォーカスがありそのまま入力できる
  const unassignedRow = tree.locator("li[data-unassigned] > div.group");
  await unassignedRow.hover();
  await unassignedRow
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const blankUrl = page.url();
  await expect(box).toBeFocused();
  await page.keyboard.type("そのまま入力できる");
  await expect(box).toHaveValue("そのまま入力できる");

  // 2. まだ何も送っていない未所属のスレッドがあるときに、別画面から再び押しても、同じスレッドが開いて入力欄にフォーカスする
  await createTask(page, "フォーカス確認タスク");
  await finishEditing(page);
  await unassignedRow.hover();
  await unassignedRow
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(blankUrl);
  await expect(box).toBeFocused();

  // 3. タスクの行の新しいスレッドのボタンでも、同じく入力欄にフォーカスする
  const taskRowGroup = tree
    .locator("li[data-task-id]")
    .filter({ hasText: "フォーカス確認タスク" })
    .locator(":scope > div.group");
  await taskRowGroup.hover();
  await taskRowGroup
    .getByRole("button", { name: "「フォーカス確認タスク」に新しいスレッド" })
    .click();
  await expect(page).not.toHaveURL(blankUrl);
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(box).toBeFocused();
  await page.keyboard.type("タスクの新規スレッドでも入力できる");
  await expect(box).toHaveValue("タスクの新規スレッドでも入力できる");
});

test("Slack の下書きツールの結果に、宛先・本文と「Slackで開く」「送る」のカードを出し、「送る」で「送って」を送る（#477）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const card = main.getByRole("region", { name: "Slack の下書き" });

  await newChat(page);
  await send(page, "Slack の下書きを作って");
  await expect(main).toContainText("下書きを作りました。");
  await idle(page);
  // 作業の経過に畳まず、宛先と本文（Markdown）を出す
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("宛先: #dev-team（スレッドへの返信）");
  await expect(
    card.locator('[data-slack-draft-message] [data-streamdown="strong"]'),
  ).toHaveText("了解です");
  await expect(card.locator("[data-slack-draft-message] li")).toHaveText(
    "原因: 設定の漏れ",
  );
  // 「Slackで開く」は、下書きを作ったスレッドの Web リンクを保持する
  const openLink = card.getByRole("link", { name: "Slackで開く" });
  await expect(openLink).toHaveAttribute(
    "href",
    "https://example.slack.com/archives/C0123/p1700000000000200",
  );
  await expect(openLink).toHaveAttribute("target", "_blank");
  // ツールの入力・出力も、今までどおり見られる
  await expect(card.locator("details summary")).toBeVisible();

  // 「送る」で、このスレッドに「送って」を送る
  await card.getByRole("button", { name: "送る" }).click();
  await expect(main).toContainText("Slack に送りました。");
  await expect(
    main.locator("[data-user-message]").filter({ hasText: /^送って$/ }),
  ).toHaveCount(1);
  await idle(page);

  // 生成中に押すと予約になり、回答のあとに送られる
  await newChat(page);
  await send(page, "ゆっくり Slack の下書きを作って");
  await expect(card).toHaveCount(1);
  await card.getByRole("button", { name: "送る" }).click();
  const queued = page.getByRole("region", { name: "予約したメッセージ" });
  await expect(queued).toContainText("予約 1 件");
  await expect(main).toContainText("Slack に送りました。", {
    timeout: 20_000,
  });
  const text = (await main.textContent()) ?? "";
  expect(text.indexOf("確認の 40 行目")).toBeLessThan(
    text.indexOf("Slack に送りました。"),
  );
  await idle(page);

  // 下書きツールがエラーを返したら、今までどおりのツールのカードにする
  await newChat(page);
  await send(page, "Slack の下書きエラーを確かめて");
  await expect(main).toContainText("下書きを作りました。");
  await idle(page);
  await expect(card).toHaveCount(0);
});

test("分岐のやり取りを要約して、分岐元の会話の末尾に取り込み、次の送信で AI に渡す（#481）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const sideIdle = () =>
    expect(side.getByRole("button", { name: "送信", exact: true })).toBeVisible(
      { timeout: 15_000 },
    );
  const dialog = page.getByRole("dialog", { name: "分岐をマージ" });
  const merged = main.getByRole("region", { name: "分岐から取り込んだ要約" });
  const openMerge = async () => {
    await side.getByRole("button", { name: "会話の操作" }).click();
    await side.getByRole("menuitem", { name: "分岐をマージ" }).click();
    await expect(dialog).toBeVisible();
  };

  // 元の会話は A → B、分岐は A → C → D
  await send(page, "A: 設計案は？");
  await expect(main.getByText("了解: A: 設計案は？")).toBeVisible();
  await idle(page);
  const rootUrl = page.url();
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .last()
    .click();
  await mainInput.fill("C: 非同期だと？");
  await mainInput.press("Enter");
  await expect(main.getByText("了解: C: 非同期だと？")).toBeVisible();
  await idle(page);
  await page.goto(rootUrl);
  await branchMenu(page).openSide("C: 非同期だと？");
  await expect(side.getByText("了解: C: 非同期だと？")).toBeVisible();
  await openSideComposer(side);
  await sideIdle();
  await sideInput.fill("D: 決めて");
  await sideInput.press("Enter");
  await expect(side.getByText("了解: D: 決めて")).toBeVisible();
  await sideIdle();
  await send(page, "B: 同期で進めて");
  await expect(main.getByText("了解: B: 同期で進めて")).toBeVisible();
  await idle(page);

  // 元の会話の操作メニューには「分岐をマージ」を出さない（分岐した会話の操作）
  await page
    .locator("main > header")
    .getByRole("button", { name: "会話の操作" })
    .click();
  await expect(
    page.getByRole("menuitem", { name: "所属タスクを変更" }),
  ).toBeVisible();
  await expect(
    page.getByRole("menuitem", { name: "分岐をマージ" }),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 分岐元を取り込み先の初期値にして、共有している A を除いた C・D を要約する
  await openMerge();
  await expect(
    dialog.getByRole("combobox", { name: "取り込み先" }),
  ).toHaveValue(/.+/);
  await expect(
    dialog
      .getByRole("combobox", { name: "取り込み先" })
      .locator("option:checked"),
  ).toHaveText("元の会話（分岐元）");
  await dialog.getByRole("button", { name: "要約を作成" }).click();
  await expect(dialog.getByRole("status")).toContainText("要約しています");
  const summary = dialog.getByRole("textbox", { name: /要約/ });
  await expect(summary).toHaveValue(
    "### 結論\n\n- 「C: 非同期だと？」を話した\n- 「D: 決めて」を話した",
  );
  await expect(dialog.getByText("要約（2 件の質問")).toBeVisible();

  // 取り消すと、取り込み先には何も足さない
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(merged).toHaveCount(0);

  // プレビューで直してからマージする。回答の生成は始めない
  await openMerge();
  await dialog.getByRole("button", { name: "要約を作成" }).click();
  await expect(summary).toHaveValue(/D: 決めて/);
  await summary.fill("### 結論\n\n- 非同期で進めると決めた（直した）");
  await dialog.getByRole("button", { name: "マージ", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(side.getByRole("status")).toContainText(
    "「元の会話」にマージしました。その会話で次に送るときに、要約を AI へ渡します。",
  );
  const receipt = side.getByRole("region", { name: "マージ記録" });
  await expect(receipt).toContainText("「元の会話」にマージしました。");
  await expect(
    receipt.getByRole("button", { name: "取り込み先を開く" }),
  ).toBeVisible();
  const archiveSource = merged.getByRole("button", {
    name: "取り込み元をアーカイブ",
  });
  await expect(archiveSource).toBeVisible();
  await expect(merged).toHaveCount(1);
  await expect(merged).toContainText("非同期で進めると決めた（直した）");
  await expect(merged).toContainText("「C: 非同期だと？」の 2 件の質問");
  await expect(merged).toContainText(
    "次にこの会話で送るときに、AI へ渡します。",
  );
  // B の回答の後ろに足す
  await expect(main.locator("[data-message-id]").last()).toContainText(
    "分岐から取り込んだ要約",
  );
  await expect(main.locator("[data-assistant-message]")).toHaveCount(2);

  // もう取り込んだ範囲は、もう一度は取り込めない
  await openMerge();
  await dialog.getByRole("button", { name: "要約を作成" }).click();
  await expect(dialog.getByRole("status")).toContainText(
    "取り込める内容がありません",
  );
  await dialog.getByRole("button", { name: "キャンセル" }).click();

  // 要約に失敗したら、何も足さない
  await openSideComposer(side);
  await sideInput.fill("要約失敗 のテスト");
  await sideInput.press("Enter");
  await expect(side.getByText("了解: 要約失敗 のテスト")).toBeVisible();
  await sideIdle();
  await openMerge();
  await dialog.getByRole("button", { name: "要約を作成" }).click();
  await expect(dialog.getByRole("alert")).toContainText("要約できませんでした");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(merged).toHaveCount(1);

  // リロードしても残り、取り込み先から次に送ると、要約を質問とは別のブロックで渡す
  await page.reload();
  await expect(merged).toHaveCount(1);
  await send(page, "E: 続けて");
  const answer = main.getByText(/^了解: .*E: 続けて$/s);
  await expect(answer).toBeVisible();
  await expect(answer).toContainText("利用者の新しい指示ではありません");
  await expect(answer).toContainText("非同期で進めると決めた（直した）");
  await idle(page);
  await expect(merged).toContainText("AI に渡しました。");
  await send(page, "F: さらに");
  await expect(
    main.getByText("了解: F: さらに", { exact: true }),
  ).toBeVisible();
  await idle(page);

  // 取り込んだ要約から、取り込み元の分岐をサイドで開ける
  await merged.getByRole("button", { name: "取り込み元を開く" }).click();
  await expect(side.getByText("了解: 要約失敗 のテスト")).toBeVisible();
  await expect(side.getByText("C: 非同期だと？").first()).toBeVisible();
  await expect(receipt).toHaveCount(1);
  await receipt.getByRole("button", { name: "この分岐をアーカイブ" }).click();
  await expect(archiveSource).toHaveCount(0);
  await expect(merged).toBeVisible();
});

test("絞り込みにスレッドの条件があっても、スレッドの無いタスクを式で評価して出す（#482）", async ({
  page,
}) => {
  await open(page);
  await page.evaluate(() => localStorage.removeItem("monet.threadFilter"));
  await page.reload();
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  const combinator = filter.getByRole("combobox", { name: "条件の組み合わせ" });
  const reset = filter.getByRole("button", { name: "条件なしに戻す" });
  const name = "スレッドの無い未着手のタスク（#482）";
  await createTask(page, name);
  const row = taskRow(page, name);
  await openTaskList(page);

  // タスクの進捗 = 未着手 または スレッドの状態 = 回答完了・未読 または 回答生成中: スレッドが無くても出る
  await openFilterForm(page);
  await addFilterRule(filter, "タスクの進捗", "未着手");
  await addFilterRule(filter, "スレッドの状態", "回答完了・未読");
  await addFilterRule(filter, "スレッドの状態", "回答生成中");
  await combinator.selectOption("or");
  await expect(row).toBeVisible();

  // かつ: スレッドの状態の条件は満たせないので出ない
  await combinator.selectOption("and");
  await expect(row).toHaveCount(0);

  // スレッドの状態 ≠ 回答完了・未読 だけ: スレッドが無いので出ない
  await reset.click();
  await addFilterRule(filter, "スレッドの状態", "回答完了・未読", "≠");
  await expect(row).toHaveCount(0);

  // スレッドのアーカイブ = アーカイブ済み だけ: 出ない
  await reset.click();
  await addFilterRule(filter, "スレッドのアーカイブ", "アーカイブ済み");
  await expect(row).toHaveCount(0);

  // スレッドの条件が無い絞り込みは今までどおり
  await reset.click();
  await addFilterRule(filter, "タスクの進捗", "未着手");
  await expect(row).toBeVisible();
  await reset.click();
});

test("使用量の画面で、処理の種類・モデルごとのトークンと費用の目安を見て、行を開くとタスク・会話ごとの内訳が出る（#489）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "使用量の確認");
  await newChat(page);
  await send(page, "使用量の 1 回目");
  await idle(page);
  await send(page, "使用量の 2 回目");
  await idle(page);

  // 設定のメニューから開く
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "使用量" }).click();
  const dialog = page.getByRole("dialog", { name: "使用量" });
  const table = dialog.getByRole("table", {
    name: "処理の種類・モデルごとの使用量",
  });
  await expect(table).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "期間" })).toHaveValue(
    "7d",
  );
  // 会話の回答は、キャッシュの読み込みあり（2 回目）・なし（1 回目）に分かれる。
  // E2E のサーバはテストの間で DB を共有するので、ほかのテストの回答も数に入る
  const rowOf = (kind: string) =>
    table
      .getByRole("row")
      .filter({ has: page.getByRole("rowheader", { name: kind }) })
      .filter({
        has: page.getByRole("cell", { name: "claude-e2e", exact: true }),
      });
  const cached = rowOf("会話の回答（キャッシュの読み込みあり）");
  const uncached = rowOf("会話の回答（キャッシュの読み込みなし）");
  await expect(cached).toHaveCount(1);
  await expect(uncached).toHaveCount(1);
  // ほかのテストの、止めた回答などは費用の目安が分からないので「（一部不明）」が付くことがある
  await expect(uncached.getByRole("cell").last()).toHaveText(
    /^\$0\.\d{4}(（一部不明）)?$/,
  );
  await expect(table.getByRole("row", { name: /^合計/ })).toBeVisible();

  // このテストの 1 回目の回答（キャッシュの読み込みなし）の内訳は、費用の目安が分かっている
  const uncachedToggle = uncached.getByRole("button", {
    name: "会話の回答（キャッシュの読み込みなし）・claude-e2eの内訳",
  });
  await uncachedToggle.click();
  const own = table.getByRole("row").filter({
    has: page.getByRole("cell", { name: "使用量の確認 / 使用量の 1 回目" }),
  });
  await expect(own).toHaveCount(1);
  await expect(own.getByRole("cell").nth(1)).toHaveText("1");
  await expect(own.getByRole("cell").last()).toHaveText(/^\$0\.\d{4}$/);
  await uncachedToggle.click();

  // 行を開くと、タスクと会話ごとの内訳を出す
  const toggle = cached.getByRole("button", {
    name: "会話の回答（キャッシュの読み込みあり）・claude-e2eの内訳",
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(
    table.getByRole("cell", { name: "使用量の確認 / 使用量の 1 回目" }),
  ).toBeVisible();
  await toggle.click();
  await expect(
    table.getByRole("cell", { name: "使用量の確認 / 使用量の 1 回目" }),
  ).toHaveCount(0);

  // 期間を変えて読み直す
  await dialog.getByRole("combobox", { name: "期間" }).selectOption("today");
  await expect(cached).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる" }).click();
  await expect(dialog).toHaveCount(0);

  // コマンドパレットからも開ける
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette
    .getByRole("combobox", { name: "コマンドを検索" })
    .fill("トークン");
  await palette.getByRole("option", { name: /^使用量/ }).click();
  await expect(table).toBeVisible();
});

test("入力欄の下書きは、会話・タスクごとに画面を移っても再読み込みしても残り、送ると消える（#490）", async ({
  page,
}) => {
  // 会話・タスク・サイドチャットを行き来する長い手順なので、時間を延ばす
  test.setTimeout(90_000);
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const opener = main.getByTestId("open-composer");
  const overview = page.getByRole("main");
  const first = overview
    .getByRole("region", { name: "新しいスレッドの最初の質問" })
    .getByRole("textbox", { name: "最初の質問" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const item = taskItem(page, "下書きの確認");
  const thread = (title: string) =>
    item.getByRole("button", { name: title, exact: true });

  await createTask(page, "下書きの確認");
  await newChat(page);
  await send(page, "スレッド A");
  await idle(page);
  const threadA = page.url();
  await openComposer(page);
  await box.fill("A の書きかけ");
  // カーソルを「A の」の後ろに置く
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 3));
  await box.press("ArrowRight");
  await box.press("ArrowLeft");

  // 別のスレッドに書きかける
  await openTask(page, "下書きの確認");
  await newChat(page);
  await send(page, "スレッド B");
  await idle(page);
  await openComposer(page);
  await box.fill("B の書きかけ");

  // タスク概要の「新しいスレッド」にも書きかける
  await openTask(page, "下書きの確認");
  await overview
    .getByRole("button", { name: "新しいスレッド", exact: true })
    .click();
  await first.fill("概要の書きかけ");

  // A に戻ると、入力欄が開いていて、書きかけとカーソルの位置が元どおり
  await thread("スレッド A").click();
  await expect(page).toHaveURL(threadA);
  await expect(box).toBeVisible();
  await expect(opener).toHaveCount(0);
  await expect(box).toHaveValue("A の書きかけ");
  expect(
    await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart),
  ).toBe(3);

  // 再読み込みしても残る
  await page.reload();
  await expect(box).toHaveValue("A の書きかけ");
  await thread("スレッド B").click();
  await expect(box).toHaveValue("B の書きかけ");
  await openTask(page, "下書きの確認");
  await expect(first).toHaveValue("概要の書きかけ");

  // 送ると消え、戻っても入力欄は空
  await thread("スレッド A").click();
  await box.press("Enter");
  await expect(main.getByText("了解: A の書きかけ")).toBeVisible();
  await idle(page);
  await thread("スレッド B").click();
  await expect(box).toHaveValue("B の書きかけ");
  await thread("スレッド A").click();
  await expect(main.getByText("了解: A の書きかけ")).toBeVisible();
  await openComposer(page);
  await expect(box).toHaveValue("");
  // 送った会話は再読み込みまで入力欄を開いておく（#272）。再読み込みすると閉じている
  await page.reload();
  await expect(main.getByText("了解: A の書きかけ")).toBeVisible();
  await expect(opener).toBeVisible();

  // 「新しいスレッド」も、送ると消える。破棄して閉じても消える
  await openTask(page, "下書きの確認");
  await first.press("Enter");
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(main.getByText("了解: 概要の書きかけ")).toBeVisible();
  await idle(page);
  await openTask(page, "下書きの確認");
  await expect(first).toHaveCount(0);

  // サイドチャット: 引用して質問を書きかけ、閉じて同じ範囲で開き直すと残る
  await thread("スレッド B").click();
  await selectAnswerText(
    main.locator("[data-assistant-message]").last(),
    "スレッド B",
  );
  await askSelectionIn(page);
  await sideInput.fill("引用への書きかけ");
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  // 閉じると次のフレームでメインの入力欄にフォーカスを戻し、そのとき選択範囲が外れる。
  // 戻ってから選ばないと、選んだ範囲が消えてポップアップが出ない（#693）
  await expect(box).toBeFocused();
  await selectAnswerText(
    main.locator("[data-assistant-message]").last(),
    "スレッド B",
  );
  await askSelectionIn(page);
  await expect(sideInput).toHaveValue("引用への書きかけ");
  await sideInput.press("Enter");
  await expect(
    side.getByText("引用への書きかけ", { exact: true }).last(),
  ).toBeVisible();
  // サイドチャットの生成が終わってから書く（idle はメインのチャットしか見ない）
  await expect(side.locator("[data-assistant-message]")).toHaveCount(1);
  await expect(
    side
      .getByRole("button", { name: "送信", exact: true })
      .or(side.locator('[data-testid="open-composer"]:not([data-busy])'))
      .first(),
  ).toBeVisible({ timeout: 15_000 });
  // サイドチャットの会話の入力欄も、閉じて開き直すと残る
  await openSideComposer(side);
  await sideInput.fill("サイドの続きの書きかけ");
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  const point = await highlightPoint(page, "monet-side-quote");
  await page.mouse.click(point.x, point.y);
  await expect(
    side.getByText("引用への書きかけ", { exact: true }).last(),
  ).toBeVisible();
  await expect(sideInput).toHaveValue("サイドの続きの書きかけ");

  // スレッドを削除したら、その会話（サイドチャットで作った会話も）の下書きを消す。
  // ほかのタブで削除した会話の下書きも、一覧を読み直したときに消す
  const drafts = () =>
    page.evaluate(() =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith("monet.draft.chat:"),
      ),
    );
  expect(await drafts()).toHaveLength(2);
  await page.evaluate(() => {
    localStorage.setItem(
      "monet.draft.chat:deleted-elsewhere",
      JSON.stringify({ text: "x", cursor: 0 }),
    );
  });
  const row = item
    .locator("li:not(:has(li))")
    .filter({ hasText: "スレッド B" });
  await row.hover();
  await row.getByRole("button", { name: /を削除$/ }).click();
  await page.getByRole("button", { name: "削除", exact: true }).click();
  await expect(thread("スレッド B")).toHaveCount(0);
  await expect.poll(drafts).toHaveLength(0);
});

test("未所属のスレッドで、作業ディレクトリの表示から追加のディレクトリを足し・外し、次の質問から渡す（#509）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const src = path.resolve("src");
  const tests = path.resolve("test");
  await open(page);
  await newUnassignedChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const trigger = main.getByRole("button", { name: /^作業ディレクトリ: / });
  const panel = page.getByRole("dialog", { name: "スレッドのディレクトリ" });
  const list = panel.getByRole("list", { name: "スレッドのディレクトリ" });
  const pathInput = panel.getByRole("textbox", {
    name: "追加するディレクトリのパス",
  });
  const addDirectory = async (value: string) => {
    await pathInput.fill(value);
    await panel.getByRole("button", { name: "追加", exact: true }).click();
  };

  // 押すと作業ディレクトリと追加のディレクトリの一覧が出る
  await openComposer(page);
  await expect(trigger).toHaveAccessibleName(
    "作業ディレクトリ: e2e（ディレクトリを開く）",
  );
  await trigger.click();
  await expect(list.locator("li")).toHaveCount(1);
  await expect(list.locator("li").first()).toContainText("/e2e");
  await expect(list.locator("li").first()).toContainText("作業ディレクトリ");

  // 無いディレクトリは足せない（入力は残る）
  await addDirectory("/no/such/directory");
  await expect(panel.getByRole("alert")).toContainText(
    "ディレクトリが見つかりません",
  );
  await expect(pathInput).toHaveValue("/no/such/directory");
  await expect(list.locator("li")).toHaveCount(1);

  // 足す。送る前は、足したディレクトリを作業ディレクトリにもできる
  await addDirectory(src);
  await addDirectory(tests);
  await expect(list.locator("li")).toHaveCount(3);
  await expect(pathInput).toHaveValue("");
  await list
    .getByRole("button", { name: `${src} を作業ディレクトリにする` })
    .click();
  await expect(list.locator("li").first()).toContainText(src);
  await expect(trigger).toHaveAccessibleName(
    "作業ディレクトリ: src（ほか 2 個）（ディレクトリを開く）",
  );
  // 前の作業ディレクトリ（/e2e。ディスクに無い）は見つからない印を付けて残し、送信時に飛ばす
  await expect(list.locator("li").filter({ hasText: "/e2e" })).toContainText(
    "見つかりません",
  );
  await expect(panel.getByRole("status")).toContainText(
    "見つからないディレクトリがあります",
  );
  await list.getByRole("button", { name: "/e2e を外す" }).click();
  await expect(list.locator("li")).toHaveCount(2);
  await panel.getByRole("button", { name: "閉じる" }).click();
  await expect(panel).toHaveCount(0);

  // 次の質問から、追加のディレクトリとして渡る
  await send(page, "ディレクトリを確かめて");
  await expect(main.getByText(`作業: ${src} / 追加: ${tests}`)).toBeVisible();
  await idle(page);

  // 送ったあとは作業ディレクトリを変えられない（理由を出す）。追加のディレクトリは外せる
  await trigger.click();
  await expect(panel).toContainText("作業ディレクトリを変えられません");
  await expect(
    list.getByRole("button", { name: /を作業ディレクトリにする$/ }),
  ).toHaveCount(0);
  await expect(list.getByRole("button", { name: `${src} を外す` })).toHaveCount(
    0,
  );
  await list.getByRole("button", { name: `${tests} を外す` }).click();
  await expect(list.locator("li")).toHaveCount(1);
  await addDirectory(tests);
  await expect(list.locator("li")).toHaveCount(2);
  await panel.press("Escape");
  await expect(panel).toHaveCount(0);

  // 再読み込みしても残り、分岐した会話でも使う
  await page.reload();
  await expect(trigger).toHaveAccessibleName(
    "作業ディレクトリ: src（ほか 1 個）（ディレクトリを開く）",
  );
  await trigger.click();
  await expect(list.locator("li")).toHaveCount(2);
  await panel.press("Escape");
  await list.waitFor({ state: "detached" });
  // 回答から分岐した会話でも、スレッドの追加のディレクトリを渡す
  await startBranch(
    page,
    main
      .locator("[data-assistant-message]")
      .last()
      .getByRole("button", { name: "ここから分岐" }),
  );
  await expect(
    main.getByText("この回答の続きとして分岐します。"),
  ).toBeVisible();
  await send(page, "分岐で: ディレクトリを確かめて");
  await expect(page).toHaveURL(/\/c\/.+/);
  await expect(
    page.getByText(`作業: ${src} / 追加: ${tests}`).last(),
  ).toBeVisible();
  await idle(page);
  // 分岐した会話（引き継いだ回答と、分岐で送った質問の回答）をメインで開いている
  await expect(page.getByTestId("current-branch")).toHaveText(
    "分岐で: ディレクトリを確かめて",
  );
  await expect(main.getByText(`作業: ${src} / 追加: ${tests}`)).toHaveCount(2);
});

test("未所属のスレッドに /add-dir でディレクトリを登録する（#524）", async ({
  page,
}, testInfo) => {
  const src = path.resolve("src");
  await open(page);
  await newUnassignedChat(page);
  await openComposer(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const composer = main.getByRole("region", { name: "入力欄" });
  const trigger = main.getByRole("button", { name: /^作業ディレクトリ: / });
  const panel = main.getByRole("dialog", { name: "スレッドのディレクトリ" });
  const run = async (command: string) => {
    await input.fill(command);
    await composer.getByRole("button", { name: "コマンドを実行" }).click();
  };

  await input.fill("/add-d");
  await page.getByRole("option", { name: /add-dir.*<path>/ }).click();
  await expect(input).toHaveValue("/add-dir ");
  await input.press("Enter");
  await expect(composer.getByRole("alert")).toContainText(
    "パスを指定してください",
  );

  await run("/add-dir /no/such/directory");
  await expect(composer.getByRole("alert")).toContainText(
    "ディレクトリが見つかりません",
  );
  await expect(input).toHaveValue("/add-dir /no/such/directory");

  await run(`/add-dir "${src}"`);
  await expect(composer.getByRole("status")).toHaveText(
    `ディレクトリを追加しました: ${src}`,
  );
  await expect(input).toHaveValue("");
  await expect(trigger).toContainText("+1");
  await expect(main.locator("[data-assistant-message]")).toHaveCount(0);
  await testInfo.attach("入力欄に表示される追加結果", {
    body: await composer.screenshot(),
    contentType: "image/png",
  });

  await run(`/add-dir ${src}/`);
  await expect(composer.getByRole("status")).toContainText("指定済み");
  await expect(trigger).toContainText("+1");
  await trigger.click();
  const list = panel.getByRole("list", { name: "スレッドのディレクトリ" });
  await expect(list.locator("li")).toHaveCount(2);
  await expect(list.locator("li").last()).toContainText(src);
  await panel.press("Escape");

  await send(page, "ディレクトリを確かめて");
  await expect(main.getByText(`作業: /e2e / 追加: ${src}`)).toBeVisible();
  await idle(page);
  await trigger.click();
  await list.getByRole("button", { name: `${src} を外す` }).click();
  await expect(list.locator("li")).toHaveCount(1);
});

test("タスクの追加ディレクトリは同じ環境の他のタスクと分け、既存・新規・分岐した会話に渡す（#527）", async ({
  page,
}, testInfo) => {
  const cwd = path.resolve(".");
  const shared = path.resolve("src");
  const extra = path.resolve("test");
  const rpc = async (method: string, json: object) => {
    const response = await page.request.post(`/orpc/${method}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  await open(page);
  const environment = await rpc("environments/create", {
    name: "共有する環境",
    directories: [cwd, shared],
  });
  const first = await rpc("tasks/create", {
    name: "資料のあるタスク",
    environmentId: environment.id,
  });
  const second = await rpc("tasks/create", {
    name: "別のタスク",
    environmentId: environment.id,
  });
  await page.goto(`/t/${first.id}`);
  await newChat(page);
  const originalUrl = page.url();
  const main = page.getByRole("region", { name: "メインのチャット" });

  const checkDirectories = async (
    question: string,
    directories: string,
    count: number,
  ) => {
    await send(page, question);
    await idle(page);
    await expect(
      main.getByText(`作業: ${cwd} / 追加: ${directories}`, { exact: true }),
    ).toHaveCount(count);
  };
  await checkDirectories("追加する前にディレクトリを確かめて", shared, 1);

  const environmentButton = main.getByRole("button", {
    name: /^環境: 共有する環境/,
  });
  const details = main.getByRole("dialog", {
    name: "環境「共有する環境」の詳細",
  });
  const settings = page.getByRole("dialog", { name: "タスクの設定" });
  const openSettings = async () => {
    await environmentButton.click();
    await details.getByRole("button", { name: "タスクの設定" }).click();
    await expect(settings).toBeVisible();
  };
  await openSettings();
  const input = settings.getByRole("textbox", {
    name: "追加するディレクトリのパス",
  });
  const add = async (directory: string) => {
    await input.fill(directory);
    await settings.getByRole("button", { name: "追加", exact: true }).click();
  };
  await add("/no/such/directory");
  await expect(settings.getByRole("alert")).toContainText(
    "ディレクトリが見つかりません",
  );
  await add(shared);
  await add(extra);
  const list = settings.getByRole("list", {
    name: "このタスクの追加ディレクトリ",
  });
  await expect(list.locator("li")).toHaveCount(2);
  await testInfo.attach("タスクの追加ディレクトリ設定", {
    body: await settings.screenshot(),
    contentType: "image/png",
  });
  await settings.getByRole("button", { name: "閉じる" }).click();

  await page.reload();
  await environmentButton.click();
  await expect(details.getByText(shared, { exact: true })).toHaveCount(1);
  await expect(details.getByText(extra, { exact: true })).toBeVisible();
  await testInfo.attach("環境とタスクのディレクトリ", {
    body: await details.screenshot(),
    contentType: "image/png",
  });
  await details.press("Escape");
  const both = `${shared}, ${extra}`;
  await checkDirectories("既存の会話でディレクトリを確かめて", both, 1);
  await startBranch(
    page,
    main
      .locator("[data-assistant-message]")
      .last()
      .getByRole("button", { name: "ここから分岐" }),
  );
  await checkDirectories("分岐した会話でディレクトリを確かめて", both, 2);

  await page.goto(`/t/${first.id}`);
  await newChat(page);
  await checkDirectories("新規の会話でディレクトリを確かめて", both, 1);
  await openSettings();
  await list.getByRole("button", { name: `${shared} を外す` }).click();
  await list.getByRole("button", { name: `${extra} を外す` }).click();
  await expect(list).toHaveCount(0);
  await settings.getByRole("button", { name: "閉じる" }).click();
  await checkDirectories("外したあとにディレクトリを確かめて", shared, 1);

  await page.goto(`/t/${second.id}`);
  await newChat(page);
  await checkDirectories("別のタスクでディレクトリを確かめて", shared, 1);
  await rpc("tasks/setAdditionalDirectories", {
    id: second.id,
    directories: [extra],
  });
  await rpc("chats/setTask", {
    id: new URL(originalUrl).pathname.split("/").at(-1),
    taskId: second.id,
  });
  await page.goto(originalUrl);
  await checkDirectories("移動先でディレクトリを確かめて", both, 2);
});

test("会話のディレクトリの外を読む承認で「このフォルダへのアクセスを許可」すると、その会話では同じフォルダを聞かずに読み、次の質問からも渡す（#513）", async ({
  page,
}) => {
  const src = path.resolve("src");
  const tests = path.resolve("test");
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const card = main.getByRole("region", { name: "ツール実行の承認" });
  await newChat(page);

  await send(page, `外のファイルを読んで: ${src}/a.ts|${src}/sub/b.ts`);
  await expect(
    card.getByRole("list", { name: "アクセスを許可するフォルダ" }),
  ).toHaveText(src);
  await card
    .getByRole("button", { name: "このフォルダへのアクセスを許可" })
    .click();
  await idle(page);
  // 2 つ目のファイルは、同じフォルダなので承認を求めない
  await expect(
    main.getByText(`${src}/a.ts: 許可（フォルダを追加: ${src}）`),
  ).toBeVisible();
  await expect(
    main.getByText(`${src}/sub/b.ts: 許可`, { exact: true }),
  ).toBeVisible();
  await expect(main.getByRole("button", { name: "回答を開く" })).toHaveCount(0);
  await expect(
    main.getByText(
      `Read の実行を許可しました（${src} へのアクセスも、この会話の間は許可）`,
    ),
  ).toBeVisible();

  // 次の質問からも、足したフォルダを追加のディレクトリとして渡す
  await send(page, "ディレクトリを確かめて");
  await idle(page);
  await expect(main.getByText(/作業: .* \/ 追加: /).last()).toHaveText(
    new RegExp(` / 追加: ${src.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`),
  );

  // 通常の「許可」は、その 1 回だけ（別の会話には引き継がない）
  await newChat(page);
  await send(page, `外のファイルを読んで: ${src}/c.ts|${tests}/d.ts`);
  await card.getByRole("button", { name: "許可", exact: true }).click();
  await card.getByRole("button", { name: "許可", exact: true }).click();
  await idle(page);
  await expect(
    main.getByText(`${src}/c.ts: 許可`, { exact: true }),
  ).toBeVisible();
  await expect(
    main.getByText(`${tests}/d.ts: 許可`, { exact: true }),
  ).toBeVisible();
});

test("タスクを完了すると予約済みの自動コンパクションが消える（#696）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "完了後はコンパクションしない作業");
  const taskId = new URL(page.url()).pathname.split("/").at(-1);
  await newChat(page);
  const chatUrl = page.url();
  const chatId = new URL(chatUrl).pathname.split("/").at(-1);
  await page.clock.setFixedTime(Date.now() + 55 * 60_000 - 30_000);

  const rpc = async (procedure: string, json?: object) => {
    const response = await page.request.post(`/orpc/${procedure}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  await page.getByRole("button", { name: "会話の操作", exact: true }).click();
  await page
    .getByRole("menuitem", {
      name: "キャッシュ切れ5分前の自動コンパクションをオンにする",
    })
    .click();

  await send(page, "予約の取り消しを確認する質問");
  await idle(page);
  const countdown = page.getByText(/分で自動コンパクションが開始されます/);
  await expect(countdown).toBeVisible();
  const scheduled = (await rpc("chats/list", undefined)).find(
    (chat: { id: string }) => chat.id === chatId,
  );

  await rpc("tasks/updateProgress", { id: taskId, status: "done" });
  const after = (await rpc("chats/list", undefined)).find(
    (chat: { id: string }) => chat.id === chatId,
  );
  expect(after.autoCompact).toBe(true);
  expect(after.autoCompactionStartsAt).toBeUndefined();
  await page.goto(chatUrl);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByTestId("prompt-cache")).toBeVisible();
  await expect(countdown).toHaveCount(0);
  // E2E サーバーの時計は本物の時計より 55 分弱進んでいる。
  const runsAt = scheduled.autoCompactionStartsAt - 55 * 60_000 + 2500;
  await expect.poll(() => Date.now()).toBeGreaterThan(runsAt + 500);
  expect(
    (await rpc("chats/get", { id: chatId })).chat.lastCompactedMessageId,
  ).toBeNull();
});

test("キャッシュ切れの前にコンパクションし、要約前のセッションから分岐できる（#528）", async ({
  page,
}, testInfo) => {
  await open(page);
  await newUnassignedChat(page);
  const toggle = page.getByRole("button", { name: "会話の操作", exact: true });
  const turnOn = page.getByRole("menuitem", {
    name: "キャッシュ切れ5分前の自動コンパクションをオンにする",
  });
  const turnOff = page.getByRole("menuitem", {
    name: "自動コンパクションをオフにする",
  });
  const main = page.getByRole("region", { name: "メインのチャット" });
  await toggle.click();
  await expect(turnOn).toBeVisible();
  await turnOn.click();
  await toggle.click();
  await expect(turnOff).toBeVisible();
  await page.keyboard.press("Escape");

  await send(page, "コンパクション前の質問");
  await idle(page);
  const originalUrl = page.url();
  // 会話を開いていなくてもサーバーで実行する。
  await newUnassignedChat(page);
  const originId = new URL(originalUrl).pathname.split("/").at(-1);
  await expect
    .poll(async () => {
      const response = await page.request.post("/orpc/chats/get", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: { id: originId } },
      });
      return (await response.json()).json?.chat.lastCompactedMessageId ?? null;
    })
    .not.toBeNull();
  await page.goto(originalUrl);
  const marker = main.getByText("自動コンパクション", { exact: true });
  const startBefore = main.getByRole("button", { name: "要約前から分岐" });
  await expect(marker).toHaveCount(1);
  await testInfo.attach("自動コンパクション後の会話", {
    body: await marker.locator("..").screenshot(),
    contentType: "image/png",
  });

  await startBefore.click();
  await send(page, "分岐でコンパクションの履歴を確かめて");
  await expect(main.getByText("要約前の履歴", { exact: true })).toBeVisible();
  await idle(page);
  await expect(marker).toHaveCount(0);
  await toggle.click();
  await expect(turnOn).toBeVisible();
  await page.goto(originalUrl);
  await send(page, "元の会話でコンパクションの履歴を確かめて");
  await expect(main.getByText("要約済みの履歴", { exact: true })).toBeVisible();
});

test("左ペインでプロンプトキャッシュの残りを 4 段階で出し、畳むとタスク行に出す（#594）", async ({
  page,
}) => {
  await page.clock.install();
  await open(page);
  await createTask(page, "キャッシュの印");
  await newChat(page);
  const row = sidebarTree(page)
    .locator("div.group")
    .filter({
      has: page.locator(
        '[aria-label^="「キャッシュの印の確認"][aria-label$="」の名前を変える"]',
      ),
    });
  const mark = row.getByRole("img", { name: /^キャッシュの残り/ });

  // モックの Claude は 1 時間の TTL で書き込む
  await send(page, "キャッシュの印の確認");
  await idle(page);
  const task = taskRow(page, "キャッシュの印");
  const taskMark = task.getByRole("img", { name: /^キャッシュの残り/ });
  const toggle = task.getByRole("button", {
    name: "「キャッシュの印」のスレッド一覧",
  });
  await expect(mark).toHaveAccessibleName("キャッシュの残り: 4/4");
  await expect(mark).toHaveAttribute("title", /^キャッシュの残り: 4\/4/);
  await expect(taskMark).toHaveCount(0);

  await toggle.click();
  await expect(mark).toHaveCount(0);
  await expect(taskMark).toHaveAccessibleName("キャッシュの残り: 4/4");
  await page.clock.fastForward("16:00");
  await expect(taskMark).toHaveAccessibleName("キャッシュの残り: 3/4");
  await page.clock.fastForward("15:00");
  await expect(taskMark).toHaveAccessibleName("キャッシュの残り: 2/4");
  await toggle.click();
  await expect(taskMark).toHaveCount(0);
  await expect(mark).toHaveAccessibleName("キャッシュの残り: 2/4");
  await page.clock.fastForward("15:00");
  await expect(mark).toHaveAccessibleName("キャッシュの残り: 1/4");
  await page.clock.fastForward("15:00");
  await expect(mark).toHaveCount(0);
  await expect(row).toBeVisible();
});

test("長文を書くときは入力欄が書いた分だけ広がり、「入力欄を広げる」で大きくできる。送ると元に戻る（#518）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const expand = main.getByRole("button", { name: "入力欄を広げる" });
  const restore = main.getByRole("button", { name: "入力欄を戻す" });
  const heightOf = async () => (await box.boundingBox())?.height ?? 0;
  const viewport = page.viewportSize()?.height ?? 0;

  await newChat(page);
  const initial = await heightOf();
  expect(initial).toBeLessThan(60);

  // 書いた分だけ広がり、画面の 4 割で止まる
  await box.fill(
    Array.from({ length: 40 }, (_, i) => `${i + 1} 行目`).join("\n"),
  );
  await expect.poll(heightOf).toBeGreaterThan(initial * 3);
  expect(await heightOf()).toBeLessThanOrEqual(viewport * 0.4 + 1);

  // 広げると画面の 6 割になり、戻すと元の上限に戻る
  await expect(expand).toHaveAttribute("aria-pressed", "false");
  await expand.click();
  await expect(restore).toHaveAttribute("aria-pressed", "true");
  await expect(box).toBeFocused();
  await expect.poll(heightOf).toBeGreaterThan(viewport * 0.59);
  await restore.click();
  await expect.poll(heightOf).toBeLessThanOrEqual(viewport * 0.4 + 1);

  // 広げたまま送ると、元の大きさに戻る
  await expand.click();
  await box.fill("広げて書いた質問");
  await box.press("Enter");
  await expect(main.getByText("了解: 広げて書いた質問")).toBeVisible();
  await idle(page);
  await expect(expand).toBeVisible();
  await expect.poll(heightOf).toBeLessThan(60);
});

test("コマンドパレットの「スレッドのタイトルをAIで更新」で、開いている会話の今の話題からスレッドのタイトルを付け直す（#547）", async ({
  page,
}) => {
  await open(page);
  const main = page.getByRole("main");
  const header = main.locator("header").first();
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", {
    name: "スレッドのタイトルをAIで更新",
  });
  const runRetitle = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("タイトル");
    await expect(command).not.toHaveAttribute("aria-disabled", "true");
    await command.click();
    await expect(palette).toHaveCount(0);
  };
  const threadRow = (title: string) =>
    nav.locator("li:not(:has(li))").filter({ hasText: title });

  // スレッドを開いていなければ出さない
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タイトル");
  await expect(command).toHaveCount(0);
  await search.press("Escape");

  // メッセージのない会話では押せない
  await newChat(page);
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タイトル");
  await expect(command).toHaveAttribute("aria-disabled", "true");
  await search.press("Escape");

  // 最初の質問から話題が進んだスレッドで実行すると、今の話題のタイトルになる。生成中はヘッダーに出す
  await send(page, "改題A ログインの不具合");
  await idle(page);
  await send(page, "改題A 料金プランの比較");
  await idle(page);
  await expect(header).toContainText("改題A ログインの不具合");
  await runRetitle();
  await expect(header.getByRole("status")).toHaveText("タイトルを生成中…");
  await expect(header).toContainText("改題A 料金プランの比較 の話");
  await expect(header.getByRole("status")).toHaveCount(0);
  await expect(threadRow("改題A 料金プランの比較 の話")).toHaveCount(1);
  await expect(threadRow("改題A ログインの不具合")).toHaveCount(0);

  // 分岐した会話で実行しても、属するスレッドの共有タイトルが変わる
  await main
    .getByRole("button", { name: "ここから分岐", exact: true })
    .first()
    .click();
  await send(page, "改題A 分岐の話題");
  await expect(main.getByText("了解: 改題A 分岐の話題")).toBeVisible();
  await idle(page);
  await runRetitle();
  await expect(header).toContainText("改題A 分岐の話題 の話");
  await expect(threadRow("改題A 分岐の話題 の話")).toHaveCount(1);

  // 生成中にほかのスレッドへ移っても、実行したときのスレッドに反映する
  await newChat(page);
  await send(page, "改題B 別のスレッド");
  await idle(page);
  await threadRow("改題A 分岐の話題 の話").getByRole("button").first().click();
  await expect(header).toContainText("改題A 分岐の話題 の話");
  await send(page, "改題A 移動中の話題");
  await idle(page);
  await runRetitle();
  await threadRow("改題B 別のスレッド").getByRole("button").first().click();
  await expect(header).toContainText("改題B 別のスレッド");
  // 開いているスレッドの生成ではないので、ヘッダーには出さない
  await expect(header.getByRole("status")).toHaveCount(0);
  await expect(threadRow("改題A 移動中の話題 の話")).toHaveCount(1);
  await expect(header).toContainText("改題B 別のスレッド");
  await expect(threadRow("改題B 別のスレッド")).toHaveCount(1);

  // 生成中に手で名前を変えたら、手で付けた名前を残す
  await runRetitle();
  const row = threadRow("改題B 別のスレッド");
  await row.hover();
  await row.getByRole("button", { name: /の名前を変える/ }).click();
  await nav
    .getByRole("textbox", { name: "スレッドの名前" })
    .fill("改題B 手で付けた名前");
  await nav.getByRole("button", { name: "保存", exact: true }).click();
  await expect(header).toContainText("改題B 手で付けた名前");
  await expect(header.getByRole("status")).toHaveCount(0, { timeout: 10_000 });
  await expect(header).toContainText("改題B 手で付けた名前");
  await expect(threadRow("改題B 別のスレッド の話")).toHaveCount(0);

  // 失敗したらタイトルを変えず、ヘッダーに理由を出す
  await send(page, "改題B タイトル失敗");
  await idle(page);
  await runRetitle();
  const alert = header.getByRole("alert");
  await expect(alert).toContainText(
    "スレッドのタイトルを生成できませんでした。",
  );
  await expect(header).toContainText("改題B 手で付けた名前");
  await alert
    .getByRole("button", { name: "タイトルの生成のエラーを閉じる" })
    .click();
  await expect(alert).toHaveCount(0);
});

test("コマンドパレットは、サブメニューに入ったあとも Esc 1 回で閉じ、元の入力欄に下書きを残したまま戻る（#555）", async ({
  page,
}) => {
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const submenu = palette.getByRole("combobox", {
    name: "タスクのグルーピング: 候補を検索",
  });
  const mainInput = page
    .getByRole("region", { name: "メインのチャット" })
    .getByRole("textbox", { name: "メッセージ", exact: true });
  await newChat(page);
  await mainInput.fill("書きかけの下書き");

  // 開いた直後
  await mainInput.press("ControlOrMeta+K");
  await expect(search).toBeFocused();
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toBeFocused();

  // 検索したあと
  await mainInput.press("ControlOrMeta+K");
  await search.fill("グルーピング");
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toBeFocused();

  // サブメニューに入ったあと（検索欄が空でも、文字があっても）
  for (const text of ["", "タグ"]) {
    await mainInput.press("ControlOrMeta+K");
    await search.fill("グルーピング");
    await search.press("Enter");
    await expect(submenu).toBeFocused();
    await expect(palette).toContainText("Backspace で戻る・Esc で閉じる");
    await submenu.fill(text);
    await submenu.press("Escape");
    await expect(palette).toHaveCount(0);
    await expect(mainInput).toBeFocused();
    await expect(mainInput).toHaveValue("書きかけの下書き");
  }

  // サブメニューから一覧へは、検索欄が空のときの Backspace で戻る
  await mainInput.press("ControlOrMeta+K");
  await search.fill("グルーピング");
  await search.press("Enter");
  await submenu.press("Backspace");
  await expect(search).toBeFocused();
  await expect(palette).toBeVisible();
  await search.press("Escape");
  await expect(palette).toHaveCount(0);
  await expect(mainInput).toHaveValue("書きかけの下書き");
});

test("タスク概要の「タスクの設定」から、左ペインを閉じていても設定を開いて追加ディレクトリを保存できる（#553）", async ({
  page,
}) => {
  const cwd = path.resolve(".");
  const extra = path.resolve("test");
  const rpc = async (method: string, json: object) => {
    const response = await page.request.post(`/orpc/${method}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  await open(page);
  const environment = await rpc("environments/create", {
    name: "概要から設定する環境",
    directories: [cwd],
  });
  const otherEnvironment = await rpc("environments/create", {
    name: "移動先の環境",
    directories: [cwd],
  });
  const task = await rpc("tasks/create", {
    name: "概要から設定するタスク",
    environmentId: environment.id,
  });
  await page.goto(`/t/${task.id}`);
  const overview = page.getByRole("main");
  const button = overview.getByRole("button", {
    name: "タスクの設定",
    exact: true,
  });
  const settings = page.getByRole("dialog", { name: "タスクの設定" });
  const list = settings.getByRole("list", {
    name: "このタスクの追加ディレクトリ",
  });

  // 左ペインを閉じても、ホバーなしでキーボードから開ける
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await expect(
    page.getByRole("complementary", { name: "サイドバー" }),
  ).toBeHidden();
  await expect(
    overview.getByText("概要から設定する環境", { exact: true }),
  ).toBeVisible();
  await button.focus();
  await page.keyboard.press("Enter");
  await expect(settings).toBeVisible();
  // 表示中のタスクが対象
  await expect(
    settings
      .getByRole("combobox", { name: "タスクの環境" })
      .locator("option:checked"),
  ).toHaveText(/概要から設定する環境/);
  await settings
    .getByRole("textbox", { name: "追加するディレクトリのパス" })
    .fill(extra);
  await settings.getByRole("button", { name: "追加", exact: true }).click();
  await expect(list.locator("li")).toHaveCount(1);
  await settings.getByRole("button", { name: "閉じる" }).click();
  await expect(settings).toHaveCount(0);
  // 閉じると押したボタンに戻る
  await expect(button).toBeFocused();

  // 保存されていて、読み直してもクリックで開ける
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await button.click();
  await expect(list.getByText(extra, { exact: true })).toBeVisible();
  await settings
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption(otherEnvironment.id);
  await settings.getByRole("button", { name: "閉じる" }).first().click();
  await expect(
    overview.getByText("移動先の環境", { exact: true }),
  ).toBeVisible();
});

test("コマンドパレットで既定の AI とモデルを選ぶと、新しいスレッド・タスク管理スレッド・推奨アクションの自動実行に使い、再読み込み後も引き継ぐ（#554）", async ({
  page,
}) => {
  await open(page);
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", {
    name: /^デフォルトで使うAI・モデルを設定/,
  });
  const aiSearch = palette.getByRole("combobox", {
    name: "デフォルトで使うAI・モデルを設定: 候補を検索",
  });
  const main = page.getByRole("region", { name: "メインのチャット" });
  const notice = page
    .getByRole("status")
    .filter({ hasText: "デフォルトで使うAI・モデル" });
  const openAgents = async () => {
    await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible();
    await search.fill("デフォルトで使うAI");
    await command.click();
    await expect(aiSearch).toBeFocused();
  };

  // タスク管理スレッドを Claude Code で作っておく
  await createTask(page, "既定のAIで管理");
  await setTaskEvents(page, true);
  await openTask(page, "既定のAIで管理");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "進行中" });
  await expectProgressSaved(page);
  await openManagerThread(page);
  const questions = page.locator("[data-user-message]");
  await expect(questions).toHaveCount(1, { timeout: 15_000 });
  await idle(page);
  await expect(main.locator("[data-agent]")).toHaveCount(0);

  // 未設定なら、Claude Code と最後に選んだモデルを初期値として出す
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("デフォルトで使うAI");
  await expect(command).toContainText("現在: Claude Code");
  await expect(command).toContainText("（初期値）");
  await command.click();
  // AI を選ぶ。使えない AI は理由を出して選べない
  const agentsList = palette.getByRole("listbox", {
    name: "デフォルトで使うAI・モデルを設定",
  });
  await expect(agentsList.getByRole("option")).toHaveText([
    /^Claude Code 現在の設定/,
    /^Codex 1 個のモデル/,
    /^GitHub Copilot 使えません: GitHub Copilot CLI（`copilot`）が見つかりません。/,
  ]);
  await expect(
    agentsList.getByRole("option", { name: /^GitHub Copilot/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await aiSearch.fill("codex");
  await aiSearch.press("Enter");
  // その AI で使えるモデルを選ぶ（AI の一覧に Backspace で戻れる）
  const modelSearch = palette.getByRole("combobox", {
    name: "Codex: 候補を検索",
  });
  await expect(modelSearch).toBeFocused();
  await expect(palette.locator("[data-palette-parent]")).toHaveText([
    "デフォルトで使うAI・モデルを設定",
    "Codex",
  ]);
  await modelSearch.press("Backspace");
  await expect(aiSearch).toBeFocused();
  await expect(
    agentsList.getByRole("option", { name: /^Codex/ }),
  ).toHaveAttribute("aria-selected", "true");
  await aiSearch.press("Enter");
  await expect(palette.getByRole("option")).toHaveText(["GPT Test"]);
  await modelSearch.press("Enter");
  // Codex の Fast 対応モデルでは標準 / Fast モードを選ぶサブメニューが開く
  const speedSearch = palette.getByRole("combobox", {
    name: "GPT Test: 候補を検索",
  });
  await expect(speedSearch).toBeFocused();
  await expect(palette.getByRole("option")).toHaveText([
    /^標準/,
    /^Fast モード/,
  ]);
  await speedSearch.press("Enter");
  await expect(palette).toHaveCount(0);
  await expect(notice).toHaveText(
    /デフォルトで使うAI・モデルを「Codex \/ GPT Test」にしました。/,
  );

  // 新しいスレッドは、Codex と GPT Test を初期選択にする
  await openTask(page, "既定のAIで管理");
  await newChat(page);
  await expect(main.getByRole("combobox", { name: "AI" })).toHaveValue("codex");
  await expect(modelButton(main)).toHaveAttribute("data-model", "gpt-test");
  await send(page, "既定の AI で質問");
  await expect(main.getByText("了解: 既定の AI で質問")).toBeVisible();
  await idle(page);
  await expect(main.locator('select[aria-label="AI"]')).toHaveValue("codex");

  // タスク管理スレッドは、次のイベントから既定の AI とモデルで送る（それまでのやり取りは残す）
  await openTask(page, "既定のAIで管理");
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "保留" });
  await expectProgressSaved(page);
  await openManagerThread(page);
  await expect(questions).toHaveCount(2, { timeout: 15_000 });
  await idle(page);
  await expect(questions.nth(0)).toContainText('"after": "in_progress"');
  await expect(questions.nth(1)).toContainText('"after": "on_hold"');
  await expect(main.locator('[data-agent="codex"]')).toHaveText("Codex");
  await expect(modelButton(main)).toHaveAttribute("data-model", "gpt-test");

  // 推奨アクションの自動実行も、既定の AI とモデルで新しいスレッドを始める
  await setStartWorkOnCreate(page, true);
  const dialog = page.getByRole("dialog", { name: "新しいタスク" });
  await page.getByRole("button", { name: "新しいタスク", exact: true }).click();
  await dialog
    .getByRole("textbox", { name: "タスクの名前" })
    .fill("既定のAIで自動実行");
  await dialog
    .getByRole("combobox", { name: "タスクの環境" })
    .selectOption({ label: "新しい環境を作る（起動したディレクトリ）" });
  await dialog.getByRole("button", { name: "作成" }).click();
  await expect(page).toHaveURL(/\/t\/.+/);
  const threads = page.getByRole("region", { name: "最近のスレッド" });
  const started = threads.getByText(
    /^推奨アクション: 既定のAIで自動実行 の残りの作業を洗い出して/,
  );
  await expect(started).toHaveCount(1, { timeout: 10_000 });
  await started.click();
  await expect(page).toHaveURL(/\/c\/.+/);
  await idle(page);
  await expect(main.locator('select[aria-label="AI"]')).toHaveValue("codex");
  await expect(modelButton(main)).toHaveAttribute("data-model", "gpt-test");

  // 再読み込みしても設定を引き継ぐ
  await page.reload();
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("デフォルトで使うAI");
  await expect(command).toContainText("現在: Codex / GPT Test");
  await expect(command).not.toContainText("（初期値）");
  await page.keyboard.press("Escape");

  // 初期値に戻す（後のテストに影響しないよう、ほかの設定も戻す）
  await openAgents();
  await aiSearch.fill("初期値");
  await aiSearch.press("Enter");
  await expect(notice).toContainText(
    "初期値（Claude Code と、最後に選んだモデル）に戻しました",
  );
  await openTask(page, "既定のAIで管理");
  await newChat(page);
  await expect(main.getByRole("combobox", { name: "AI" })).toHaveValue(
    "claude-code",
  );
  await setStartWorkOnCreate(page, false);
  await setTaskEvents(page, false);
});

test("Slack の返信のパーマリンクで関連リンクを検索できる", async ({ page }) => {
  await open(page);
  const name = "配送仕様の相談";
  await createTask(page, name);
  await finishEditing(page);
  await newChat(page);
  await send(
    page,
    "リンクを追加: https://team.slack.com/archives/C0123ABC/p1700000000234567|配送チームの議論",
  );
  await expect(page.getByText("リンクを登録しました。")).toBeVisible();
  await idle(page);
  await page.getByRole("button", { name: "検索", exact: true }).click();
  await page
    .getByRole("searchbox", { name: "検索" })
    .fill(
      "https://org.enterprise.slack.com/archives/C0123ABC/p1700000000234567?thread_ts=1700000000.123456&cid=C0123ABC",
    );
  const hit = page
    .getByRole("navigation", { name: "検索結果" })
    .getByRole("button", { name: new RegExp(name) });
  await expect(hit).toContainText("関連リンクで一致: 配送チームの議論");
  await hit.click();
  await expect(page).toHaveURL(/\/t\//);
});

test("最初の質問が URL で始まるとタイトルの更新を提案し、更新後は隠す（#818）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const recommendations = page.getByRole("region", { name: "推奨アクション" });
  const action = recommendations.getByRole("button", {
    name: "スレッドのタイトルをAIで更新",
    exact: true,
  });
  await send(page, "このページを確認 https://example.com");
  await idle(page);
  await expect(action).toHaveCount(0);

  // 推奨アクションから更新したらタイトルが変わり、提案も消える
  await newChat(page);
  await send(page, "https://example.com 料金を確認");
  await idle(page);
  await send(page, "料金プランの比較");
  await idle(page);
  const row = recommendations.locator("li", {
    hasText: "スレッドのタイトルをAIで更新",
  });
  await expect(row).toBeVisible();
  const label = row.locator("span", {
    hasText: "スレッドのタイトルをAIで更新",
  });
  await expect(label).toHaveCSS("text-align", /^(left|start)$/);
  const [rowBox, labelBox] = await Promise.all([
    row.boundingBox(),
    label.boundingBox(),
  ]);
  expect(rowBox).not.toBeNull();
  expect(labelBox).not.toBeNull();
  // 他の推奨アクションと同じく左揃えで表示される（行の左端 px-3 に近い）
  if (rowBox !== null && labelBox !== null) {
    expect(labelBox.x - rowBox.x).toBeLessThan(24);
  }
  await action.click();
  await expect(page.getByRole("main").locator("header").first()).toContainText(
    "料金プランの比較 の話",
  );
  await expect(action).toHaveCount(0);
  await expect(row).toHaveCount(0);

  // コマンドパレットからタイトルを更新して URL 始まりでなくなった場合も提案を隠す
  await newChat(page);
  await send(page, "https://example.com/docs 仕様を確認");
  await idle(page);
  await send(page, "API 仕様の確認");
  await idle(page);
  await expect(action).toBeVisible();
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  const command = palette.getByRole("option", {
    name: "スレッドのタイトルをAIで更新",
  });
  await page.keyboard.press("ControlOrMeta+K");
  await search.fill("タイトル");
  await expect(command).not.toHaveAttribute("aria-disabled", "true");
  await command.click();
  await expect(palette).toHaveCount(0);
  await expect(page.getByRole("main").locator("header").first()).toContainText(
    "API 仕様の確認 の話",
  );
  await expect(action).toHaveCount(0);
  await expect(row).toHaveCount(0);
});

test("長い回答をスクロールしても最後の質問だけが上端に残る（#831）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  await send(page, "最初の質問");
  await idle(page);
  await send(page, "ゆっくり数えて");
  const questions = page.locator("[data-message-id]:has([data-user-message])");
  await expect(questions).toHaveCount(2);
  const last = questions.last();
  await expect(last).toHaveCSS("position", "sticky");
  await expect(questions.first()).toHaveCSS("position", "static");
  await idle(page);
  const scroll = (bottom: boolean) =>
    last.evaluate((question, bottom) => {
      const pane = question.closest(".overflow-y-auto:not([data-message-id])");
      if (!pane) throw new Error("会話のスクロール領域がありません");
      pane.scrollTop = bottom ? pane.scrollHeight : 0;
      return (
        question.getBoundingClientRect().top - pane.getBoundingClientRect().top
      );
    }, bottom);
  expect(await scroll(true)).toBeCloseTo(0, 0);
  expect(await scroll(false)).toBeGreaterThan(0);
  await send(page, "長い質問です。".repeat(200));
  await idle(page);
  await expect(questions).toHaveCount(3);
  await expect(questions.nth(1)).toHaveCSS("position", "static");
  // 長文は上端に固定せず、内部スクロールなしで全文を通常表示する（#853）
  await expect(last).toHaveCSS("position", "static");
  await expect(last).toHaveCSS("overflow-y", "visible");
});

test("起動時に最後のタスク、スレッド、操作したサイドチャットを復元する（#924）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "復元対象のタスク");
  const task = page.url();
  await page.goto("/");
  await expect(page).toHaveURL(task);
  await newChat(page);
  await send(page, "秋の計画を確認");
  await idle(page);
  const root = page.url();
  await page.goto("/");
  await expect(page).toHaveURL(root);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await expect(main.getByText("了解: 秋の計画を確認")).toBeVisible();
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("対象の日程");
  await input.press("Enter");
  await expect(
    side
      .locator("[data-assistant-message]")
      .filter({ hasText: "対象の日程" })
      .last(),
  ).toBeVisible();
  await main
    .locator("[data-assistant-message]")
    .getByText("了解: 秋の計画を確認", { exact: true })
    .click();
  const saved = () =>
    page.evaluate(() => localStorage.getItem("monet.lastView"));
  await expect.poll(saved).toBe(new URL(root).pathname);
  await side
    .locator("[data-assistant-message]")
    .filter({ hasText: "対象の日程" })
    .last()
    .click();
  await expect.poll(saved).not.toBe(new URL(root).pathname);
  await page.goto("/");
  await expect(
    main
      .locator("[data-assistant-message]")
      .filter({ hasText: "対象の日程" })
      .last(),
  ).toBeVisible();
  await page.goto(task);
  await expect(
    page.getByRole("heading", { name: "復元対象のタスク" }),
  ).toBeVisible();
  await page.evaluate(() =>
    localStorage.setItem("monet.lastView", "/c/missing"),
  );
  await page.goto("/");
  await expect.poll(saved).toBeNull();
  await expect(page).toHaveURL(/\/$/);
});

test("分岐グラフ・タスク一覧を共通の左ペインヘッダーで切り替える（#947・#1057）", async ({
  page,
}) => {
  await open(page);
  const sidebar = page.getByRole("complementary", { name: "サイドバー" });
  const header = sidebar.locator("[data-sidebar-view-header]");
  const group = header.getByRole("group", { name: "左ペインの表示" });
  const tasks = group.getByRole("button", { name: "タスク一覧に切り替え" });
  const graph = group.getByRole("button", {
    name: "分岐・経路グラフに切り替え",
  });
  const settings = header.getByRole("button", { name: "設定", exact: true });
  await expect(tasks).toHaveAttribute("aria-pressed", "true");
  await expect(graph).toBeDisabled();
  await expect(group.getByRole("button")).toHaveCount(2);
  await newChat(page);
  const url = page.url();
  await expect(graph).toBeEnabled();
  const handle = page.getByRole("separator", { name: "サイドバーの幅" });
  await handle.focus();
  await page.keyboard.press("Home");
  await expect(handle).toHaveAttribute("aria-valuenow", "232");

  const assertHeader = async (active: Locator) => {
    await expect(active).toHaveAttribute("aria-pressed", "true");
    await expect(group.getByRole("button", { pressed: true })).toHaveCount(1);
    const boxes = await Promise.all(
      [tasks, graph, settings, header].map((item) => item.boundingBox()),
    );
    const [a, b, c, h] = boxes;
    if (!a || !b || !c || !h) throw new Error("左ペインのボタンが見えない");
    expect(a.x + a.width).toBeLessThanOrEqual(b.x);
    expect(b.x + b.width).toBeLessThanOrEqual(c.x);
    expect(c.x + c.width).toBeLessThanOrEqual(h.x + h.width);
    expect(h.x + h.width - c.x - c.width).toBeLessThanOrEqual(10);
    expect(a.y).toBe(b.y);
    const visibleButtons = header.getByRole("button");
    const visibleBoxes = await Promise.all(
      (await visibleButtons.all()).map((item) => item.boundingBox()),
    );
    expect(
      visibleBoxes.every(
        (box) =>
          box !== null && box.x >= h.x && box.x + box.width <= h.x + h.width,
      ),
    ).toBe(true);
    await settings.click();
    await expect(header.getByRole("menu", { name: "設定" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(settings).toBeFocused();
  };
  await assertHeader(tasks);
  const searchButton = header.getByRole("button", { name: "検索" });
  await searchButton.click();
  const search = sidebar.getByRole("searchbox", { name: "検索" });
  await search.fill("検索状態を維持");
  await graph.focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-sidebar-path-graph]")).toBeVisible();
  await expect(page).toHaveURL(url);
  await assertHeader(graph);
  await tasks.click();
  await expect(page).toHaveURL(url);
  await assertHeader(tasks);
  await expect(search).toHaveValue("検索状態を維持");
  await search.press("Escape");
  await expect(
    sidebar.getByRole("navigation", { name: "スレッド一覧" }),
  ).toBeVisible();
});
test("ノートの別名はアイコンから編集でき、閉じても自動保存される", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "用語集");
  await openWiki(page, "用語集");
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("新しいノート").click();
  const aliases = page.getByRole("textbox", { name: "別名（カンマ区切り）" });
  const title = page.getByRole("textbox", { name: "ノートのタイトル" });
  await title.fill("サービスレベル目標");
  await aliases.fill("SLO");
  await page
    .getByRole("textbox", { name: "本文（Markdown）" })
    .fill("サービスが満たすべき信頼性の目標値。");
  await button("保存").click();
  await button("編集").click();
  await expect(aliases).toBeHidden();
  const before = await title.boundingBox();
  await button("別名を編集").click();
  await expect(aliases).toHaveValue("SLO");
  expect(await title.boundingBox()).toEqual(before);
  await aliases.fill("SLO, Service Level Objective");
  await aliases.press("Escape");
  await expect(aliases).toBeHidden();
  await expect(page.getByRole("status", { name: "保存済み" })).toBeVisible();
  await page.reload();
  await button("編集").click();
  await expect(aliases).toBeHidden();
  await button("別名を編集").click();
  await expect(aliases).toHaveValue("SLO, Service Level Objective");
  await aliases.fill("");
  await button("別名を編集").click();
  await button("閲覧").click();
  await button("編集").click();
  await button("別名を編集").click();
  await expect(aliases).toHaveValue("");
});

test("選択中のタスク・スレッドだけをフィルタ外でも一時表示する（#1052）", async ({
  page,
}, testInfo) => {
  await open(page);
  const matching = "1052対象タスク";
  const excluded = "1052フィルタ外タスク";
  await createTask(page, matching);
  const matchingUrl = page.url();
  await page
    .getByRole("combobox", { name: "状態", exact: true })
    .selectOption({ label: "進行中" });
  await expectProgressSaved(page);
  await finishEditing(page);
  await createTask(page, excluded);
  const excludedUrl = page.url();
  await finishEditing(page);
  await newChat(page);
  await send(page, "1052開くスレッド");
  await idle(page);
  const chatUrl = page.url();
  await openTask(page, excluded);
  await newChat(page);
  await send(page, "1052兄弟スレッド");
  await idle(page);

  await openTaskList(page);
  const filter = page.getByRole("dialog", { name: "絞り込み" });
  await openFilterForm(page);
  await addFilterRule(filter, "タスクの進捗", "進行中");
  await page.keyboard.press("Escape");
  await expect(taskRow(page, matching)).toBeVisible();
  await expect(taskRow(page, excluded)).toHaveCount(0);
  const before = await storedFilter(page);
  const tree = sidebarTree(page);
  const selectedThread = tree.getByRole("button", { name: "1052開くスレッド" });

  // フィルタ外のタスクへのリンクを開いても、兄弟スレッドは表示しない。
  await page.goto(excludedUrl);
  await expect(taskRow(page, excluded)).toBeVisible();
  await expect(taskItem(page, excluded)).toHaveAttribute(
    "data-filter-selection-exception",
    "true",
  );
  await expect(tree.getByText("1052兄弟スレッド", { exact: true })).toHaveCount(
    0,
  );
  // フィルタ適用後に初めてスレッドを開く場合も表示。
  await page.goto(chatUrl);
  await expect(selectedThread).toBeVisible();
  await expect(taskRow(page, excluded)).toBeVisible();
  await expect(tree.getByText("1052兄弟スレッド", { exact: true })).toHaveCount(
    0,
  );
  await testInfo.attach("フィルタ外の選択中スレッド", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  expect(await storedFilter(page)).toEqual(before);

  // フィルタ変更・まとめ方変更でも表示し、選択を移すと元の結果に戻る。
  await setGrouping(page, "タグごと");
  await expect(selectedThread).toBeVisible();
  await page.goto(matchingUrl);
  await expect(taskRow(page, matching)).toBeVisible();
  await expect(taskRow(page, excluded)).toHaveCount(0);
  await expect(tree.getByText("1052開くスレッド", { exact: true })).toHaveCount(
    0,
  );

  // アーカイブ済みのタスクとスレッドも明示的にリンクから開いた間だけ表示。
  const excludedId = new URL(excludedUrl).pathname.split("/").at(-1);
  const archivedChatId = new URL(chatUrl).pathname.split("/").at(-1);
  for (const [route, id] of [
    ["tasks/setArchived", excludedId],
    ["chats/setArchived", archivedChatId],
  ]) {
    const response = await page.request.post(`/orpc/${route}`, {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { id, archived: true } },
    });
    expect(response.ok()).toBe(true);
  }
  await page.goto(chatUrl);
  await expect(taskRow(page, excluded)).toBeVisible();
  await expect(selectedThread).toBeVisible();
  await expect(tree.getByText("1052兄弟スレッド", { exact: true })).toHaveCount(
    0,
  );
  await page.goto(matchingUrl);
  await expect(taskRow(page, excluded)).toHaveCount(0);
});

test("メインのチャットでも複数の引用と質問を一括送信できる（#1097）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const batch = main.getByRole("group", { name: "引用と質問" });
  await send(page, "回答Aと回答B");
  await idle(page);
  const answer = main.locator("[data-assistant-message]").last();
  const count = await main.locator("[data-user-message]").count();
  await selectAnswerText(answer, "回答A");
  await askSelectionIn(main, "この会話で続ける");
  await expect(input).toBeFocused();
  await input.fill("質問A");
  await selectAnswerText(answer, "回答B");
  await askSelectionIn(main, "この会話で続ける");
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "質問A",
  );
  const second = batch.getByRole("textbox", { name: "質問 2" });
  await expect(second).toBeFocused();
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeDisabled();
  await second.fill("質問B");
  await expect(main.locator("[data-user-message]")).toHaveCount(count);
  await second.press("Enter");
  await expect(main.locator("[data-user-message]")).toHaveCount(count + 1);
  await expect(main.locator("[data-user-message]").last()).toContainText(
    "質問A",
  );
  await expect(main.locator("[data-user-message]").last()).toContainText(
    "質問B",
  );
  await expect(batch).toHaveCount(0);
  await idle(page);
});

test("メインから新しいサイドチャットへ複数引用を追加して一括送信する（#1097）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const batch = side.getByRole("group", { name: "引用と質問" });
  await send(page, "回答Aと回答B");
  await idle(page);
  const answer = main.locator("[data-assistant-message]").last();
  await selectAnswerText(answer, "回答A");
  await askSelectionIn(main, "サイドチャットで質問");
  await side
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill("分岐質問A");
  await selectAnswerText(answer, "回答B");
  await askSelectionIn(main, "サイドチャットで質問");
  await expect(side).toHaveCount(1);
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "分岐質問A",
  );
  const second = batch.getByRole("textbox", { name: "質問 2" });
  await second.fill("分岐質問B");
  await second.press("Enter");
  await expect(side.locator("[data-user-message]").last()).toContainText(
    "分岐質問A",
  );
  await expect(side.locator("[data-user-message]").last()).toContainText(
    "分岐質問B",
  );
  await expect(batch).toHaveCount(0);
});

test("サイドチャットで複数の引用と質問を編集・保持して一度に送る（#1066）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const sendButton = side.getByRole("button", { name: "送信", exact: true });
  const answers = side.locator("[data-assistant-message]");
  const batch = side.getByRole("group", { name: "引用と質問" });
  const select = async (answer: Locator, text: string) => {
    await answer.scrollIntoViewIfNeeded();
    await answer.evaluate((element, needle) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (
        let node = walker.nextNode();
        node !== null;
        node = walker.nextNode()
      ) {
        const index = node.textContent?.indexOf(needle) ?? -1;
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + needle.length);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        return;
      }
      throw new Error(`not found: ${needle}`);
    }, text);
    await askSelectionIn(side, "このサイドチャットで続ける");
  };

  await send(page, "引用一括の起点");
  await idle(page);
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("先の回答Cについて");
  await sideInput.press("Enter");
  await expect(sendButton).toBeVisible();
  await sideInput.fill("後の回答Aと回答Bについて");
  await sideInput.press("Enter");
  await expect(answers.last()).toContainText("後の回答Aと回答Bについて");
  await expect(sendButton).toBeVisible();
  const userCount = await side.locator("[data-user-message]").count();

  await select(answers.last(), "回答A");
  await expect(sideInput).toBeFocused();
  await sideInput.fill("質問A");
  await select(answers.last(), "回答B");
  const second = batch.getByRole("textbox", { name: "質問 2" });
  await expect(second).toBeFocused();
  await expect(sendButton).toBeDisabled();
  await expect(batch.getByRole("status")).toContainText("すべての引用に質問");
  await second.fill("質問B");
  await side
    .getByRole("button", { name: /^回答を開く/ })
    .last()
    .click();
  await select(
    answers.filter({ hasText: "先の回答Cについて" }).first(),
    "回答C",
  );
  await batch.getByRole("textbox", { name: "質問 3" }).fill("質問C");
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "質問A",
  );
  await batch.getByRole("textbox", { name: "質問 1" }).fill("質問A（編集）");
  await batch.getByRole("button", { name: "引用 2 を外す" }).click();
  await expect(batch.getByRole("textbox", { name: "質問 2" })).toHaveValue(
    "質問C",
  );
  await expect(side.locator("[data-user-message]")).toHaveCount(userCount);

  // 別の会話に分岐する入力欄へ切り替えてもペアは送信されない。取消で戻る。
  await selectAnswerParagraph(answers.last());
  await askSelectionIn(side, "別の会話に分岐して質問");
  await expect(batch.getByRole("textbox")).toHaveCount(1);
  await expect(sideInput).toBeFocused();
  await side.getByRole("button", { name: "引用を外す" }).click();
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "質問A（編集）",
  );
  await expect(side.locator("[data-user-message]")).toHaveCount(userCount);

  // 画面を閉じて開き直しても引用と個別質問が戻る
  await side.getByRole("button", { name: "サイドチャットを閉じる" }).click();
  await expect(side).toHaveCount(0);
  await branchMenu(page).openSide("先の回答Cについて");
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "質問A（編集）",
  );
  await expect(batch.getByRole("textbox", { name: "質問 2" })).toHaveValue(
    "質問C",
  );
  await expect(batch.locator("summary").first()).toContainText("回答A");
  await expect(batch.locator("summary").last()).toContainText("回答C");
  await batch.locator("summary").first().click();
  await expect(batch.locator("blockquote").first()).toBeVisible();
  if (process.env.MONET_1066_CAPTURE === "1")
    await page.screenshot({ path: "/tmp/monet-1066-batch.png" });

  // 最初の送信で通信が失敗したら下書きを維持し、再送で一件だけ送る
  let sent = 0;
  await page.route("**/orpc/chat/send", async (route) => {
    sent += 1;
    if (sent === 1) await route.abort("failed");
    else await route.continue();
  });
  await sendButton.click();
  await expect(batch.getByRole("alert")).toBeVisible();
  await expect(batch.getByRole("textbox", { name: "質問 1" })).toHaveValue(
    "質問A（編集）",
  );
  await expect(side.locator("[data-user-message]")).toHaveCount(userCount);
  await sendButton.click();
  await expect(batch).toHaveCount(0);
  await expect(sendButton).toBeVisible();
  await expect(side.locator("[data-user-message]")).toHaveCount(userCount + 1);
  const message = side.locator("[data-user-message]").last();
  await expect(message.locator("blockquote")).toHaveText(["回答A", "回答C"]);
  await expect(message.getByText("引用 1", { exact: true })).toBeVisible();
  await expect(message.getByText("引用 2", { exact: true })).toBeVisible();
  await expect(message.locator("[data-user-message-body]")).toContainText(
    "【引用 1 への質問】",
  );
  await expect(message.locator("[data-user-message-body]")).toContainText(
    "質問C",
  );
  expect(sent).toBe(2);
});

test("生成中のサイドチャットでは引用ペアを一件だけ予約し、取消できる（#1066）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const sendButton = side.getByRole("button", { name: "送信", exact: true });
  const batch = side.getByRole("group", { name: "引用と質問" });
  await send(page, "予約一括の起点");
  await idle(page);
  await selectLastAnswerParagraph(page);
  await askSelectionIn(main);
  await sideInput.fill("予約の引用元");
  await sideInput.press("Enter");
  await expect(sendButton).toBeVisible();
  const previous = side.locator("[data-assistant-message]").last();
  await expect(previous).toContainText("予約の引用元");

  // 承認が必要な操作で生成を止めておく（通常の回答中の送信と同じ予約経路）。
  await sideInput.fill("承認が必要な操作をして");
  await sideInput.press("Enter");
  const approval = side.getByRole("region", { name: "ツール実行の承認" });
  await expect(approval).toBeVisible();
  const old = side.getByRole("button", { name: /^回答を開く/ }).first();
  if (await old.isVisible()) await old.click();
  const source = side
    .locator("[data-assistant-message]")
    .filter({ hasText: "予約の引用元" })
    .first();
  await selectAnswerParagraph(source);
  await askSelectionIn(side, "このサイドチャットで続ける");
  await sideInput.fill("予約質問A");
  await selectAnswerParagraph(source);
  await askSelectionIn(side, "このサイドチャットで続ける");
  const second = batch.getByRole("textbox", { name: "質問 2" });
  await second.fill("予約質問B");
  await second.press("Enter");
  const panel = side.getByRole("region", { name: "予約したメッセージ" });
  await expect(panel).toContainText("予約 1 件");
  await expect(panel).toContainText("予約質問A");
  await expect(panel).toContainText("予約質問B");
  await expect(batch).toHaveCount(0);
  await panel.getByRole("button", { name: "予約を取り消す" }).click();
  await expect(panel).toHaveCount(0);
  await approval.getByRole("button", { name: "許可", exact: true }).click();
  await expect(sendButton).toBeVisible();
  await expect(
    side.locator("[data-user-message]").filter({ hasText: "予約質問" }),
  ).toHaveCount(0);
});

test("ノート質問の画像と本文を閉じても再読込しても保持し、他ノートの下書きと分ける（#1102）", async ({
  page,
}) => {
  await open(page);
  await createTask(page, "下書きのスコープ");
  await openWiki(page, "下書きのスコープ");
  const makeNote = async (title: string) => {
    await page.getByRole("button", { name: "新しいノート" }).click();
    await page.getByRole("textbox", { name: "ノートのタイトル" }).fill(title);
    await page
      .getByRole("textbox", { name: "本文（Markdown）" })
      .fill("資料の本文。");
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    return page.url();
  };
  const a = await makeNote("ノートA");
  const b = await makeNote("ノートB");
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  const images = side.getByRole("list", { name: "添付する画像" });
  const close = side.getByRole("button", { name: "サイドチャットを閉じる" });
  await page.goto(a);
  await askNoteNew(page);
  await input.fill("Aだけの質問");
  await side
    .getByTestId("image-input")
    .setInputFiles(
      path.join(import.meta.dirname, "..", "fixtures", "images", "red-7.png"),
    );
  await expect(images.getByRole("img")).toHaveCount(1);
  await close.click();
  await askNoteNew(page);
  await expect(input).toHaveValue("Aだけの質問");
  await expect(images.getByRole("img")).toHaveCount(1);
  await page.goto(b);
  await askNoteNew(page);
  await expect(input).toHaveValue("");
  await expect(images).toHaveCount(0);
  await input.fill("Bだけの質問");
  await page.goto(a);
  await askNoteNew(page);
  await expect(input).toHaveValue("Aだけの質問");
  await expect(images.getByRole("img")).toHaveCount(1);
  await side.getByRole("button", { name: "下書きを破棄", exact: true }).click();
  await side.getByRole("button", { name: "破棄する", exact: true }).click();
  await expect(input).toHaveValue("");
  await expect(images).toHaveCount(0);
  await page.goto(b);
  await askNoteNew(page);
  await expect(input).toHaveValue("Bだけの質問");
});

test("メインチャットは画像付き下書きを再読込してから送信できる（#1102）", async ({
  page,
}) => {
  await open(page);
  await newChat(page);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const images = main.getByRole("list", { name: "添付する画像" });
  await input.fill("画像について質問");
  await main
    .getByTestId("image-input")
    .setInputFiles(
      path.join(import.meta.dirname, "..", "fixtures", "images", "red-7.png"),
    );
  await expect(images.getByRole("img")).toHaveCount(1);
  await page.reload();
  await openComposer(page);
  await expect(input).toHaveValue("画像について質問");
  await expect(images.getByRole("img")).toHaveCount(1);
  await input.press("Enter");
  await expect(main.locator("[data-user-message]")).toContainText(
    "画像について質問",
  );
  await expect(images).toHaveCount(0);
});
