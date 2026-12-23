import { expect, test } from "./fixtures.ts";

test("キャッシュの警告を確認し、話の途中で AI を切り替えて会話を続ける（#679）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const send = async (question: string) => {
    await input.fill(question);
    await input.press("Enter");
  };
  await expect(agent).toHaveValue("claude-code");
  await send("合言葉は青い灯台です");
  await expect(main.getByText("了解: 合言葉は青い灯台です")).toBeVisible();
  await expect(agent).toBeEnabled();
  const timer = main.getByTestId("prompt-cache");
  await expect(timer).toHaveAttribute("title", /TTL 1 時間/);
  await agent.selectOption("codex");
  const dialog = page.getByRole("dialog", { name: "Codex に切り替える" });
  await expect(dialog).toContainText(/キャッシュの残りは約 \d+ 分です/);
  await expect(dialog).toContainText("キャッシュなしで読み込む");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await expect(agent).toHaveValue("claude-code");
  await expect(main.getByText("Codex に切り替えました")).toHaveCount(0);

  await agent.selectOption("codex");
  await dialog.getByRole("button", { name: "切り替える", exact: true }).click();
  await expect(main.getByText("Codex に切り替えました")).toBeVisible();
  await expect(agent).toHaveValue("codex");
  await expect(timer).toHaveCount(0);
  await send("引き継いだ合言葉を確認");
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。"),
  ).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.reload();
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(agent).toHaveValue("codex");
  await expect(main.getByText("Codex に切り替えました")).toBeVisible();
  await send("同じセッションを確認");
  await expect(main.getByText("前のセッションを再開しました。")).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.clock.setFixedTime(new Date(Date.now() + 2 * 60 * 60 * 1000));
  await agent.selectOption("claude-code");
  await expect(
    page.getByRole("dialog", { name: "Claude Code に切り替える" }),
  ).toHaveCount(0);
  await expect(main.getByText("Claude Code に切り替えました")).toBeVisible();
  await send("引き継いだ合言葉を確認");
  await expect(
    main.getByText("新しいセッションに青い灯台を引き継ぎました。").last(),
  ).toBeVisible();
  await expect(agent).toHaveValue("claude-code");
});

test("ノートからの初回質問は選んだAIの会話を作る（#872）", async ({ page }) => {
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post("/orpc/" + path, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const task = await post("tasks/create", { name: "ノートのAI選択" });
  const note = await post("wiki/create", {
    taskId: task.id,
    title: "参照先",
    aliases: [],
    body: "手順の確認",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("手順は？");
  const agent = side.getByRole("combobox", { name: "AI", exact: true });
  await agent.selectOption("codex");
  await expect(side.getByTestId("rate-limit")).toHaveAttribute(
    "data-rate-limit-agent",
    "codex",
  );
  await expect(input).toHaveValue("手順は？");
  await expect(side).toContainText("参照先");
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").first()).toBeVisible();
  await expect(agent).toHaveValue("codex");
  const chats = await post("wiki/chats", { taskId: task.id, pageId: note.id });
  expect(chats[0].agent).toBe("codex");
});

test("Codex の入力欄とコマンドパレットで Fast モードをオン・オフできる", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const fastSwitch = main.getByRole("switch", { name: "Fast モード" });

  // Claude Code の既定モデルは未対応なので Fast モードの切り替えを出さない
  await expect(agent).toHaveValue("claude-code");
  await expect(fastSwitch).toHaveCount(0);

  // Codex に切り替えると Fast モード（初期オフ）が出る
  await agent.selectOption("codex");
  await expect(fastSwitch).toBeVisible();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "false");

  // Fast モードをオンにして送信し、リロード後もオンを保つ
  await fastSwitch.click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "true");
  await input.fill("Fast で送信");
  await input.press("Enter");
  await expect(main.getByText("了解: Fast で送信")).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.reload();
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "true");

  // セッション詳細にも Fast が表示される
  await page
    .getByRole("button", { name: "セッション詳細", exact: true })
    .click();
  const details = page.getByRole("complementary", { name: "セッション詳細" });
  await expect(details).toContainText("gpt-test（Fast）");
  await details.getByRole("button", { name: "セッション詳細を閉じる" }).click();

  // オフに戻して送信するとオフが保存される
  await fastSwitch.click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "false");
  await input.fill("標準で送信");
  await input.press("Enter");
  await expect(main.getByText("了解: 標準で送信")).toBeVisible();
  await expect(agent).toBeEnabled();

  await page.reload();
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "false");

  // コマンドパレットで既定を Codex + Fast モードに設定すると新規スレッドで初期オンになる
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  await page.keyboard.press("ControlOrMeta+K");
  await expect(palette).toBeVisible();
  await search.fill("デフォルトで使うAI");
  await palette
    .getByRole("option", { name: /^デフォルトで使うAI・モデルを設定/ })
    .click();
  const aiSearch = palette.getByRole("combobox", {
    name: "デフォルトで使うAI・モデルを設定: 候補を検索",
  });
  await aiSearch.fill("codex");
  await aiSearch.press("Enter");
  await palette.getByRole("option", { name: /^GPT Test/ }).click();
  await palette.getByRole("option", { name: /^Fast モード/ }).click();
  await expect(palette).toHaveCount(0);
  await expect(
    page.getByRole("status").filter({ hasText: "デフォルトで使うAI・モデル" }),
  ).toContainText("Codex / GPT Test（Fast）");

  try {
    await row.hover();
    await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
    await expect(agent).toHaveValue("codex");
    await expect(fastSwitch).toHaveAttribute("aria-checked", "true");
  } finally {
    await page.request.post("/orpc/preferences/clearAgentDefaults", {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json: {} },
    });
  }
});

test("Claude Fastは対応モデルで選択し、送信して再開でき、モデル変更でオフになる（#1037）", async ({
  page,
}) => {
  // 他シナリオのモデル一覧に影響しないよう、対応モデルをこのテストだけに追加する。
  await page.route("**/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    if (body.json.claude.state === "ready") {
      body.json.claude.models.push({
        value: "claude-opus-5-5",
        displayName: "Opus 5.5",
        description: "",
        supportsFastMode: true,
      });
    }
    await route.fulfill({ response, json: body });
  });
  await page.goto("/#token=e2e-token");
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const model = main.getByRole("button", { name: /^モデル:/ });
  const fastSwitch = main.getByRole("switch", { name: "Fast モード" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const agent = main.getByRole("combobox", { name: "AI", exact: true });
  await expect(agent).toBeEnabled();
  await agent.selectOption("claude-code");
  await expect(agent).toHaveValue("claude-code");
  await expect(fastSwitch).toHaveCount(0);
  await model.click();
  await page.getByRole("menuitem", { name: "その他のモデル" }).click();
  await page.getByRole("menuitemradio", { name: "Opus 5.5" }).click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "false");
  await expect(
    main.getByText("Fast は通常枠外の追加クレジットを消費します"),
  ).toHaveCount(0);
  await expect(fastSwitch).toHaveAttribute(
    "title",
    "Claude Fast: 通常利用枠とは別の追加クレジットを消費します",
  );
  await fastSwitch.click();
  const send = async (text: string, fast: boolean) => {
    const request = page.waitForRequest((r) => r.url().includes("/chat/send"));
    await input.fill(text);
    await input.press("Enter");
    expect((await request).postData()).toContain(`"fastMode":${fast}`);
    await expect(
      main.getByText(`了解: ${text}`, { exact: true }),
    ).toBeVisible();
    await expect(input).toBeEnabled();
  };
  await send("Claude Fast で送信", true);
  await expect(main.locator("[data-claude-fast-status]")).toContainText(
    "実際の状態は未確認",
  );
  await page.reload();
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(fastSwitch).toHaveAttribute("aria-checked", "true");
  await fastSwitch.click();
  await send("標準に戻す", false);
  await fastSwitch.click();
  await model.click();
  await page.getByRole("menuitemradio", { name: "Sonnet" }).click();
  await expect(fastSwitch).toHaveCount(0);
  await send("非対応モデル", false);
});
