import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const openNewUnassignedThread = async (page: Page) => {
  const before = page.url();
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const row = tree.locator("li[data-unassigned] > div.group");
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole("button", { name: /に新しいスレッド$/ }).click();
  await expect(page).not.toHaveURL(before);
  await expect(page).toHaveURL(/\/c\/.+/);
};

test.describe("スラッシュコマンド補完（#404）", () => {
  test("先頭 / で補完候補を絞り込み、キーボード・クリック・Esc・IME・エージェント切替・サイドチャットで正しく動作する", async ({
    page,
  }) => {
    await open(page);
    await openNewUnassignedThread(page);

    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await expect(input).toBeVisible();

    const listbox = page.getByRole("listbox", {
      name: "スラッシュコマンドの候補",
    });

    // 先頭に / を入力すると選択中（Claude Code）のコマンド候補が出る
    await input.fill("/");
    await expect(listbox).toBeVisible();
    await expect(listbox.getByRole("option")).toHaveCount(4);
    await expect(
      listbox.getByRole("option", { name: /\/compact/ }),
    ).toBeVisible();
    await expect(listbox.getByRole("option", { name: /\/goal/ })).toBeVisible();
    await expect(
      listbox.getByRole("option", { name: /\/review/ }),
    ).toBeVisible();

    // 文字を追加すると候補が絞り込まれる
    await input.fill("/rev");
    await expect(listbox.getByRole("option")).toHaveCount(1);
    await expect(
      listbox.getByRole("option", { name: /\/review/ }),
    ).toHaveAttribute("aria-selected", "true");

    // IME 変換中の Enter は補完も送信もしない
    await input.evaluate((el) => {
      el.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          isComposing: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    await expect(input).toHaveValue("/rev");
    await expect(listbox).toBeVisible();

    // Enter で補完されるが、そのまま送信はされない
    await input.press("Enter");
    await expect(input).toHaveValue("/review ");
    await expect(listbox).toBeHidden();
    await expect(page.getByText("了解:")).toHaveCount(0);

    // 続けて矢印キー・Tab 補完を確認
    await input.fill("/");
    await expect(listbox).toBeVisible();
    await input.press("ArrowDown");
    await expect(
      listbox.getByRole("option", { name: /\/goal/ }),
    ).toHaveAttribute("aria-selected", "true");
    await input.press("Tab");
    await expect(input).toHaveValue("/goal ");
    await expect(listbox).toBeHidden();

    // クリックでも補完され、送信はされない
    await input.fill("/");
    await expect(listbox).toBeVisible();
    await listbox.getByRole("option", { name: /\/compact/ }).click();
    await expect(input).toHaveValue("/compact ");
    await expect(listbox).toBeHidden();

    // Esc で候補ポップアップを閉じられる
    await input.fill("/re");
    await expect(listbox).toBeVisible();
    await input.press("Escape");
    await expect(listbox).toBeHidden();
    await expect(input).toHaveValue("/re");

    // 文中の / では補完が開かない
    await input.fill("この内容について /review してください");
    await expect(listbox).toBeHidden();

    // AI エージェントを Codex に切り替えると補完候補が出なくなり、通常入力できる
    const agentSelect = page.getByRole("combobox", { name: "AI" });
    await input.fill("");
    await agentSelect.selectOption("codex");
    await expect(agentSelect).toHaveValue("codex");
    await expect(agentSelect).toBeEnabled();
    await expect(input).toHaveAttribute("aria-busy", "false");
    await input.fill("/");
    await expect(listbox).toBeHidden();

    // Copilot 向けのコマンド取得エンドポイントもエージェント別の候補を返す
    const copilotRes = await page.request.post("/orpc/system/commands", {
      headers: { Authorization: `Bearer ${TOKEN}` },
      data: { json: { agent: "copilot" } },
    });
    expect(copilotRes.ok()).toBe(true);
    expect((await copilotRes.json()).json).toEqual([
      {
        name: "explain",
        description: "Copilot でコードの意図を説明する",
      },
    ]);

    // Claude Code に戻すと再び Claude Code の候補が表示され、補完後に Enter で送信できる
    await input.fill("");
    await agentSelect.selectOption("claude-code");
    await expect(agentSelect).toHaveValue("claude-code");
    await expect(agentSelect).toBeEnabled();
    await input.fill("/rev");
    await expect(listbox).toBeVisible();
    await expect(
      listbox.getByRole("option", { name: /\/review/ }),
    ).toBeVisible();
    await input.press("Enter");
    await expect(input).toHaveValue("/review ");
    await input.pressSequentially("対象ファイル");
    await input.press("Enter");
    await expect(page.getByText("了解: /review 対象ファイル")).toBeVisible();

    // 回答テキストを選んでサイドチャットを開き、サイドチャットでも先頭 / で補完できる
    const answerText = page.getByText("了解: /review 対象ファイル");
    await answerText.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
    const askButton = page.getByRole("button", { name: "質問", exact: true });
    await expect(askButton).toBeVisible();
    await askButton.click();
    await page.getByRole("menuitem", { name: "サイドチャットで質問" }).click();

    const sideInput = page.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await expect(sideInput).toBeVisible();
    await sideInput.fill("/");
    const sideListbox = page
      .getByRole("complementary", { name: "サイドチャット" })
      .getByRole("listbox", { name: "スラッシュコマンドの候補" });
    await expect(sideListbox).toBeVisible();
    await sideListbox.getByRole("option", { name: /\/compact/ }).click();
    await expect(sideInput).toHaveValue("/compact ");
    await expect(sideListbox).toBeHidden();
  });

  test("作業環境の異なるタスクではその環境のスキルが候補に含まれ、Esc で入力欄自体は閉じない", async ({
    page,
  }) => {
    await open(page);
    const customDir = mkdtempSync(path.join(tmpdir(), "monet-slash-env-"));
    try {
      const envName = `slash-env-${Date.now()}`;
      const envRes = await page.request.post("/orpc/environments/create", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: { name: envName, directories: [customDir] } },
      });
      expect(envRes.ok()).toBe(true);
      const { json: env } = await envRes.json();

      const taskTitle = `slash-task-${Date.now()}`;
      const taskRes = await page.request.post("/orpc/tasks/create", {
        headers: { Authorization: `Bearer ${TOKEN}` },
        data: { json: { name: taskTitle, environmentId: env.id } },
      });
      expect(taskRes.ok()).toBe(true);
      const { json: task } = await taskRes.json();

      await page.goto(`/t/${task.id}`);
      // 左の一覧にも、タイトルの無い会話が同じ名前で出ることがある
      await page
        .getByRole("main")
        .getByRole("button", { name: "新しいスレッド" })
        .click();

      const composerSection = page.getByRole("region", {
        name: "新しいスレッドの最初の質問",
      });
      const input = composerSection.getByRole("textbox", {
        name: "最初の質問",
      });
      await expect(input).toBeVisible();

      const listbox = composerSection.getByRole("listbox", {
        name: "スラッシュコマンドの候補",
      });
      await input.fill("/env");
      await expect(listbox).toBeVisible();
      await expect(
        listbox.getByRole("option", { name: /\/env-skill/ }),
      ).toBeVisible();

      // Esc は候補ポップアップだけを閉じ、新しいスレッドの入力欄自体は閉じない
      await input.press("Escape");
      await expect(listbox).toBeHidden();
      await expect(input).toBeVisible();
      await expect(input).toHaveValue("/env");
    } finally {
      rmSync(customDir, { recursive: true, force: true });
    }
  });
});

test("コマンド一覧の応答が遅い間も / 入力と Esc を失わず、応答後に補完できる（#1072）", async ({
  page,
}, testInfo) => {
  await open(page);
  const task = await page.request.post("/orpc/tasks/create", {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json: { name: "コマンド取得待ち" } },
  });
  expect(task.ok()).toBe(true);
  const { json } = await task.json();
  // 応答時刻を sleep ではなく、実際の入力と検証まで保留する。
  const requested = Promise.withResolvers<void>();
  const gate = Promise.withResolvers<void>();
  await page.route("**/orpc/system/commands", async (route) => {
    requested.resolve();
    await gate.promise;
    await route.continue();
  });
  await page.goto(`/t/${json.id}`);
  // 左の一覧にも、タイトルの無い会話が同じ名前で出ることがある
  await page
    .getByRole("main")
    .getByRole("button", { name: "新しいスレッド", exact: true })
    .click();
  const composer = page.getByRole("region", {
    name: "新しいスレッドの最初の質問",
  });
  const input = composer.getByRole("textbox", { name: "最初の質問" });
  const listbox = composer.getByRole("listbox", {
    name: "スラッシュコマンドの候補",
  });
  try {
    await requested.promise;
    await input.fill("/rev");
    await expect(listbox).toBeVisible();
    await expect(listbox).toHaveAttribute("aria-busy", "true");
    await expect(listbox).toContainText("コマンド候補を読み込み中");
    await expect(listbox.getByRole("option")).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("slash-commands-loading.png"),
    });
    await input.press("Enter");
    await expect(input).toHaveValue("/rev");
    await expect(composer).toBeVisible();
    await input.press("Escape");
    await expect(listbox).toBeHidden();
    await expect(input).toBeVisible();
    await expect(input).toHaveValue("/rev");
    // 同じ取得待ち中に別の入力をしても、その最新の入力を使って候補を絞り込む。
    await input.fill("/go");
    await expect(listbox).toHaveAttribute("aria-busy", "true");
  } finally {
    gate.resolve();
  }
  await expect(listbox).toHaveAttribute("aria-busy", "false");
  await expect(listbox.getByRole("option")).toHaveCount(1);
  await expect(listbox.getByRole("option", { name: /\/goal/ })).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("/goal ");
  await expect(composer).toBeVisible();
  await expect(listbox).toBeHidden();
});
