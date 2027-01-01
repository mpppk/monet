import { tmpdir } from "node:os";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

/** 変換に使われたキーの keydown を送る（実機の macOS 日本語入力で記録した値に合わせる）。 */
const imeKey = (input: Locator, key: string, isComposing: boolean) =>
  input.evaluate(
    (element, init) => {
      element.dispatchEvent(
        new KeyboardEvent("keydown", {
          ...init,
          keyCode: 229,
          bubbles: true,
          cancelable: true,
        }),
      );
    },
    { key, isComposing },
    { timeout: 5_000 },
  );

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};

for (const { browser, isComposing } of [
  { browser: "Chromium（compositionend の前に keydown）", isComposing: true },
  { browser: "WebKit（compositionend の後に keydown）", isComposing: false },
]) {
  test(`コマンドパレットは変換確定の Enter・取り消しの Esc では動かず、次の Enter で実行する: ${browser}`, async ({
    page,
  }) => {
    await page.goto("/#token=e2e-token");
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    const search = palette.getByRole("combobox");
    await expect(page.locator("aside").first()).toBeVisible();
    const before = page.url();
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("タスク一覧");
    await expect(palette.getByRole("option", { selected: true })).toContainText(
      "タスク一覧",
    );

    await imeKey(search, "Enter", isComposing);
    await imeKey(search, "Escape", isComposing);
    // 閉じるアニメーションや実行の遅れを見落とさないよう、入力を続けられることまで確かめる
    await search.press("End");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("タスク一覧");
    expect(page.url()).toBe(before);

    // 確定した直後の、ふつうの Enter では実行する
    await search.press("Enter");
    await expect(palette).toHaveCount(0);
    await expect(page).toHaveURL(/\/tasks$/);
  });

  test(`「CoSを開く」の環境選択は変換確定の Enter では進まず、次の Enter で選んだ環境を開く: ${browser}`, async ({
    page,
  }) => {
    const suffix = crypto.randomUUID().slice(0, 6);
    const create = (name: string) =>
      api<{ id: string }>(page, "environments/create", {
        name: `${name}-${suffix}`,
        directories: [tmpdir()],
      });
    const current = await create("現在");
    const other = await create("別");
    const task = await api<{ id: string }>(page, "tasks/create", {
      name: `変換確定-${suffix}`,
      environmentId: current.id,
    });
    const opened: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("environments/openCos")) {
        opened.push(request.url());
      }
    });
    await page.goto(`/t/${task.id}#token=e2e-token`);
    await expect(
      page.getByRole("heading", { name: `変換確定-${suffix}` }),
    ).toBeVisible();
    const before = page.url();
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    const search = palette.getByRole("combobox");
    const selected = palette.getByRole("option", { selected: true });

    // 1 段目: 変換確定では環境の一覧に進まない
    await page.keyboard.press("ControlOrMeta+K");
    await search.fill("CoSを開く");
    await expect(selected).toHaveText("CoSを開く");
    await imeKey(search, "Enter", isComposing);
    await search.press("End");
    await expect(search).toHaveAccessibleName("コマンドを検索");
    await expect(search).toHaveValue("CoSを開く");
    await search.press("Enter");
    await expect(search).toHaveAccessibleName("CoSを開く: 候補を検索");

    // 2 段目: 変換確定では環境を選ばず、次の Enter で絞り込んだ環境を開く
    await search.fill(`別-${suffix}`);
    await expect(selected).toHaveText(`別-${suffix}`);
    await imeKey(search, "Enter", isComposing);
    await search.press("End");
    await expect(search).toHaveValue(`別-${suffix}`);
    expect(opened).toEqual([]);
    expect(page.url()).toBe(before);
    await search.press("Enter");
    await expect(palette).toHaveCount(0);
    const cos = await api<{ id: string }>(page, "environments/openCos", {
      id: other.id,
    });
    await expect(page).toHaveURL(new RegExp(`/c/${cos.id}$`));
  });
}
