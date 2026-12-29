import { CODEX_COMPUTER_USE_FIXTURE_MODEL } from "../helpers/codex-computer-use-fixture.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const CALC = "com.apple.calculator";
const NOTES = "com.apple.Notes";

const rpc = async (page: Page, path: string, json: unknown) => {
  const response = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(response.ok()).toBe(true);
  return (await response.json()).json;
};
const createChat = (page: Page) =>
  rpc(page, "chats/create", {
    agent: "codex",
    model: CODEX_COMPUTER_USE_FIXTURE_MODEL,
  });

const main = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const side = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" }).last();
const card = (region: Locator) =>
  region.getByRole("region", { name: "ツール実行の承認" });
const press = (region: Locator, name: string) =>
  card(region).first().getByRole("button", { name, exact: true }).click();
const appsButton = (region: Locator) =>
  region.getByRole("button", { name: /^許可中のアプリ/ });

const send = async (region: Locator, text: string) => {
  const input = region.getByRole("textbox", {
    name: /^(サイドチャットの)?メッセージ$/,
  });
  const open = region.getByTestId("open-composer");
  await expect(input.or(open).first()).toBeVisible();
  if (!(await input.isVisible())) await open.click();
  await input.fill(text);
  await input.press("Enter");
};
const expectResult = async (region: Locator, text: string) => {
  await expect(region.locator("[data-assistant-message]").last()).toContainText(
    `操作の結果: ${text}`,
  );
  await expect(
    region.getByRole("button", { name: "送信", exact: true }),
  ).toBeVisible();
};

/** 今回のみ → 会話の間 → 省略 → 別のアプリ → 取り消し → 再確認。どの場所の会話でも同じ。 */
const verifyGrant = async (
  region: Locator,
  screenshot?: () => Promise<void>,
) => {
  // 今回のみの許可は、同じ回答の次の操作にも及ばない
  await send(region, `[${CALC}] [${CALC}]`);
  await expect(card(region)).toContainText(CALC);
  await screenshot?.();
  await press(region, "今回のみ許可");
  await expect(card(region)).toHaveCount(1);
  await expect(appsButton(region)).toHaveCount(0);
  await press(region, "拒否");
  await press(region, "拒否する");
  await expectResult(region, `${CALC}=accept ${CALC}=decline`);

  await send(region, `[${CALC}] [${CALC}] [${CALC}] [${NOTES}]`);
  await press(region, "この会話では許可");
  // 同じアプリは続けて許可され、別のアプリだけを確認する
  await expect(card(region)).toContainText(NOTES);
  await expect(card(region)).toHaveCount(1);
  await press(region, "この会話では許可");
  await expectResult(
    region,
    `${CALC}=accept ${CALC}=accept ${CALC}=accept ${NOTES}=accept`,
  );

  // 次の質問でも確認しない
  await send(region, `[${CALC}] [${NOTES}]`);
  await expectResult(region, `${CALC}=accept ${NOTES}=accept`);

  await appsButton(region).click();
  const list = region.getByRole("dialog", { name: "この会話で許可中のアプリ" });
  await expect(list.getByRole("listitem")).toHaveCount(2);
  await screenshot?.();
  await list
    .getByRole("button", { name: new RegExp(`${CALC}.*取り消す`) })
    .click();
  await expect(list.getByRole("listitem")).toHaveCount(1);
  await expect(list).toContainText(NOTES);
  await list.press("Escape");
  await expect(list).toHaveCount(0);

  await send(region, `[${NOTES}] [${CALC}]`);
  await expect(card(region)).toContainText(CALC);
  await press(region, "今回のみ許可");
  await expectResult(region, `${NOTES}=accept ${CALC}=accept`);
};

const popOut = async (page: Page, label: string) => {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("ポップアウト");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    palette
      .getByRole("option", {
        name: new RegExp(`${label}を別ウィンドウで開く`),
      })
      .click(),
  ]);
  return popup;
};

test("メインと分岐したサイドチャットで、アプリへのアクセスを会話ごとに許可・取り消しできる", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const chat = await createChat(page);
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  let shot = 0;
  await verifyGrant(main(page), async () => {
    await page.screenshot({ path: info.outputPath(`main-${++shot}.png`) });
  });
  // 許可はサーバにあり、読み直しても一覧に出る
  await page.reload();
  await expect(appsButton(main(page))).toContainText("1");

  // 分岐した会話は、許可済みのアプリも確認し直す
  await main(page)
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .last()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
    });
  const toolbar = main(page).getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  await send(side(page), `[${NOTES}]`);
  await expect(card(side(page))).toContainText(NOTES);
  await expect(appsButton(side(page))).toHaveCount(0);
  await press(side(page), "今回のみ許可");
  await expectResult(side(page), `${NOTES}=accept`);
  await verifyGrant(side(page));
  await expect(appsButton(main(page))).toContainText("1");
});

test("ノートについての会話で、アプリへのアクセスを許可・取り消しできる", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  const task = await rpc(page, "tasks/create", { name: "アプリの許可" });
  const note = await rpc(page, "wiki/create", {
    taskId: task.id,
    title: "操作するノート",
    aliases: [],
    body: "資料本文",
  });
  // ノートの会話を、Computer Use の確認を出す Codex で始める
  await page.route("**/orpc/wiki/ask", (route) => {
    const body = route.request().postDataJSON();
    return route.continue({
      postData: JSON.stringify({
        ...body,
        json: {
          ...body.json,
          agent: "codex",
          model: CODEX_COMPUTER_USE_FIXTURE_MODEL,
        },
      }),
    });
  });
  await page.goto(`/t/${task.id}/wiki/${note.id}#token=e2e-token`);
  await page.getByRole("button", { name: "このノートについて質問" }).click();
  await page.getByRole("menuitem", { name: "新しいチャットで質問" }).click();
  await verifyGrant(side(page));
});

test("別ウィンドウの会話でも、アプリへのアクセスを許可・取り消しできる", async ({
  page,
}, info) => {
  test.setTimeout(60_000);
  const chat = await createChat(page);
  await page.goto(`/c/${chat.id}#token=e2e-token`);
  await send(main(page), "操作なし");
  await expectResult(main(page), "なし");
  const popup = await popOut(page, "メインのチャット");
  const region = popup.locator("body");
  await verifyGrant(region, async () => {
    await popup.screenshot({ path: info.outputPath("popup.png") });
  });
  await returnPopupToOpener(popup);
  await expect(appsButton(main(page))).toContainText("1");
});
