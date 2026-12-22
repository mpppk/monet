import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return ((await result.json()) as { json: T }).json;
};

const openGraph = async (page: Page, title: string) => {
  await expect(
    page.getByRole("button", { name: "関係図", exact: true }),
  ).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  const search = palette.getByRole("combobox", { name: "コマンドを検索" });
  await expect(search).toBeFocused();
  await search.fill("関係図");
  const command = palette.getByRole("option", { name: /ノートの関係図を開く/ });
  await expect(command).toContainText(title);
  await search.press("Enter");
  const dialog = page.getByRole("dialog", { name: "ノートの関係図" });
  await expect(
    dialog.getByRole("textbox", { name: "新しい図の名前" }),
  ).toHaveValue(`${title}の関係図`);
  return dialog;
};

test("複数ノートの図を編集して両方向の差分を確認し、別ノートから開き直せる", async ({
  page,
}, info) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "関係図の動作確認",
  });
  const first = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "目標メモ",
    body: "登録率30%\n\n変更しない段落",
    aliases: [],
  });
  const second = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "施策メモ",
    body: "登録フロー改善",
    aliases: [],
  });
  await page.goto(`/t/${taskId}/wiki/${first.id}#token=e2e-token`);
  await expect(page.getByRole("heading", { name: "目標メモ" })).toBeVisible();
  const dialog = await openGraph(page, "目標メモ");
  await dialog.getByRole("checkbox", { name: "施策メモ" }).check();
  await dialog.getByRole("button", { name: "関係図を生成" }).click();
  await dialog.getByRole("button", { name: "登録率30%", exact: true }).click();
  await dialog.getByRole("button", { name: /根拠を開く/ }).click();
  await expect(dialog.locator("mark")).toHaveText("登録率30%");
  await page.screenshot({ path: info.outputPath("generated-graph.png") });

  // 手編集を保存しても、ノートには書き込まない。
  const nodeName = dialog.getByRole("textbox", { name: "要素の名前" });
  await nodeName.fill("登録率40%");
  await expect(
    dialog.getByRole("button", { name: "関係図を閉じる" }),
  ).toBeDisabled();
  await nodeName.press("Escape");
  await expect(nodeName).toHaveValue("登録率40%");
  await dialog.getByRole("button", { name: "図を保存" }).click();
  await expect(
    dialog.getByRole("button", { name: "登録率40%", exact: true }),
  ).toBeVisible();
  await dialog.getByRole("button", { name: "ノートに反映" }).click();
  await expect(
    dialog.getByRole("heading", { name: "ノートに反映する差分" }),
  ).toBeVisible();
  expect(
    (await api<{ body: string }>(page, "wiki/get", { id: first.id })).body,
  ).toBe("登録率30%\n\n変更しない段落");
  await page.screenshot({ path: info.outputPath("note-diff.png") });
  await dialog.getByRole("checkbox", { name: "採用" }).check();
  await dialog.getByRole("button", { name: "選んだ差分を適用" }).click();
  await expect(
    dialog.getByRole("heading", { name: "ノートに反映する差分" }),
  ).toBeHidden();
  expect(
    (await api<{ body: string }>(page, "wiki/get", { id: first.id })).body,
  ).toBe("登録率40%\n\n変更しない段落");

  await api(page, "wiki/update", {
    id: first.id,
    title: "目標メモ",
    aliases: [],
    body: "登録率45%\n\n変更しない段落",
  });
  await dialog.getByRole("button", { name: "図に反映" }).click();
  await expect(
    dialog.getByRole("heading", { name: "図に反映する差分" }),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "登録率40%", exact: true }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("graph-diff.png") });
  await dialog.getByRole("checkbox", { name: "採用" }).check();
  await dialog.getByRole("button", { name: "選んだ差分を適用" }).click();
  await expect(
    dialog.getByRole("button", { name: "登録率45%", exact: true }),
  ).toBeVisible();

  await page.goto(`/t/${taskId}/wiki/${second.id}#token=e2e-token`);
  await expect(page.getByRole("heading", { name: "施策メモ" })).toBeVisible();
  await openGraph(page, "施策メモ");
  await dialog.getByRole("button", { name: "目標メモの関係図" }).click();
  await expect(
    dialog.getByRole("button", { name: "登録率45%", exact: true }),
  ).toBeVisible();
});

test("ノート本文の選択から参照範囲を指定できる", async ({ page }) => {
  await page.goto("/#token=e2e-token");
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "範囲テスト",
  });
  const note = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "選択メモ",
    body: "選んだ部分\n\n範囲外",
    aliases: [],
  });
  await page.goto(`/t/${taskId}/wiki/${note.id}#token=e2e-token`);
  const paragraph = page.getByText("選んだ部分", { exact: true });
  await paragraph.evaluate((element) => {
    const selection = element.ownerDocument.getSelection();
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    selection?.removeAllRanges();
    selection?.addRange(range);
    element.ownerDocument.dispatchEvent(new Event("selectionchange"));
  });
  await page.getByRole("button", { name: "関係図を作成" }).click();
  const dialog = page.getByRole("dialog", { name: "ノートの関係図" });
  await expect(
    dialog.getByRole("textbox", { name: "選択メモの参照範囲" }),
  ).toHaveValue("選んだ部分");
});

test("関係図をリンクで開き、確認を取り消すか削除できる", async ({
  page,
}, info) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "削除の確認",
  });
  const { id: noteId } = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "目標メモ",
    body: "登録率30%",
    aliases: [],
  });
  const plan = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "施策メモ",
    body: "登録フロー改善",
    aliases: [],
  });
  const graph = await api<{ id: string }>(page, "relationGraph/create", {
    noteId,
    taskId,
    title: "確認用の関係図",
    sources: [{ noteId }, { noteId: plan.id }],
  });
  await page.goto(
    `/t/${taskId}/wiki/${noteId}?graph=${graph.id}#token=e2e-token`,
  );
  const dialog = page.getByRole("dialog", { name: "ノートの関係図" });
  const remove = dialog.getByRole("button", { name: "関係図を削除…" });
  await remove.click();
  await expect(
    dialog.getByText(/「確認用の関係図」を削除します。元に戻せません/),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("confirm-graph-delete.png") });
  await dialog.getByRole("button", { name: "取りやめる" }).click();
  await expect(remove).toBeVisible();
  await remove.click();
  await dialog
    .getByRole("button", { name: "関係図を削除", exact: true })
    .click();
  await expect(
    dialog.getByText("関係図「確認用の関係図」を削除しました。"),
  ).toBeVisible();
  expect(
    (await api<{ body: string }>(page, "wiki/get", { id: noteId })).body,
  ).toBe("登録率30%");
});

test("閲覧・編集・サイドノート・別ウィンドウの関係図を正しい対象から開く（#1081）", async ({
  page,
}, info) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const { id: taskId } = await api<{ id: string }>(page, "tasks/create", {
    name: "ノート関係図パレット",
  });
  const note = await api<{ id: string }>(page, "wiki/create", {
    taskId,
    title: "メインノート",
    aliases: [],
    body: "サイドノート を参照する",
  });
  await api(page, "wiki/create", {
    taskId,
    title: "サイドノート",
    aliases: [],
    body: "サイドの本文",
  });
  await page.goto(`/t/${taskId}/wiki/${note.id}#token=e2e-token`);
  await expect(
    page.getByRole("heading", { name: "メインノート" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "本文（Markdown）" });
  await editor.fill("サイドノート を参照する\n追記の下書き");
  const mainGraph = await openGraph(page, "メインノート");
  await page.screenshot({
    path: info.outputPath("graph-from-note-editor.png"),
  });
  await mainGraph.getByRole("button", { name: "関係図を閉じる" }).click();
  await expect(editor).toBeFocused();
  await expect(editor).toHaveValue("サイドノート を参照する\n追記の下書き");
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  const link = page
    .locator("button[data-wiki-term]")
    .filter({ hasText: "サイドノート" })
    .first();
  await link.hover();
  await page.getByRole("button", { name: "サイドパネルで開く" }).click();
  const side = page.getByRole("complementary", { name: "ノート", exact: true });
  await expect(side.getByText("サイドの本文")).toBeVisible();
  await side.getByText("サイドの本文").click();
  const sideGraph = await openGraph(page, "サイドノート");
  await sideGraph.getByRole("button", { name: "関係図を閉じる" }).click();
  // 明示的にメインを操作すれば、メイン側が対象になる。
  await page.getByRole("heading", { name: "メインノート" }).click();
  await openGraph(page, "メインノート");
  await mainGraph.getByRole("button", { name: "関係図を閉じる" }).click();

  await side.getByRole("button", { name: "編集", exact: true }).click();
  const sideEditor = side.getByRole("textbox", { name: "本文（Markdown）" });
  await sideEditor.fill("サイドの本文を編集中");
  await openGraph(page, "サイドノート");
  await sideGraph.getByRole("button", { name: "関係図を閉じる" }).click();
  await expect(sideEditor).toBeFocused();
  await expect(sideEditor).toHaveValue("サイドの本文を編集中");
  await side.getByRole("button", { name: "閲覧", exact: true }).click();
  // サイドノートを別ウィンドウに出し、そのウィンドウの実際のショートカットで開く。
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    side.getByRole("button", { name: "別ウィンドウで開く" }).click(),
  ]);
  await expect(popup.getByText("サイドの本文を編集中")).toBeVisible();
  const popupGraph = await openGraph(popup, "サイドノート");
  await expect(
    popupGraph.getByRole("textbox", { name: "新しい図の名前" }),
  ).toBeFocused();
  await expect(
    page.getByRole("dialog", { name: "ノートの関係図" }),
  ).toHaveCount(0);
  await popup.screenshot({ path: info.outputPath("graph-popout.png") });
  await popupGraph.getByRole("button", { name: "関係図を閉じる" }).click();
  await returnPopupToOpener(popup);
  await expect.poll(() => popup.isClosed()).toBe(true);
  await side.getByRole("button", { name: "ノートを閉じる" }).click();
  await openGraph(page, "メインノート");
  await mainGraph.getByRole("button", { name: "関係図を閉じる" }).click();
  await page.goto(`/t/${taskId}/wiki#token=e2e-token`);
  await expect(
    page.getByRole("navigation", { name: "ノート一覧" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  await expect(
    page
      .getByRole("dialog", { name: "コマンドパレット" })
      .getByRole("option", { name: /ノートの関係図を開く/ }),
  ).toHaveCount(0);
});
