import { expect, type Locator, type Page, test } from "./fixtures.ts";

const call = async <T = { id: string }>(
  page: Page,
  path: string,
  json: object,
) => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).json as T;
};

const LONG =
  "とても長い名前のアクションを一行に収めて末尾の言葉を残したまま省略できるかを確かめるための調査と、その結果をまとめて報告する作業";

const send = async (main: Locator, text: string) => {
  const add = main.getByRole("button", { name: "メッセージを追加" }).last();
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await expect(box.or(add).first()).toBeVisible();
  if (!(await box.isVisible())) await add.click();
  await box.fill(text);
  await box.press("Enter");
  await expect(
    main.locator("[data-user-message]").filter({ hasText: text }),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0, { timeout: 15_000 });
};

/** 読み込んだ会話の画面にだけ、最初の回答のあとへ推奨アクションの記録を差し込む。 */
const insertNotes = async (page: Page, workerId: string) => {
  const entry = (
    key: string,
    kind: string,
    title: string,
    extra: { chatId?: string; reason?: string } = {},
  ) => ({
    key: `${key}:${kind}`,
    text: `元の文 ${key}`,
    ...(extra.chatId ? { chatId: extra.chatId } : {}),
    action: {
      kind,
      title,
      taskName: `${title}のタスク`,
      ...(extra.reason ? { reason: extra.reason } : {}),
    },
  });
  const note = (id: string, entries: object[]) => ({
    id,
    role: "assistant",
    parts: [
      {
        type: "data-thread-note",
        data: {
          kind: "note",
          title: "推奨アクションの記録",
          entries,
          createdAt: "2026-12-01T00:00:00.000Z",
        },
      },
    ],
  });
  await page.route("**/orpc/chats/get", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const messages = body.json.messages as { role: string }[];
    const at = messages.findIndex(({ role }) => role === "assistant");
    if (at >= 0)
      messages.splice(
        at + 1,
        0,
        note("single", [
          entry("a", "started", "認証調査", { chatId: workerId }),
        ]),
        note("many", [
          entry("b", "started", LONG, { chatId: workerId }),
          entry("c", "started", "CI調査", { chatId: workerId }),
          entry("d", "dismissed", `見送った${LONG}`),
          entry("e", "failed", "起動の確認", {
            reason: "作業場所がありません",
          }),
          { key: "f", text: "読み取れない古い記録" },
        ]),
      );
    await route.fulfill({ response, json: body });
  });
  await page.reload();
};

/** 各行がベルで始まって 1 行に収まり、末尾の言葉が枠の中に見えているか。 */
const expectRows = async (many: Locator) => {
  const rows = many.getByRole("listitem");
  await expect(rows).toHaveText([
    `「${LONG}」を開始`,
    "「CI調査」を開始",
    `「見送った${LONG}」を見送り`,
    "「起動の確認」の開始に失敗理由: 作業場所がありません",
    "読み取れない古い記録",
  ]);
  await expect(rows.locator("svg.lucide-bell")).toHaveCount(5);
  await expect(many).not.toContainText("🔔");
  for (const index of [0, 1, 2]) {
    const row = rows.nth(index);
    const card = await many.boundingBox();
    const box = await row.boundingBox();
    const bell = await row.locator("svg").boundingBox();
    const tail = await row.getByText(/^」を(開始|見送り)$/).boundingBox();
    if (!card || !box || !bell || !tail) throw new Error("行が見えません");
    expect(box.height).toBeLessThan(28);
    expect(bell.x).toBeLessThan(box.x + 1);
    expect(tail.x + tail.width).toBeLessThanOrEqual(card.x + card.width);
  }
  const clipped = (name: Locator) =>
    name.evaluate((node) => node.scrollWidth > node.clientWidth);
  expect(await clipped(rows.nth(0).getByRole("link"))).toBe(true);
  expect(await clipped(rows.nth(1).getByRole("link"))).toBe(false);
  expect(await clipped(rows.nth(2).getByRole("button"))).toBe(true);
};

test("推奨アクションの記録を1件1行で出し、省略した全文の確認と担当を開く操作を、狭い幅や折りたたみの後でも使える", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const worker = await call(page, "chats/create", {});
  const chat = await call(page, "chats/create", {});
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  await send(main, "一つ目の質問");
  await insertNotes(page, worker.id);

  const notes = main.getByRole("region", { name: "推奨アクションの記録" });
  await expect(notes).toHaveCount(2);
  // 見出しとタスク名は、画面に出さない
  await expect(main.getByText("推奨アクションの記録")).toHaveCount(0);
  await expect(notes.first()).toHaveText("「認証調査」を開始");
  await expect(notes.first().locator("svg.lucide-bell")).toHaveCount(1);
  await expectRows(notes.last());
  await page.screenshot({ path: testInfo.outputPath("wide.png") });

  // 全文とタスク名は、マウスでもキーボードでも確かめられる
  const tooltip = page.getByRole("tooltip");
  const long = notes.last().getByRole("link", { name: LONG });
  await long.hover();
  await expect(tooltip).toHaveText(`「${LONG}」を開始タスク: ${LONG}のタスク`);
  await page.screenshot({ path: testInfo.outputPath("tooltip.png") });
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await notes.last().getByRole("button", { name: LONG }).focus();
  await expect(tooltip).toContainText(`「見送った${LONG}」を見送り`);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);

  // 右側のペインの最小幅と同じ 320px まで狭める
  await page.getByRole("button", { name: "サイドバーを閉じる" }).click();
  await page.setViewportSize({ width: 320, height: 800 });
  await expectRows(notes.last());
  await page.screenshot({ path: testInfo.outputPath("narrow.png") });
  await page.setViewportSize({ width: 1280, height: 800 });

  // 折りたたまれたあとに開いても、同じ表示とリンクが使える
  await send(main, "二つ目の質問");
  await page.reload();
  await send(main, "三つ目の質問");
  const fold = main.getByRole("button", { name: "自動通知（2件）" });
  await expect(fold).toHaveAttribute("aria-expanded", "false");
  await expect(notes).toHaveCount(0);
  await fold.click();
  await expect(notes).toHaveCount(2);
  await expectRows(notes.last());
  await page.screenshot({ path: testInfo.outputPath("unfolded.png") });
  await long.focus();
  await expect(tooltip).toContainText(LONG);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/c/${worker.id}`));
  await page.unrouteAll({ behavior: "wait" });
});
