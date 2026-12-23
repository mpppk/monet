import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const open = async (page: Page, path = "/") => {
  await page.goto(`${path}#token=${TOKEN}`);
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

test("既存スレッドに紐づけた監視ルーティンを RoutinesDialog で確認・実行でき、未達成は汚さず達成で自動停止と記録カードが出る（#852）", async ({
  page,
}) => {
  const name = `監視E2E-${Date.now()}`;
  const threadTitle = `返信待ちスレッド-${Date.now()}`;

  await open(page);

  // 1. 通常の未所属スレッドを作成して1往復済ませる
  const created = await post<{ id: string }>(page, "chats/create", {
    title: threadTitle,
  });
  const chatId = created.id;

  await open(page, `/c/${chatId}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox");
  await input.fill("田中さんからの返信待ちです。");
  await main.getByRole("button", { name: "送信", exact: true }).click();
  await expect(
    main
      .locator("[data-user-message]")
      .getByText("田中さんからの返信待ちです。", { exact: true }),
  ).toBeVisible();
  // 受理が確定するまでは下書きにも同じ本文が残る。発話と入力欄を別に確認する。
  await expect(input).toHaveValue("");
  await expect(main.getByText(/応答|モック|了解|確認|返答/)).toBeVisible({
    timeout: 15_000,
  });
  await expect(main.locator("[data-user-message]")).toHaveCount(1);
  const persisted = await post<{ messages: { id: string; role: string }[] }>(
    page,
    "chats/get",
    { id: chatId },
  );
  expect(
    persisted.messages.filter((message) => message.role === "user"),
  ).toHaveLength(1);
  await post(page, "chats/rename", { id: chatId, title: threadTitle });

  // 2. このスレッドに紐づく監視ルーティンを作成（2回目で達成）
  const futureStart = new Date(Date.now() + 60 * 60_000);
  const localStart = new Date(
    futureStart.getTime() - futureStart.getTimezoneOffset() * 60_000,
  )
    .toISOString()
    .slice(0, 16);
  const routine = await post<{ id: string }>(page, "routines/create", {
    name,
    prompt: "2回目で達成: 返信が届いたか確認して",
    frequency: "interval",
    intervalMinutes: 5,
    localStart,
    timeZone: "Asia/Tokyo",
    environmentId: null,
    model: "default",
    targetChatId: chatId,
    mode: "watch",
    maxRuns: 3,
    expiresAt: Date.now() + 24 * 60 * 60_000,
  });

  // 3. RoutinesDialog で紐づけ先スレッド・監視バッジ・残り回数を確認し、1回目（未達成）を実行
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "ルーティン" }).click();
  const dialog = page.getByRole("dialog", { name: "ルーティン" });
  await expect(dialog).toBeVisible();

  const itemBtn = dialog.getByRole("button", { name: new RegExp(name) });
  await expect(itemBtn).toContainText("監視");
  await expect(itemBtn).toContainText("残り 3 / 3 回");
  await itemBtn.click();

  const statusSection = dialog.getByRole("region", {
    name: "紐づけ先と監視の状態",
  });
  await expect(statusSection).toContainText("監視モード");
  await expect(
    statusSection.getByRole("link", { name: threadTitle }),
  ).toBeVisible();
  await expect(statusSection).toContainText(
    "チェック回数: 0 / 3 回（残り 3 回）",
  );

  // 1回目実行（未達成 -> 履歴のみ記録・残り 2 / 3 回・元スレッドに記録カードは出ない）
  await dialog.getByRole("button", { name: "今すぐ実行" }).click();
  await expect(dialog.getByText(/条件未達成（継続）/)).toBeVisible({
    timeout: 10_000,
  });
  await expect(statusSection).toContainText(
    "チェック回数: 1 / 3 回（残り 2 回）",
  );
  await expect(main.locator("[data-thread-note]")).toHaveCount(0);

  // 2回目実行（達成 -> 自動停止 + 元スレッド末尾に記録カード）
  await dialog.getByRole("button", { name: "今すぐ実行" }).click();
  await expect(dialog.getByText(/条件達成: 返信を確認しました/)).toBeVisible({
    timeout: 10_000,
  });
  await expect(statusSection).toContainText("停止中");

  // 紐づけ先スレッドリンクから元スレッドへ移動し、記録カードが表示されることを確認
  await statusSection.getByRole("link", { name: threadTitle }).click();
  await expect(dialog).toBeHidden();
  const noteCard = main.locator(
    '[data-thread-note][data-thread-note-kind="watch_routine"]',
  );
  await expect(noteCard).toBeVisible();
  await expect(noteCard).toContainText("監視の条件を達成しました");
  await expect(noteCard).toContainText("返信を確認しました");

  // 元スレッドは未所属のスレッドのまま残っていること（ルーティン専用スレッドに上書きされていない）
  const nav = page.getByRole("navigation", { name: "スレッド一覧" });
  await expect(
    nav.getByRole("button", { name: new RegExp(threadTitle) }),
  ).toBeVisible();

  // 後始末: ルーティン削除
  await post(page, "routines/delete", { id: routine.id });
});
