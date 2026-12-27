import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const post = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};

const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const composer = (page: Page) =>
  side(page).getByRole("textbox", { name: "サイドチャットのメッセージ" });

// OS に依存せず、起動直前の URL とターゲットを確認する。
const mockSlack = async (page: Page) => {
  await page.evaluate(() => {
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.protocol !== "slack:") return click.call(this);
      document.body.dataset.slack = `${this.target} ${this.href}`;
    };
  });
};

const mockChrome = async (page: Page) => {
  const calls: string[] = [];
  await page.route("**/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.canFocusChromeTab = true;
    await route.fulfill({ response, json: body });
  });
  await page.route("**/chrome/focusUrl", async (route) => {
    calls.push(route.request().postDataJSON().json.url);
    await route.fulfill({ json: { json: true } });
  });
  return calls;
};

test("ノート、サイドチャット、別窓の Markdown から同じタブに移動する", async ({
  page,
}) => {
  const calls = await mockChrome(page);
  const url = "https://example.org/doc?q=1#part";
  const link = `[資料](${url}) [連絡](https://team.slack.com/archives/C123)`;
  const task = await post(page, "tasks/create", { name: "リンクのテスト" });
  const note = await post(page, "wiki/create", {
    taskId: task.id,
    title: "タブの再利用",
    aliases: [],
    body: link,
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  const doc = page.getByRole("link", { name: "資料" });
  const confirm = (p: Page) =>
    p
      .getByRole("dialog", { name: "外部リンクを開く" })
      .getByRole("link", { name: "開く" });
  const checkSlack = async (p: Page) => {
    await mockSlack(p);
    await p.getByRole("link", { name: "連絡", exact: true }).last().click();
    await confirm(p).click();
    await expect(p.locator("body")).toHaveAttribute(
      "data-slack",
      "_self slack://channel?id=C123",
    );
    await p.evaluate(() => delete document.body.dataset.slack);
  };
  await checkSlack(page);
  await doc.press("Enter");
  await expect(confirm(page)).toBeVisible();
  expect(calls).toEqual([]);
  await confirm(page).press("Enter");
  await expect.poll(() => calls.length).toBe(1);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await composer(page).fill(link);
  await composer(page).press("Enter");
  const answer = (p: Page) =>
    side(p)
      .locator("[data-assistant-message]")
      .getByRole("link", { name: "資料" });
  await answer(page).click();
  await confirm(page).click();
  await expect.poll(() => calls.length).toBe(2);
  await checkSlack(page);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  await checkSlack(popup);
  await answer(popup).click();
  await confirm(popup).click();
  await expect.poll(() => calls).toEqual([url, url, url]);
  expect(page.context().pages()).toHaveLength(2);
  await returnPopupToOpener(popup);
});

test("メインの回答の Slack 出典はアプリで開き、Web・Cosense はタブを照合する", async ({
  page,
}) => {
  const calls = await mockChrome(page);
  const task = await post(page, "tasks/create", { name: "出典" });
  const { chatId } = await post(page, "chats/start", {
    taskId: task.id,
    chatId: crypto.randomUUID(),
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "出典を付けて答えて" }],
    },
  });
  await page.goto(`/c/${chatId}#token=e2e-token`);
  await mockSlack(page);
  const badges = page.locator("[data-assistant-message] a[data-citation]");
  const urls: string[] = [];
  for (let i = 0; i < 3; i++) {
    const badge = badges.nth(i);
    const href = await badge.evaluate((a: HTMLAnchorElement) => a.href);
    await badge.dblclick();
    if (href.includes(".slack.com/")) {
      await expect(page.locator("body")).toHaveAttribute(
        "data-slack",
        "_self slack://channel?id=C1&message=1700000000.000100",
      );
    } else {
      urls.push(href);
      await expect.poll(() => calls.length).toBe(urls.length);
    }
  }
  expect(calls).toEqual(urls);
  expect(page.context().pages()).toHaveLength(1);
});

test("未表示のタブもクリック時に照合し、API とポップアップが使えなくてもリンクを開く", async ({
  page,
}) => {
  const calls = await mockChrome(page);
  const task = await post(page, "tasks/create", { name: "表示後に開いたタブ" });
  const url = "https://example.org/fallback";
  await post(page, "links/create", {
    taskId: task.id,
    url,
    label: "外部ページ",
  });
  await page.route("**/chrome/matchOpenTabs", (r) =>
    r.fulfill({ json: { json: [] } }),
  );
  await page
    .context()
    .route(url, (r) =>
      r.fulfill({ body: "opened", contentType: "text/plain" }),
    );
  await page.goto(`/t/${task.id}#token=e2e-token`);
  const link = page.getByRole("link", { name: /外部ページ/ });
  await link.click();
  await expect.poll(() => calls).toEqual([url]);
  // ブラウザ固有のタブの開き方に依存せず、アプリが既定動作を奪っていないことを確認する。
  for (const modifier of ["ctrlKey", "metaKey", "altKey", "shiftKey"]) {
    const prevented = await link.evaluate((anchor, key) => {
      let intercepted = true;
      anchor.ownerDocument.addEventListener(
        "click",
        (event) => {
          intercepted = event.defaultPrevented;
          event.preventDefault();
        },
        { once: true },
      );
      anchor.dispatchEvent(
        new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          [key]: true,
        }),
      );
      return intercepted;
    }, modifier);
    expect(prevented).toBe(false);
  }
  expect(calls).toEqual([url]);
  await page.route("**/chrome/focusUrl", (r) => r.abort());
  await page.evaluate(() => {
    window.open = () => null;
  });
  await link.press("Enter");
  await expect(page).toHaveURL(url);
  expect(page.context().pages()).toHaveLength(1);
});
