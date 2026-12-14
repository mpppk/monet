import { expect, test } from "./fixtures.ts";

test("セッション詳細で参照資料と Wiki ツールで読んだ・書いたノートを確認できる", async ({
  page,
}) => {
  const post = async <T>(method: string, json: object): Promise<T> => {
    const response = await page.request.post(`/orpc/${method}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok(), `${method}: ${await response.text()}`).toBe(true);
    return ((await response.json()) as { json: T }).json;
  };
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await post<{ id: string }>("tasks/create", {
    name: "リリース準備",
  });
  const createNote = (title: string) =>
    post<{ id: string }>("wiki/create", {
      taskId,
      title,
      aliases: [],
      body: `${title}の本文です。`,
    });
  const reference = "運用の方針";
  await createNote(reference);
  const readTitle = "アクセス手順";
  const editTitle = "チェックリスト";
  const read = await createNote(readTitle);
  const edit = await createNote(editTitle);
  await createNote("一覧を見ただけのノート");
  const thread = await post<{ id: string }>("chats/create", { taskId });
  await page.goto(`/c/${thread.id}`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const input = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await input.fill(`ノート利用の確認: ${read.id} ${edit.id} ${reference}`);
  await input.press("Enter");
  await expect(
    main.getByText(`${reference}をもとにノートを確認しました。`),
  ).toBeVisible();

  await page.reload();
  const details = page.getByRole("complementary", { name: "セッション詳細" });
  const notes = details.getByRole("list", {
    name: "この会話で使った Wiki ノート",
  });
  const row = (title: string) =>
    notes.getByRole("listitem").filter({
      has: page.getByRole("button", { name: title, exact: true }),
    });
  const toggle = page.getByRole("button", {
    name: "セッション詳細",
    exact: true,
  });
  await toggle.click();
  await expect(notes.getByRole("listitem")).toHaveCount(4);
  await expect(row(reference)).toHaveText(`${reference}参照資料として渡した`);
  await expect(row(readTitle)).toHaveText(`${readTitle}Claude が読んだ`);
  await expect(row(editTitle)).toHaveText(
    `${editTitle}Claude が作成・編集した`,
  );
  await expect(row("チェック結果")).toHaveText(
    "チェック結果Claude が作成・編集した",
  );

  await row(editTitle).getByRole("button").click();
  const note = page.getByRole("complementary", { name: "ノート" });
  await expect(details).toHaveCount(0);
  await expect(note).toContainText("確認済み");
  await note.getByRole("button", { name: "ノートを閉じる" }).click();

  await post("wiki/delete", { id: read.id });
  await toggle.click();
  await expect(notes.getByRole("listitem")).toHaveCount(3);
  await expect(row(readTitle)).toHaveCount(0);
});
