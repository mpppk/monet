import { expect, test } from "./fixtures.ts";

test("初回送信の応答待ちでは古いサイド入力欄を編集できず、次の質問は新しい会話に一度だけ送る（#1089）", async ({
  page,
}) => {
  const response = await page.request.post("/orpc/chats/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { taskId: null } },
  });
  expect(response.ok()).toBe(true);
  const { json: chat } = await response.json();
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const mainInput = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await mainInput.fill("起点の質問");
  await mainInput.press("Enter");
  await expect(main.locator("[data-assistant-message]").last()).toContainText(
    "起点の質問",
  );
  await expect(
    main.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
  await main
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });

  // 初回の分岐リクエストを明示的に保留する。通信の速さに依存せず古い入力欄を検証できる。
  let release!: () => void;
  const waitForRelease = new Promise<void>((resolve) => {
    release = resolve;
  });
  let received!: () => void;
  const requestReceived = new Promise<void>((resolve) => {
    received = resolve;
  });
  let branchId = "";
  let branchRequests = 0;
  const nextRequests: unknown[] = [];
  await page.route("**/orpc/chat/branch", async (route) => {
    branchRequests++;
    branchId = route.request().postDataJSON().json.branchId;
    received();
    await waitForRelease;
    await route.continue();
  });
  page.on("request", (request) => {
    if (request.url().endsWith("/orpc/chat/send"))
      nextRequests.push(request.postDataJSON().json);
  });
  await input.fill("初回の質問");
  await input.press("Enter");
  try {
    await requestReceived;
    await expect(input).not.toBeEditable();
    await expect(input).toHaveValue("初回の質問");
    // Enter を繰り返しても保留中のリクエストは一度だけ。
    await input.press("Enter");
    expect(branchRequests).toBe(1);
  } finally {
    release();
  }
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "初回の質問",
  );
  await expect(input).toBeEditable();
  await expect(input).toHaveValue("");
  await input.fill("続けて送った質問");
  await input.press("Enter");
  await expect(side.locator("[data-assistant-message]").last()).toContainText(
    "続けて送った質問",
  );
  expect(branchRequests).toBe(1);
  expect(nextRequests).toHaveLength(1);
  expect(nextRequests[0]).toMatchObject({
    chatId: branchId,
    message: { parts: [{ type: "text", text: "続けて送った質問" }] },
  });
});
