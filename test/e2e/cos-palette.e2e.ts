import { tmpdir } from "node:os";
import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";

const api = async <T>(
  page: Page,
  path: string,
  json: Record<string, unknown>,
): Promise<T> => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: `Bearer ${TOKEN}` },
    data: { json },
  });
  expect(response.ok(), await response.text()).toBe(true);
  return ((await response.json()) as { json: T }).json;
};

const setup = async (page: Page) => {
  const suffix = crypto.randomUUID().slice(0, 6);
  const environments: { id: string; name: string }[] = [];
  for (const label of ["甲", "乙", "丙"]) {
    const name = `架空${label}-${suffix}`;
    const { id } = await api<{ id: string }>(page, "environments/create", {
      name,
      directories: [tmpdir()],
    });
    environments.push({ id, name });
  }
  const [first, middle, last] = environments;
  if (!first || !middle || !last) throw new Error("環境を作れませんでした");
  const task = await api<{ id: string }>(page, "tasks/create", {
    name: `架空タスク-${suffix}`,
    environmentId: middle.id,
  });
  return { suffix, first, middle, last, task };
};

const palette = (page: Page) =>
  page.getByRole("dialog", { name: "コマンドパレット" });

/** 「CoSを開く」をキーボードで選び、環境の一覧に進む。 */
const openList = async (page: Page) => {
  await page.keyboard.press("ControlOrMeta+K");
  const search = palette(page).getByRole("combobox");
  await search.fill("CoSを開く");
  await expect(palette(page).getByRole("option")).toHaveText(["CoSを開く"]);
  await search.press("Enter");
  await expect(search).toHaveAccessibleName("CoSを開く: 候補を検索");
  await expect(search).toHaveValue("");
  return { search, options: palette(page).getByRole("option") };
};

const openTask = async (page: Page, id: string) => {
  await page.goto(`/t/${id}#token=${TOKEN}`);
  await expect(page.getByRole("heading", { name: /架空タスク/ })).toBeVisible();
};

test("「CoSを開く」は現在の環境を先頭に環境を一覧し、選んだ環境のCoSをキーボードで開く", async ({
  page,
}, testInfo) => {
  const { suffix, first, middle, last, task } = await setup(page);
  const cosUrl = async (environmentId: string) => {
    const { id } = await api<{ id: string }>(page, "environments/openCos", {
      id: environmentId,
    });
    return new RegExp(`/c/${id}$`);
  };
  await openTask(page, task.id);

  // 作成順では 2 番目の環境でも、現在の環境なら先頭に出て、選ばれている
  let { search, options } = await openList(page);
  await expect(options.first()).toHaveText(`${middle.name} 現在の環境`);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await expect(options.filter({ hasText: "現在の環境" })).toHaveCount(1);
  await page.screenshot({ path: testInfo.outputPath("cos-palette.png") });

  // 絞り込んでも現在の環境が先頭で、残りは元の並び
  await search.fill(suffix);
  await expect(options).toHaveText([
    `${middle.name} 現在の環境`,
    first.name,
    last.name,
  ]);
  await search.press("ArrowDown");
  await search.press("ArrowDown");
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(palette(page)).toHaveCount(0);
  await expect(page).toHaveURL(await cosUrl(last.id));

  // 移った先のCoSの環境が、次は現在の環境になる
  ({ search, options } = await openList(page));
  await expect(options.first()).toHaveText(`${last.name} 現在の環境`);
  await search.fill(first.name);
  await options.click();
  await expect(page).toHaveURL(await cosUrl(first.id));

  // そのまま Enter を押すと、現在の環境のCoSを開く
  await openTask(page, task.id);
  ({ search, options } = await openList(page));
  await expect(options.first()).toHaveText(`${middle.name} 現在の環境`);
  await search.press("Enter");
  await expect(page).toHaveURL(await cosUrl(middle.id));
});

test("「CoSを開く」の環境一覧は、Backspaceで戻り、Escで何も開かずに閉じる", async ({
  page,
}) => {
  const { task } = await setup(page);
  const opened: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("environments/openCos"))
      opened.push(request.url());
  });
  await openTask(page, task.id);
  const url = page.url();

  const { search } = await openList(page);
  await search.press("Backspace");
  await expect(search).toHaveAccessibleName("コマンドを検索");
  await expect(
    palette(page).getByRole("option", { name: "CoSを開く", exact: true }),
  ).toHaveAttribute("aria-selected", "true");
  await search.press("Enter");
  await expect(search).toHaveAccessibleName("CoSを開く: 候補を検索");
  await search.press("Escape");
  await expect(palette(page)).toHaveCount(0);
  expect(page.url()).toBe(url);
  expect(opened).toEqual([]);
});

test("現在の環境が無い画面の「CoSを開く」は、元の並びで環境を一覧する", async ({
  page,
}) => {
  const { suffix, first, middle, last } = await setup(page);
  await page.goto(`/tasks#token=${TOKEN}`);
  await expect(
    page.getByRole("button", { name: first.name, exact: true }),
  ).toBeVisible();
  const { search, options } = await openList(page);
  await expect(options.filter({ hasText: "現在の環境" })).toHaveCount(0);
  await search.fill(suffix);
  await expect(options).toHaveText([first.name, middle.name, last.name]);
});
