import { expect, test } from "./fixtures.ts";

// macOS でも実際の Chrome を開かず、テスト用タブへの遷移を確かめる。
test.beforeEach(async ({ page }) => {
  await page.route("**/chat/openGeminiTab", (route) =>
    route.fulfill({ json: { json: null } }),
  );
});

test("質問の本文をコピーして Gemini を開き、失敗時は下書きを残す（#677）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = "https://gemini.google.com/app";
  await context.route(url, (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Gemini</title>" }),
  );
  await page.goto("/#token=e2e-token");
  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const row = tree.locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI" });
  await agent.selectOption({ label: "Gemini（ブラウザ）" });
  const launch = main.getByRole("button", { name: "Gemini で開く" });
  await expect(launch).toBeDisabled();
  await expect(main.getByRole("button", { name: /^モデル: / })).toHaveCount(0);
  const input = main.getByRole("textbox", { name: "メッセージ" });
  const question = "  公開手順を確認して\n  期限も整理して。\n";
  await input.fill(question);
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    launch.click(),
  ]);
  await expect(tab).toHaveURL(url);
  await expect(tab).toHaveTitle("Gemini");
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  await tab.close();
  await page.bringToFront();
  await expect(
    main.getByRole("status").filter({ hasText: "貼り付けて送信" }),
  ).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    question,
  );
  await expect(input).toHaveValue("");
  const link = main.getByRole("link", { name: /Gemini で質問しました/ });
  await expect(link).toHaveAttribute("href", url);
  const thread = tree.getByRole("button", {
    name: "公開手順を確認して 期限も整理して。",
    exact: true,
  });
  await expect(thread).toBeVisible();
  await page.evaluate(() => navigator.clipboard.writeText("上書き"));
  await main.getByText("質問をコピー", { exact: true }).click();
  await expect(main.getByText("コピーしました", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    question,
  );
  const field = main.getByLabel("Gemini の会話の URL");
  await field.fill("https://example.org/app/123");
  await field.press("Enter");
  await expect(
    main.getByText("Gemini の会話の URL を入力してください。"),
  ).toBeVisible();
  await field.fill(`${url}/abc123`);
  await field.press("Enter");
  await expect(link).toHaveAttribute("href", `${url}/abc123`);
  const chatId = new URL(page.url()).pathname.split("/").at(-1);
  const result = await page.request.post("/orpc/chats/get", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { id: chatId } },
  });
  expect(result.ok()).toBe(true);
  expect((await result.json()).json.messages).toMatchObject([
    {
      role: "assistant",
      parts: [
        {
          type: "data-gemini-question",
          data: { question, url: `${url}/abc123` },
        },
      ],
    },
  ]);
  await input.fill(question);

  await page.evaluate(() => {
    const original = window.open;
    window.open = () => {
      window.open = original;
      return null;
    };
  });
  await launch.click();
  await expect(main.getByRole("alert")).toContainText(
    "新しいタブを開けるように",
  );
  await expect(input).toHaveValue(question);

  await page.evaluate(() => {
    const original = navigator.clipboard.writeText;
    navigator.clipboard.writeText = () => {
      navigator.clipboard.writeText = original;
      return Promise.reject(new DOMException("Not allowed", "NotAllowedError"));
    };
  });
  await launch.click();
  await expect(main.getByRole("alert")).toContainText(
    "質問をコピーできませんでした",
  );
  await expect(input).toHaveValue(question);
  await expect(launch).toBeEnabled();

  await agent.selectOption("claude-code");
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await expect(input).toHaveValue(question);
  await page.reload();
  await expect(link).toHaveAttribute("href", `${url}/abc123`);
  await expect(thread).toBeVisible();
});

test("タスク概要の最初の質問も Gemini に引き渡せる（#677）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = "https://gemini.google.com/app";
  await context.route(url, (route) => route.fulfill({ body: "Gemini" }));
  const result = await page.request.post("/orpc/tasks/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name: "公開準備" } },
  });
  expect(result.ok()).toBe(true);
  const { id } = (await result.json()).json;
  await page.goto(`/t/${id}#token=e2e-token`);
  await page
    .getByRole("main")
    .getByRole("button", {
      name: "新しいスレッド",
      exact: true,
    })
    .click();
  const composer = page.getByRole("region", {
    name: "新しいスレッドの最初の質問",
  });
  await composer.getByRole("combobox", { name: "AI" }).selectOption({
    label: "Gemini（ブラウザ）",
  });
  const input = composer.getByRole("textbox", { name: "最初の質問" });
  await input.fill("手順を確認する");
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    input.press("Enter"),
  ]);
  await expect(tab).toHaveURL(url);
  await tab.close();
  await expect(
    page.getByRole("link", { name: /Gemini で質問しました/ }),
  ).toContainText("手順を確認する");
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .getByRole("button", { name: "手順を確認する", exact: true }),
  ).toBeVisible();
});

test("Gemini に HEAD までの全文・要約を渡し、元の AI に戻せる（#766）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = "https://gemini.google.com/app";
  await context.route(url, (route) => route.fulfill({ body: "Gemini" }));
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  const fork = main.getByRole("button", { name: "ここから分岐", exact: true });
  for (const prompt of ["最初の質問", "後の質問"]) {
    await input.fill(prompt);
    await input.press("Enter");
    await expect(
      main.getByText(`了解: ${prompt}`, { exact: true }),
    ).toBeVisible();
    await expect(
      main.getByRole("button", { name: "停止", exact: true }),
    ).toHaveCount(0);
    await fork.last().click();
  }
  await fork.first().click();
  const agent = main.getByRole("combobox", { name: "AI", exact: true });
  await agent.selectOption("gemini-browser");
  await input.fill("別の意見は？");
  await main.getByText("Gemini で開く", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Gemini に渡す内容" });
  await expect(dialog).toContainText("了解: 最初の質問");
  await expect(dialog).not.toContainText("後の質問");
  await dialog.getByLabel("要約", { exact: true }).check();
  await expect(dialog.getByRole("status")).toBeVisible();
  await expect(dialog).toContainText("「最初の質問」を話した");
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    dialog.getByText("コピーして Gemini を開く").click(),
  ]);
  await expect(tab).toHaveURL(url);
  await tab.close();
  await page.bringToFront();
  const text = await page.evaluate(() => navigator.clipboard.readText());
  expect(text).toContain("「最初の質問」を話した");
  expect(text).not.toContain("後の質問");
  expect(text.endsWith("# 今回の質問\n\n別の意見は？")).toBe(true);
  await agent.selectOption("claude-code");
  await expect(input).toHaveValue("");
});

test("「Gemini で質問しました」の項目を削除でき、失敗時は残って案内を出す（#788）", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const url = "https://gemini.google.com/app";
  await context.route(url, (route) => route.fulfill({ body: "Gemini" }));
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const row = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await row.hover();
  await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });

  // まず通常の会話を 1 往復する
  await input.fill("通常メッセージ");
  await input.press("Enter");
  await expect(
    main.getByText("了解: 通常メッセージ", { exact: true }),
  ).toBeVisible();

  // 続けて Gemini で質問し、項目を残す
  const agent = main.getByRole("combobox", { name: "AI", exact: true });
  await agent.selectOption("gemini-browser");
  await input.fill("あとで消す Gemini 質問");
  await main.getByText("Gemini で開く", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Gemini に渡す内容" });
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    dialog.getByText("コピーして Gemini を開く").click(),
  ]);
  await expect(tab).toHaveURL(url);
  await tab.close();
  await page.bringToFront();

  const geminiCard = main
    .locator("article")
    .filter({ hasText: "あとで消す Gemini 質問" });
  await expect(geminiCard).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .getByRole("button", { name: "通常メッセージ", exact: true }),
  ).toBeVisible();

  // 通常メッセージの削除はサーバー側で拒否される
  const chatId = new URL(page.url()).pathname.split("/").at(-1);
  const fetched = await page.request.post("/orpc/chats/get", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { id: chatId } },
  });
  const messages = (await fetched.json()).json.messages as {
    id: string;
    role: string;
  }[];
  const userMessage = messages.find((m) => m.role === "user");
  expect(userMessage).toBeDefined();
  const rejected = await page.request.post("/orpc/chat/deleteGemini", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { chatId, messageId: userMessage?.id } },
  });
  expect(rejected.status()).toBe(400);

  // 削除 API が失敗したときは項目を残し、エラー案内を出す
  await page.route("**/chat/deleteGemini", (route) =>
    route.fulfill({ status: 500, body: "Internal Server Error" }),
  );
  await geminiCard.getByRole("button", { name: "削除", exact: true }).click();
  await expect(geminiCard.getByRole("alert")).toContainText(
    "項目を削除できませんでした",
  );
  await expect(geminiCard).toBeVisible();
  await page.unroute("**/chat/deleteGemini");

  // 正常に削除すると消え、再読み込み後も復活せず通常メッセージは残る
  await geminiCard.getByRole("button", { name: "削除", exact: true }).click();
  await expect(geminiCard).toHaveCount(0);
  await expect(
    main.getByText("了解: 通常メッセージ", { exact: true }),
  ).toBeVisible();
  await page.reload();
  await expect(
    main.getByText("了解: 通常メッセージ", { exact: true }),
  ).toBeVisible();
  await expect(main.getByText("あとで消す Gemini 質問")).toHaveCount(0);
});

test("「Gemini で質問しました」のリンクは既存 Chrome タブがあれば前面に出し、無ければ新しいタブで開く（#791）", async ({
  page,
  context,
}) => {
  const savedUrl = "https://gemini.google.com/app/conv-791";
  const homeUrl = "https://gemini.google.com/app";
  await context.route("https://gemini.google.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Gemini</title>" }),
  );
  let canFocusChromeTab = true;
  await page.route("**/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.canFocusChromeTab = canFocusChromeTab;
    await route.fulfill({ response, json: body });
  });

  const created = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: {} },
  });
  const chatId = (await created.json()).json.id as string;
  // 空スレッド再利用（isBlankChat）に拾われないようタイトルを付ける
  await page.request.post("/orpc/chats/rename", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { id: chatId, title: "Gemini タブフォーカス確認" } },
  });

  const savedRec = await page.request.post("/orpc/chat/recordGemini", {
    headers: { Authorization: "Bearer e2e-token" },
    data: {
      json: {
        chatId,
        question: "URL ありの Gemini 質問",
        content: "URL ありの Gemini 質問",
        key: null,
      },
    },
  });
  const savedMessageId = (await savedRec.json()).json.id as string;
  await page.request.post("/orpc/chat/geminiUrl", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { chatId, messageId: savedMessageId, url: savedUrl } },
  });

  await page.request.post("/orpc/chat/recordGemini", {
    headers: { Authorization: "Bearer e2e-token" },
    data: {
      json: {
        chatId,
        question: "URL なしの Gemini 質問",
        content: "URL なしの Gemini 質問",
        key: null,
      },
    },
  });

  let focusStatus: "focused" | "missing" | "failed" = "focused";
  const focusCalls: string[] = [];
  await page.route("**/chrome/focusGeminiTab", async (route) => {
    focusCalls.push(route.request().postDataJSON().json.url);
    await route.fulfill({ json: { json: focusStatus } });
  });

  await page.goto(`/c/${chatId}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const savedLink = main.getByRole("link", { name: /URL ありの Gemini 質問/ });
  const homeLink = main.getByRole("link", { name: /URL なしの Gemini 質問/ });
  await expect(savedLink).toHaveAttribute("href", savedUrl);
  await expect(homeLink).toHaveAttribute("href", homeUrl);

  // 1. focused のときは既存タブを前面に出し、新しいタブは残さない
  const pagesBefore = context.pages().length;
  await savedLink.click();
  await expect.poll(() => focusCalls.length).toBe(1);
  expect(focusCalls).toEqual([savedUrl]);
  await expect.poll(() => context.pages().length).toBe(pagesBefore);

  // 2. missing のときは新しいタブで保存済み URL を開く
  focusStatus = "missing";
  const [missingTab] = await Promise.all([
    context.waitForEvent("page"),
    savedLink.click(),
  ]);
  await expect(missingTab).toHaveURL(savedUrl);
  await missingTab.close();
  expect(focusCalls).toEqual([savedUrl, savedUrl]);

  // 3. failed のときも新しいタブで保存済み URL を開く
  focusStatus = "failed";
  const [failedTab] = await Promise.all([
    context.waitForEvent("page"),
    savedLink.click(),
  ]);
  await expect(failedTab).toHaveURL(savedUrl);
  await failedTab.close();
  expect(focusCalls).toEqual([savedUrl, savedUrl, savedUrl]);

  // 4. URL 未保存リンク・修飾キー付きクリックでは focusGeminiTab を呼ばない
  const [homeTab] = await Promise.all([
    context.waitForEvent("page"),
    homeLink.click(),
  ]);
  await expect(homeTab).toHaveURL(homeUrl);
  await homeTab.close();
  expect(focusCalls).toHaveLength(3);

  await savedLink.click({ modifiers: ["Meta"] });
  expect(focusCalls).toHaveLength(3);

  // 5. macOS 以外（canFocusChromeTab=false）では focusGeminiTab を呼ばず通常リンクで開く
  canFocusChromeTab = false;
  await page.reload();
  await expect(savedLink).toHaveAttribute("href", savedUrl);
  const [linuxTab] = await Promise.all([
    context.waitForEvent("page"),
    savedLink.click(),
  ]);
  await expect(linuxTab).toHaveURL(savedUrl);
  await linuxTab.close();
  expect(focusCalls).toHaveLength(3);
});
