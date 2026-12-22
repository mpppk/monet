import { expect, type Locator, test } from "./fixtures.ts";

test("モデル別の effort を再読み込み後の新しいチャット・ノートからの質問に引き継ぐ", async ({
  page,
}, testInfo) => {
  const post = async (path: string, json: Record<string, unknown>) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok()).toBe(true);
    return (await response.json()).json;
  };
  const existingChatIds = new Set<string>(
    (await post("chats/list", {})).map((chat: { id: string }) => chat.id),
  );
  const main = page.getByRole("region", { name: "メインのチャット" });
  const agent = main.getByRole("combobox", { name: "AI", exact: true });
  const effort = (scope: Locator) =>
    scope.getByRole("combobox", { name: "effort" });
  const pickModel = async (name: string) => {
    await main.getByRole("button", { name: /^モデル: / }).click();
    const menu = main.getByRole("menu", { name: "モデル", exact: true });
    if (
      !(await menu
        .getByRole("menuitemradio", { name, exact: true })
        .isVisible())
    ) {
      await menu.getByRole("menuitem", { name: "その他のモデル" }).click();
      await page
        .getByRole("menu", { name: "その他のモデル" })
        .getByRole("menuitemradio", { name, exact: true })
        .click();
    } else {
      await menu.getByRole("menuitemradio", { name, exact: true }).click();
    }
  };
  const newChat = async () => {
    const previous = page.url();
    const row = page
      .getByRole("navigation", { name: "スレッド一覧" })
      .locator("li[data-unassigned] > div.group");
    await row.hover();
    await row.getByRole("button", { name: "未所属に新しいスレッド" }).click();
    await expect(page).not.toHaveURL(previous);
    await expect(
      main.getByRole("textbox", { name: "メッセージ", exact: true }),
    ).toBeVisible();
  };
  const send = async (text: string, expected: string) => {
    const request = page.waitForRequest((r) => r.url().includes("/chat/send"));
    const input = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill(text);
    await input.press("Enter");
    expect((await request).postData()).toContain(`"effort":${expected}`);
    await expect(main.getByText(`了解: ${text}`)).toBeVisible();
    await expect(agent).toBeEnabled();
  };
  await post("preferences/setAgentDefaults", {
    agent: "claude-code",
    model: "default",
    effort: "medium",
  });
  // E2E のワーカー内は DB を共有するので、開始時の記録を明示する。
  await post("preferences/setModelEffort", {
    agent: "claude-code",
    model: "default",
    effort: "medium",
  });
  await page.goto("/#token=e2e-token");
  await newChat();
  await expect(effort(main)).toHaveValue("medium");
  await effort(main).selectOption("high");
  await pickModel("Sonnet");
  await effort(main).selectOption("low");
  await pickModel("Default");
  await expect(effort(main)).toHaveValue("high");
  await send("Claude の保存値", '"high"');
  const original = page.url();
  await newChat();
  await expect(effort(main)).toHaveValue("high");
  await agent.selectOption("codex");
  await expect(main.getByRole("button", { name: /^モデル: / })).toHaveAttribute(
    "data-model",
    "gpt-test",
  );
  await expect(agent).toBeEnabled();
  const savedChoice = page.waitForResponse((r) =>
    r.url().includes("/preferences/setModelEffort"),
  );
  await effort(main).selectOption("low");
  expect((await savedChoice).ok()).toBe(true);
  expect(await post("preferences/modelEfforts", {})).toContainEqual({
    agent: "codex",
    model: "gpt-test",
    effort: "low",
  });
  await send("Codex の保存値", '"low"');
  await post("preferences/setAgentDefaults", {
    agent: "codex",
    model: "gpt-test",
    effort: "medium",
  });
  await page.reload();
  await newChat();
  await expect(agent).toHaveValue("codex");
  await expect(effort(main)).toHaveValue("low");
  await expect(
    main.getByRole("switch", { name: "Fast モード" }),
  ).toHaveAttribute("aria-checked", "false");
  await testInfo.attach("Codexの保存済みeffort", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
  await effort(main).selectOption("");
  await send("Codex の既定を明示", "null");
  await newChat();
  await expect(effort(main)).toHaveValue("");
  const unusedCodexId = new URL(page.url()).pathname.replace(/^\/c\//, "");
  await page.goto(original);
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await main.getByTestId("open-composer").or(input).first().waitFor();
  if (!(await input.isVisible()))
    await main.getByTestId("open-composer").click();
  await expect(agent).toHaveValue("claude-code");
  await expect(effort(main)).toHaveValue("high");

  const task = await post("tasks/create", { name: "effortを保持するノート" });
  const note = await post("wiki/create", {
    taskId: task.id,
    title: "参照",
    aliases: [],
    body: "本文",
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const sideAgent = side.getByRole("combobox", { name: "AI" });
  await sideAgent.selectOption("codex");
  await expect(effort(side)).toHaveValue("");
  await effort(side).selectOption("high");
  const request = page.waitForRequest((r) => r.url().includes("/wiki/ask"));
  const question = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await question.fill("根拠は？");
  await question.press("Enter");
  expect((await request).postData()).toContain('"effort":"high"');
  await expect(side.locator("[data-assistant-message]").first()).toBeVisible();
  await testInfo.attach("ノート質問のeffort", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  // #1070: このテストで確認した未送信の Codex 会話は後の新規スレッドで再利用される。
  // 空であることを確かめ、その一件だけを削除する。
  if (!existingChatIds.has(unusedCodexId)) {
    const unused = await post("chats/get", { id: unusedCodexId });
    expect(unused.chat).toMatchObject({
      id: unusedCodexId,
      groupId: unusedCodexId,
      parentId: null,
      agent: "codex",
      title: "",
      status: "idle",
    });
    expect(unused.messages).toHaveLength(0);
    await post("chats/delete", { id: unusedCodexId });
  }

  // ほかのテストに状態を残さない。
  await post("preferences/clearAgentDefaults", {});
  await post("preferences/setChatDefaults", { model: "default", effort: null });
  await post("preferences/setModelEffort", {
    agent: "claude-code",
    model: "default",
    effort: null,
  });
  await post("preferences/setModelEffort", {
    agent: "claude-code",
    model: "sonnet",
    effort: null,
  });
  await post("preferences/setModelEffort", {
    agent: "codex",
    model: "gpt-test",
    effort: null,
  });
});
