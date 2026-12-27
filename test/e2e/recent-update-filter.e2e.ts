import type { ChatDto, TaskDto } from "../../src/router.ts";
import { expect, type Page, storedFilter, test } from "./fixtures.ts";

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

test("最終更新が直近N時間以内のフィルタで絞り込み・保存・時間経過による再判定ができる（#856）", async ({
  page,
}) => {
  await open(page);

  // 進行中タスク（スレッドあり）、進行中タスク（スレッドなし）、保留タスク、未所属スレッドを用意する
  const activeTask = await post<TaskDto>(page, "tasks/create", {
    name: "直近フィルタ確認タスク",
  });
  await post(page, "tasks/updateProgress", {
    id: activeTask.id,
    status: "in_progress",
  });
  const activeChat = await post<{ chatId: string }>(page, "chats/start", {
    taskId: activeTask.id,
    chatId: crypto.randomUUID(),
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "直近スレッド確認" }],
    },
  });

  const emptyTask = await post<TaskDto>(page, "tasks/create", {
    name: "スレッドなし確認タスク",
  });
  await post(page, "tasks/updateProgress", {
    id: emptyTask.id,
    status: "in_progress",
  });

  await page.keyboard.press("Control+n");
  await expect(page).toHaveURL(/\/c\/.+/);
  const unassignedChatId = page.url().match(/\/c\/([^/?#]+)/)?.[1] ?? "";
  expect(unassignedChatId).not.toBe("");
  const main = page.getByRole("region", { name: "メインのチャット" });
  await main
    .getByRole("textbox", { name: "メッセージ", exact: true })
    .fill("未所属の直近スレッド");
  await main
    .getByRole("textbox", { name: "メッセージ", exact: true })
    .press("Enter");

  await expect
    .poll(async () => {
      const chats = await post<ChatDto[]>(page, "chats/list", {});
      const a = chats.find((c) => c.id === activeChat.chatId);
      const u = chats.find((c) => c.id === unassignedChatId);
      return a?.status === "idle" && u?.status === "idle" && u.hasSession;
    })
    .toBe(true);

  const allChats = await post<ChatDto[]>(page, "chats/list", {});
  const allTasks = await post<TaskDto[]>(page, "tasks/list", {});
  const activeChatRow = allChats.find((c) => c.id === activeChat.chatId);
  const unassignedChatRow = allChats.find((c) => c.id === unassignedChatId);
  const emptyTaskRow = allTasks.find((t) => t.id === emptyTask.id);
  expect(activeChatRow).toBeDefined();
  expect(unassignedChatRow).toBeDefined();
  expect(emptyTaskRow).toBeDefined();
  if (!activeChatRow || !unassignedChatRow || !emptyTaskRow) return;

  // 最も古い更新時刻でも 60 秒余裕が残る時刻（12 時間後 - 60 秒）に時計を合わせて再読み込みする
  const earliestMs = Math.min(
    new Date(activeChatRow.updatedAt).getTime(),
    new Date(unassignedChatRow.updatedAt).getTime(),
    new Date(emptyTaskRow.updatedAt).getTime(),
  );
  const nearExpiryMs = earliestMs + 12 * 60 * 60 * 1000 - 60_000;
  await page.clock.install({ time: nearExpiryMs });
  await open(page);

  // フィルタパネルを開いて「最終更新」「直近」「時間数」を設定する
  const sidebar = page.locator("aside");
  const filterButton = sidebar.getByRole("button", { name: /^フィルタ/ });
  await filterButton.click();
  const dialog = page.getByRole("dialog", { name: "絞り込み" });
  const editToggle = dialog.getByRole("button", { name: "条件を編集" });
  if ((await editToggle.getAttribute("aria-expanded")) !== "true") {
    await editToggle.click();
  }

  await dialog.getByRole("button", { name: "条件を追加", exact: true }).click();
  const ruleRow = dialog.locator("[data-filter-rule]").last();
  await ruleRow
    .getByRole("combobox", { name: "項目" })
    .selectOption({ label: "最終更新" });
  await expect(ruleRow.getByRole("combobox", { name: "比較" })).toHaveValue(
    "withinHours",
  );
  const hoursInput = ruleRow.getByRole("textbox", { name: "時間数" });
  await expect(hoursInput).toHaveValue("24");

  // 空欄・0・負数・小数・文字は不正値として保存できない
  const saveButton = dialog.getByRole("button", { name: "名前を付けて保存" });
  for (const invalid of ["", "0", "-1", "1.5", "abc"]) {
    await hoursInput.fill(invalid);
    await expect(hoursInput).toHaveAttribute("aria-invalid", "true");
    await expect(
      ruleRow.getByText("1以上の整数を入力してください"),
    ).toBeVisible();
    await expect(saveButton).toBeDisabled();
  }

  // 12 時間以内で有効になり、AND 条件と組み合わせて保存できる
  await hoursInput.fill("12");
  await expect(hoursInput).not.toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toContainText("最終更新 直近12時間以内");
  await expect(saveButton).toBeEnabled();

  // 保存すると時間数 "12" が保持される
  await saveButton.click();
  await dialog
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("直近12時間");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect
    .poll(async () => (await storedFilter(page))?.saved[0]?.name)
    .toBe("直近12時間");
  const savedRaw = JSON.stringify(await storedFilter(page));
  expect(savedRaw).toContain('"operator":"withinHours"');
  expect(savedRaw).toContain('"value":"12"');

  await page.keyboard.press("Escape");

  // 12 時間以内なので 3 件とも表示される
  const activeTaskItem = sidebar.locator(`[data-task-id="${activeTask.id}"]`);
  const emptyTaskItem = sidebar.locator(`[data-task-id="${emptyTask.id}"]`);
  const unassignedItem = sidebar.getByRole("button", {
    name: /^未所属の直近スレッド/,
  });
  await expect(activeTaskItem).toBeVisible();
  await expect(emptyTaskItem).toBeVisible();
  await expect(unassignedItem).toBeVisible();

  // 未所属スレッドを開いた状態で 3 分進める（すべての項目の 12 時間を超える）
  await unassignedItem.click();
  await expect(page).toHaveURL(new RegExp(`/c/${unassignedChatId}`));

  await page.clock.fastForward(180_000);

  // 開いていないタスク・スレッドは時間経過で一覧から消える
  await expect(activeTaskItem).toHaveCount(0);
  await expect(emptyTaskItem).toHaveCount(0);
  // 開いているスレッドは離れるまで残る（#466）
  await expect(unassignedItem).toBeVisible();

  // 別の画面へ移動すると、期限切れのスレッドも一覧から外れる
  await page.goto(`/tasks#token=${TOKEN}`);
  await expect(unassignedItem).toHaveCount(0);
});

test("保存したピン留め条件を再適用し、解除するとタスクと配下のスレッドが消える（#890）", async ({
  page,
}) => {
  const name = "ピン留め条件の確認";
  const task = await post<TaskDto>(page, "tasks/create", { name });
  const chat = await post<ChatDto>(page, "chats/create", { taskId: task.id });
  await post(page, "chats/rename", {
    id: chat.id,
    title: "配下のスレッドを確認",
  });
  await post(page, "preferences/setTaskPinned", { id: task.id, pinned: true });
  await open(page);
  const sidebar = page.locator("aside");
  await sidebar.getByRole("button", { name: /^フィルタ/ }).click();
  const dialog = page.getByRole("dialog", { name: "絞り込み" });
  const edit = dialog.getByRole("button", { name: "条件を編集" });
  if ((await edit.getAttribute("aria-expanded")) !== "true") await edit.click();
  await dialog.getByRole("button", { name: "条件を追加", exact: true }).click();
  const row = dialog.locator("[data-filter-rule]").last();
  await row
    .getByRole("combobox", { name: "項目" })
    .selectOption({ label: "ピン留め" });
  await row
    .getByRole("combobox")
    .last()
    .selectOption({ label: "ピン留め済み" });
  await dialog.getByRole("button", { name: "名前を付けて保存" }).click();
  await dialog
    .getByRole("textbox", { name: "絞り込みの名前" })
    .fill("ピン留めのみ");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await page.reload();
  const toggle = sidebar
    .getByRole("button", { name: `「${name}」のスレッド一覧` })
    .first();
  if ((await toggle.getAttribute("aria-expanded")) === "false")
    await toggle.click();
  const child = sidebar.getByText("配下のスレッドを確認", { exact: true });
  await expect(child.first()).toBeVisible();
  const parent = sidebar.getByText(name, { exact: true });
  await parent.first().hover();
  await sidebar
    .getByRole("button", { name: `「${name}」のメニュー` })
    .first()
    .click();
  await page.getByRole("menuitem", { name: "ピン留めを解除" }).click();
  await expect(parent).toHaveCount(0);
  await expect(child).toHaveCount(0);
});
