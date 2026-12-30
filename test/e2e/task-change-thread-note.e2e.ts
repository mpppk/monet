import type { ChatDto, TaskDto } from "../../src/router.ts";
import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
};

const post = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok(), `${path}: ${await res.text()}`).toBe(true);
  return (await res.json()).json as T;
};

test("別スレッドからのタスク状態変更で依頼元スレッドに記録カードが追記され未読になり、次ターンで AI へ渡る（#851）", async ({
  page,
}) => {
  await open(page);
  const task = await post<TaskDto>(page, "tasks/create", {
    name: "Slack返信待ちタスク",
  });

  // 1. 依頼元スレッドでタスクを「保留」に変更する
  const requester = await post<{ chatId: string }>(page, "chats/start", {
    taskId: task.id,
    chatId: crypto.randomUUID(),
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "Slack返信まで保留にして" }],
    },
  });
  await expect
    .poll(async () => {
      const chats = await post<ChatDto[]>(page, "chats/list", {});
      const row = chats.find((c) => c.id === requester.chatId);
      return row?.status === "idle" && row.hasSession;
    })
    .toBe(true);
  await expect
    .poll(async () => {
      const list = await post<TaskDto[]>(page, "tasks/list", {});
      return list.find((t) => t.id === task.id)?.status;
    })
    .toBe("on_hold");

  // 依頼元スレッドを開いて既読にする
  await page.goto(`/c/${requester.chatId}#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await expect
    .poll(async () => {
      const chats = await post<ChatDto[]>(page, "chats/list", {});
      return chats.find((c) => c.id === requester.chatId)?.unreadToken;
    })
    .toBeUndefined();

  // 2. 別の未所属スレッドを開き、そこからタスクを「進行中」に更新する（定時更新などの別スレッドを再現）
  const updater = await post<ChatDto>(page, "chats/create", {});
  const updaterChatId = updater.id;
  await page.goto(`/c/${updaterChatId}#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill(`別スレッドから保留解除: ${task.id}`);
  await box.press("Enter");
  await expect(main.getByText("進行中に更新しました。")).toBeVisible();

  // 3. 依頼元スレッドが未読になり、AI は起動しない（status: idle）
  await expect
    .poll(async () => {
      const chats = await post<ChatDto[]>(page, "chats/list", {});
      const row = chats.find((c) => c.id === requester.chatId);
      return { status: row?.status, unread: Boolean(row?.unreadToken) };
    })
    .toEqual({ status: "idle", unread: true });

  // 4. 依頼元スレッドを開くと記録カードが表示され、更新元へ遷移できる
  await page.goto(`/c/${requester.chatId}#token=${TOKEN}`);
  const noteCard = main.locator("[data-thread-note]");
  await expect(noteCard).toBeVisible();
  await expect(noteCard.locator("[data-thread-note-status]")).toContainText(
    "保留",
  );
  await expect(noteCard.locator("[data-thread-note-status]")).toContainText(
    "進行中",
  );
  await expect(
    noteCard.locator("[data-thread-note-status] [data-task-status-change]"),
  ).toHaveText("保留 → 進行中");
  await expect(noteCard.locator("[data-thread-note-body]")).toContainText(
    "Slack で担当者から承認の返信がありました",
  );
  await expect(noteCard.locator("[data-thread-note-state]")).toHaveText(
    "次にこの会話で送るときに、AI へ渡します。",
  );

  // 更新元リンクを押すと更新元の会話へ移動する
  await noteCard.getByRole("button", { name: /更新元を開く/ }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${updaterChatId}`));

  // 5. 依頼元スレッドへ戻って次の質問を送ると、未送信の記録が背景情報として AI へ渡る
  await page.goto(`/c/${requester.chatId}#token=${TOKEN}`);
  await expect(noteCard).toBeVisible();
  const sendFollowUp = async (text: string) => {
    const addBtn = main.getByRole("button", { name: "メッセージを追加" });
    if (await addBtn.isVisible().catch(() => false)) {
      await addBtn.click();
    }
    const input = main.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill(text);
    await input.press("Enter");
  };

  await sendFollowUp("届いた背景記録を教えて");
  await expect(main.getByText(/背景記録あり:/)).toBeVisible();
  // 記録のカードではなく、AI の回答に出る
  await expect(
    main.locator("[data-assistant-message]").getByText(/保留 → 進行中/),
  ).toBeVisible();
  await expect(noteCard.locator("[data-thread-note-state]")).toHaveText(
    "AI に渡しました。",
  );

  // 6. さらに次の質問では同じ記録を重ねて渡さない
  await sendFollowUp("届いた背景記録を教えて");
  await expect(main.getByText("背景記録なし")).toBeVisible();
});
