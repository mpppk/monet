import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

const apiFor = (baseURL: string | undefined): RouterClient<Router> =>
  createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

test("タスク初回と環境ノート初回が同じ既定AI・利用枠を表示し、実際の作業環境のコマンドを補完する（#1103）", async ({
  page,
  baseURL,
}, testInfo) => {
  const api = apiFor(baseURL);
  const env = await api.environments.create({
    name: "AI設定検証",
    directories: ["/tmp"],
  });
  const task = await api.tasks.create({
    name: "スコープ検証",
    environmentId: env.id,
  });
  const note = await api.wiki.create({
    taskId: task.id,
    environmentWiki: true,
    title: "ノートから質問",
    aliases: [],
    body: "検証用のノート",
  });
  await api.preferences.setAgentDefaults({
    agent: "codex",
    model: "gpt-test",
    effort: null,
  });
  try {
    await page.goto(`/t/${task.id}#token=e2e-token`);
    await page
      .getByRole("main")
      .getByRole("button", { name: "新しいスレッド", exact: true })
      .click();
    const taskComposer = page.getByRole("region", {
      name: "新しいスレッドの最初の質問",
    });
    await expect(
      taskComposer.getByRole("combobox", { name: "AI" }),
    ).toHaveValue("codex");
    await expect(taskComposer.getByTestId("rate-limit")).toHaveAttribute(
      "data-rate-limit-agent",
      "codex",
    );
    await page.goto(`/t/${task.id}/environment-wiki/${note.id}`);
    await page.getByRole("button", { name: "このノートについて質問" }).click();
    await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const agent = side.getByRole("combobox", { name: "AI" });
    await expect(agent).toHaveValue("codex");
    await expect(side.getByTestId("rate-limit")).toHaveAttribute(
      "data-rate-limit-agent",
      "codex",
    );
    await expect(
      agent.getByRole("option", {
        name: "Gemini（ブラウザ）（最初のノート質問・分岐は非対応）",
      }),
    ).toHaveAttribute("disabled", "");
    await agent.selectOption("claude-code");
    await side.getByRole("button", { name: /^モデル:/ }).click();
    await side
      .getByRole("menuitemradio", { name: "Sonnet", exact: true })
      .click();
    await side.getByRole("combobox", { name: "effort" }).selectOption("high");
    await expect
      .poll(() => api.preferences.chatDefaults())
      .toEqual({ model: "sonnet", effort: "high" });
    const input = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await input.fill("/env");
    const command = side.getByRole("option", { name: /\/env-skill/ });
    await expect(command).toContainText("/tmp");
    await input.press("Escape");
    await page.screenshot({
      path: testInfo.outputPath("note-agent-and-limit.png"),
    });
    await input.fill("ノートの補足");
    await input.press("Enter");
    await expect(side.locator("[data-assistant-message]").last()).toContainText(
      "ノートの補足",
    );
    await expect(
      side.getByRole("button", { name: "停止", exact: true }),
    ).toHaveCount(0);
    const stored = await api.wiki.chats({
      taskId: task.id,
      environmentWiki: true,
      pageId: note.id,
    });
    expect(stored[0]?.agent).toBe("claude-code");
    expect(stored[0]?.cwd).toBe("/tmp");
    expect(stored[0]?.model).toBe("sonnet");
    expect(stored[0]?.effort).toBe("high");
    await expect(
      side
        .getByRole("combobox", { name: "AI" })
        .getByRole("option", { name: "Gemini（ブラウザ）", exact: true }),
    ).toBeEnabled();
    await side
      .getByRole("combobox", { name: "AI" })
      .selectOption("gemini-browser");
    await expect(
      side.getByRole("button", { name: "Gemini で開く", exact: true }),
    ).toBeVisible();
    await expect(side.getByTestId("rate-limit")).toHaveCount(0);
  } finally {
    await api.preferences.clearAgentDefaults();
    await api.preferences.setChatDefaults({ model: "default", effort: null });
    await api.preferences.setModelEffort({
      agent: "claude-code",
      model: "sonnet",
      effort: null,
    });
  }
});

test("既存サイドチャットでGeminiを選択でき、同じ会話への質問として記録される（#1103）", async ({
  page,
  context,
  baseURL,
}, testInfo) => {
  const api = apiFor(baseURL);
  const chat = await api.chats.create({ agent: "claude-code" });
  await page.route("**/chat/openGeminiTab", (route) =>
    route.fulfill({ json: { json: null } }),
  );
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await context.route("https://gemini.google.com/app", (route) =>
    route.fulfill({ body: "Gemini" }),
  );
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill("分岐元の質問");
  await input.press("Enter");
  const answer = main.getByText("了解: 分岐元の質問", { exact: true });
  await expect(answer).toBeVisible();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  // 分岐元の設定取得が遅くても、入力・貼り付けはでき、送信はできない。
  const parentGate = Promise.withResolvers<void>();
  const parentRoute = "**/orpc/chats/get";
  await page.route(parentRoute, async (route) => {
    await parentGate.promise;
    await route.continue();
  });
  await answer.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const popup = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await popup.getByRole("button", { name: "質問", exact: true }).click();
  await popup.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const agent = side.getByRole("combobox", { name: "AI" });
  await expect(agent).toHaveValue("claude-code");
  await expect(
    agent.getByRole("option", { name: /最初のノート質問・分岐は非対応/ }),
  ).toHaveAttribute("disabled", "");
  const sideInput = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  try {
    await expect(side.getByText("分岐元の設定を読み込み中…")).toBeVisible();
    await expect(sideInput).toBeFocused();
    await expect(sideInput).toBeEditable();
    await page.keyboard.type("サイドの");
    await page.evaluate(() => navigator.clipboard.writeText("補足"));
    await page.keyboard.press("Control+v");
    await expect(sideInput).toHaveValue("サイドの補足");
    await sideInput.press("End");
    await sideInput.press("Backspace");
    await page.keyboard.type("足");
    await expect(sideInput).toHaveValue("サイドの補足");
    await expect(
      side.getByRole("button", { name: "送信", exact: true }),
    ).toBeDisabled();
    await sideInput.press("Enter");
    await expect(sideInput).toHaveValue("サイドの補足");
    await expect(side.locator("[data-assistant-message]")).toHaveCount(0);
  } finally {
    parentGate.resolve();
    await page.unroute(parentRoute);
  }
  await expect(
    side.getByRole("button", { name: "送信", exact: true }),
  ).toBeEnabled();
  await sideInput.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "サイドの補足",
  );
  await expect(
    side.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0);
  await agent.selectOption("gemini-browser");
  await sideInput.fill("Geminiからも確認したい");
  await side.getByRole("button", { name: "Gemini で開く" }).click();
  const preview = page.getByRole("dialog", { name: "Gemini に渡す内容" });
  await expect(preview).toContainText("サイドの補足");
  await page.screenshot({ path: testInfo.outputPath("side-gemini.png") });
  const [tab] = await Promise.all([
    context.waitForEvent("page"),
    preview.getByText("コピーして Gemini を開く").click(),
  ]);
  await expect(tab).toHaveURL("https://gemini.google.com/app");
  await tab.close();
  await page.bringToFront();
  await expect(
    side.getByRole("link", { name: /Gemini で質問しました/ }),
  ).toContainText("Geminiからも確認したい");
  await expect(
    main.getByRole("link", { name: /Gemini で質問しました/ }),
  ).toHaveCount(0);
});
