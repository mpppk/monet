import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

// 既定（設定なし）の編集の方式を確かめるので、fixtures の Markdown の設定を外す
test.use({ noteEditorMode: null });

const apiPost = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const res = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { json: T }).json;
};

test("ノートを表示と同じ見た目のまま編集でき、変えていない部分の Markdown は元の書き方のまま保存する", async ({
  page,
}) => {
  await page.goto(`/#token=${TOKEN}`);
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const externalImages: string[] = [];
  page.on("request", (request) => {
    if (request.url().startsWith("https://example.com/")) {
      externalImages.push(request.url());
    }
  });

  const task = await apiPost<{ id: string }>(page, "tasks/create", {
    name: `見たまま編集-${Date.now()}`,
  });
  const body = [
    "## 手順",
    "",
    "最初の段落。",
    "",
    "* 星の箇条書き",
    "* 二つ目",
    "",
    "__下線の太字__ の段落",
    "",
    "| 列A | 列B |",
    "|---|---|",
    "| 1 | 2 |",
    "",
    "![構成図](https://example.com/diagram.png)",
    "",
  ].join("\n");
  const note = await apiPost<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "見たまま編集のノート",
    aliases: [],
    body,
  });

  await page.goto(`/t/${task.id}/wiki/${note.id}`);
  await page.getByRole("button", { name: "編集", exact: true }).click();

  // 既定は「見たまま」。見出し・リスト・表を、表示と同じ要素のまま編集できる
  await expect(
    page.getByRole("button", { name: "見たまま", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const editor = page.getByRole("textbox", { name: "本文", exact: true });
  await expect(editor.getByRole("heading", { name: "手順" })).toBeVisible();
  await expect(editor.getByRole("listitem")).toHaveCount(2);
  await expect(editor.getByRole("table")).toBeVisible();
  // 外部の画像は編集中も読み込まない
  await expect(editor.locator("[data-external-image]")).toHaveText("構成図");
  await expect(editor.locator('img[src^="https://"]')).toHaveCount(0);

  // 段落に書き足し、Markdown の記法（## ）で見出しを作る
  await editor.getByText("最初の段落。").click();
  await page.keyboard.press("End");
  await page.keyboard.type("書き足した。");
  await page.keyboard.press("Enter");
  await page.keyboard.type("## 追加した見出し");
  await expect(
    editor.getByRole("heading", { name: "追加した見出し" }),
  ).toBeVisible();

  // ツールバーで太字にする。⌘B（Ctrl+B）は太字にし、サイドバーは開閉しない
  await page.keyboard.press("Enter");
  await page.keyboard.type("強調する語");
  for (let i = 0; i < "強調する語".length; i++) {
    await page.keyboard.press("Shift+ArrowLeft");
  }
  const bold = page.getByRole("button", { name: "太字", exact: true });
  await bold.click();
  await expect(bold).toHaveAttribute("aria-pressed", "true");
  // ボタンを押しても選択範囲は残る
  await page.keyboard.press("ControlOrMeta+b");
  await expect(bold).toHaveAttribute("aria-pressed", "false");
  await expect(
    page.getByRole("navigation", { name: "スレッド一覧" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+b");
  await expect(bold).toHaveAttribute("aria-pressed", "true");

  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "追加した見出し" }),
  ).toBeVisible();
  const saved = await apiPost<{ body: string }>(page, "wiki/get", {
    id: note.id,
  });
  // 書き換えた段落と足したブロックのほかは、元の書き方（* の箇条書き・__ の太字・表）のまま
  expect(saved.body).toBe(
    [
      "## 手順",
      "",
      "最初の段落。書き足した。",
      "",
      "## 追加した見出し",
      "",
      "**強調する語**",
      "",
      "* 星の箇条書き",
      "* 二つ目",
      "",
      "__下線の太字__ の段落",
      "",
      "| 列A | 列B |",
      "|---|---|",
      "| 1 | 2 |",
      "",
      "![構成図](https://example.com/diagram.png)",
      "",
    ].join("\n"),
  );
  expect(externalImages).toEqual([]);

  // 「Markdown」に切り替えると Markdown のテキストを編集でき、選んだ方式は次の編集でも使う
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const source = page.getByRole("textbox", { name: "本文（Markdown）" });
  await expect(source).toHaveValue(saved.body);
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await expect(source).toBeVisible();
  await source.fill("# 書き直した本文\n\n- [ ] やること");

  // 見たままに戻すと、Markdown で書いた内容がそのまま書式付きで出る
  await page.getByRole("button", { name: "見たまま", exact: true }).click();
  await expect(
    editor.getByRole("heading", { name: "書き直した本文" }),
  ).toBeVisible();
  const checkbox = editor.getByRole("checkbox", { name: "やること" });
  await expect(checkbox).not.toBeChecked();
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "書き直した本文" }),
  ).toBeVisible();
  expect(
    (await apiPost<{ body: string }>(page, "wiki/get", { id: note.id })).body,
  ).toBe("# 書き直した本文\n\n- [x] やること");
});

test("長いノートの本文の左右端は閲覧・見たまま・Markdown で揃う（#979）", async ({
  page,
}) => {
  const task = await apiPost<{ id: string }>(page, "tasks/create", {
    name: "本文幅",
  });
  const note = await apiPost<{ id: string }>(page, "wiki/create", {
    taskId: task.id,
    title: "観察記録",
    aliases: [],
    body: "窓辺に置いた鉢から新しい葉が出てきました。朝の光に透かすと細い葉脈が見えます。".repeat(
      100,
    ),
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=${TOKEN}`);
  const edges = (element: Element) => {
    const style = getComputedStyle(element);
    return [
      element.getBoundingClientRect().left +
        element.clientLeft +
        parseFloat(style.paddingLeft),
      element.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight),
    ];
  };
  const paragraph = page.locator("[data-wiki-page-body] p").first();
  const expected = await paragraph.evaluate(edges);
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "本文", exact: true });
  await editor.focus();
  expect(await editor.locator("p").first().evaluate(edges)).toEqual(expected);
  await page.getByRole("button", { name: "Markdown", exact: true }).click();
  const markdown = page.getByRole("textbox", { name: "本文（Markdown）" });
  await expect(markdown).toBeFocused();
  expect(await markdown.evaluate(edges)).toEqual(expected);
});
