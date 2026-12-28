import { expect, type Page, test } from "./fixtures.ts";

const TOKEN = "e2e-token";
const openSettings = async (page: Page) => {
  await page
    .getByRole("complementary", { name: "サイドバー" })
    .getByRole("button", { name: "設定", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "一般" }).click();
  return page.getByRole("dialog", { name: "一般" });
};
const mockStatus = (page: Page, status: Record<string, unknown>) =>
  page.route("**/orpc/chrome/extension/status", (route) =>
    route.fulfill({
      json: {
        json: {
          state: "installed",
          version: "1.2.3",
          bundled: "1.2.3",
          dir: "/data/monet/chrome",
          canOpen: true,
          updatedTo: null,
          ...status,
        },
      },
    }),
  );

test("設定から Chrome 拡張を導入し、接続用の URL を画面に出さずにコピーする", async ({
  page,
  baseURL,
}) => {
  // クリップボードは並列のテストと共有なので、取り合わないようページの中に書き込む
  await page.addInitScript(() => {
    let copied = "";
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          copied = text;
        },
        readText: async () => copied,
      },
    });
  });
  await page.goto(`/#token=${TOKEN}`);
  const section = (await openSettings(page)).getByRole("region", {
    name: "Chrome 拡張",
  });
  await section.getByRole("button", { name: "導入", exact: true }).click();
  await expect(section.getByText("導入済み（v1.2.3）")).toBeVisible();
  await expect(
    section.getByText("右上の「デベロッパー モード」をオンにします。"),
  ).toBeVisible();
  await section.getByRole("button", { name: "Chrome で開く" }).click();
  await section.getByRole("button", { name: "Finder で表示" }).click();
  await expect(section.getByRole("alert")).toHaveCount(0);

  const clipboard = () => page.evaluate(() => navigator.clipboard.readText());
  await section.getByRole("button", { name: "パスをコピー" }).click();
  await expect(
    section.getByText("フォルダのパスをコピーしました。"),
  ).toBeVisible();
  expect(await clipboard()).toMatch(/\/monet\/chrome$/);

  await section.getByRole("button", { name: "接続用の URL をコピー" }).click();
  await expect(
    section.getByText("接続用の URL をコピーしました。"),
  ).toBeVisible();
  expect(await clipboard()).toBe(`${baseURL}/#token=${TOKEN}`);
  await expect(section.getByText("他人に共有しないでください")).toBeVisible();
  expect(await page.content()).not.toContain(TOKEN);
});

test("更新があれば画面から更新でき、管理対象外のフォルダには導入しない", async ({
  page,
}) => {
  await mockStatus(page, { state: "outdated", version: "1.0.0" });
  await page.route("**/orpc/chrome/extension/install", (route) =>
    route.fulfill({
      status: 400,
      json: {
        json: {
          defined: false,
          code: "BAD_REQUEST",
          status: 400,
          message: "退避先が使用中です。",
        },
      },
    }),
  );
  await page.goto(`/#token=${TOKEN}`);
  let dialog = await openSettings(page);
  await expect(dialog.getByText("更新あり（v1.0.0 → v1.2.3）")).toBeVisible();
  const update = dialog.getByRole("button", { name: "更新", exact: true });
  await update.click();
  await expect(dialog.getByText("退避先が使用中です。")).toBeVisible();
  await page.unroute("**/orpc/chrome/extension/install");
  await update.click();
  await expect(dialog.getByText("v1.2.3 に更新しました。")).toBeVisible();

  await mockStatus(page, { state: "unmanaged", version: null });
  await page.reload();
  dialog = await openSettings(page);
  await expect(
    dialog.getByText("monet が管理していないフォルダがあります"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "導入", exact: true }),
  ).toHaveCount(0);
});

test("起動時に更新した知らせは、閉じると開き直しても出ない", async ({
  page,
}) => {
  let updatedTo: string | null = "1.2.3";
  await page.route("**/orpc/chrome/extension/status", (route) =>
    route.fulfill({
      json: {
        json: {
          state: "installed",
          version: "1.2.3",
          bundled: "1.2.3",
          dir: "/data/monet/chrome",
          canOpen: true,
          updatedTo,
        },
      },
    }),
  );
  await page.route("**/orpc/chrome/extension/dismissUpdate", (route) => {
    updatedTo = null;
    return route.fulfill({ json: {} });
  });
  await page.goto(`/#token=${TOKEN}`);
  const notice = page.getByRole("status", { name: "Chrome 拡張の更新" });
  await expect(notice).toContainText("Chrome 拡張を v1.2.3 に更新しました");
  await expect(notice).toContainText("もう一度接続してください");
  // 知らせを閉じなくても、スレッドの入力欄を操作できる
  await page.keyboard.press("Control+n");
  const composer = page.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("下書き");
  await page
    .getByRole("button", { name: "送信", exact: true })
    .click({ trial: true });
  await notice
    .getByRole("button", { name: "Chrome 拡張の更新の知らせを閉じる" })
    .click();
  await expect(notice).toHaveCount(0);
  const loaded = page.waitForResponse("**/orpc/chrome/extension/status");
  await page.reload();
  await loaded;
  await expect(notice).toHaveCount(0);
});

test("LAN 接続の画面には、Chrome 拡張の欄も知らせも出さない", async ({
  page,
}) => {
  await page.route("**/orpc/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.canManageChromeExtension = false;
    await route.fulfill({ response, json: body });
  });
  let requested = false;
  await page.route("**/orpc/chrome/extension/**", (route) => {
    requested = true;
    return route.continue();
  });
  await page.goto(`/#token=${TOKEN}`);
  const dialog = await openSettings(page);
  await expect(dialog.getByText("自動バックアップを有効にする")).toBeVisible();
  await expect(dialog.getByRole("region", { name: "Chrome 拡張" })).toHaveCount(
    0,
  );
  expect(requested).toBe(false);
});

test("Cookie だけで開いた画面では、接続用の URL をコピーできない", async ({
  page,
  context,
}) => {
  await page.goto(`/#token=${TOKEN}`);
  await openSettings(page);
  const tab = await context.newPage();
  await tab.goto("/");
  const dialog = await openSettings(tab);
  await expect(
    dialog.getByText("この画面では接続用の URL を取得できません。"),
  ).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "接続用の URL をコピー" }),
  ).toBeDisabled();
});
