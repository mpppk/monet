import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { pathForChat, pathForTask } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("タスク概要とセッション詳細の関連リンクは初期表示最大5件とし、残りを開ける（#784）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );

  await api.preferences.setRelatedLinkPatterns({
    patterns: ["https://fold.example.com/*"],
  });

  const task = await api.tasks.create({ name: "関連リンク件数上限の確認" });
  const created = [];
  for (let i = 1; i <= 6; i++) {
    created.push(
      await api.links.create({
        taskId: task.id,
        url: `https://example.com/doc-${i}`,
        label: `資料${i}`,
      }),
    );
  }
  const foldedByPattern = await api.links.create({
    taskId: task.id,
    url: "https://fold.example.com/log-1",
    label: "自動ログ1",
  });
  // 資料6をピン留めして先頭へ移す
  const sixth = created[5];
  if (sixth === undefined) throw new Error("資料6が作成されていません");
  await api.links.setPinned({ id: sixth.id, pinned: true });

  const chat = await api.chats.create({ taskId: task.id });

  // 1. タスク概要
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const overviewList = page.getByRole("list", { name: "関連リンク" });
  await expect(overviewList).toBeVisible();
  // 初期表示は 資料6(ピン), 資料1, 資料2, 資料3, 資料4 の 5 件。資料5 と 自動ログ1 は「他2件」の中
  await expect(overviewList.getByRole("link", { name: /資料6/ })).toBeVisible();
  await expect(overviewList.getByRole("link", { name: /資料4/ })).toBeVisible();
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeHidden();
  await expect(
    overviewList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeHidden();

  const overviewSummary = overviewList.getByText("他2件", { exact: true });
  await expect(overviewSummary).toBeVisible();
  await overviewSummary.click();
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeVisible();
  await expect(
    overviewList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeVisible();

  // 展開したリンクに対して編集・削除できる（タスク概要の編集モード）
  await page.getByRole("button", { name: "編集", exact: true }).click();
  const autoLogItem = overviewList
    .getByRole("listitem")
    .filter({ hasText: "自動ログ1" })
    .last();
  await autoLogItem.getByRole("button", { name: /削除/ }).click();
  await expect(overviewList.getByText("他1件", { exact: true })).toBeVisible();
  // 消したあとの「資料5」も依然として展開できる
  await expect(overviewList.getByRole("link", { name: /資料5/ })).toBeVisible();

  // パターン一致リンクを戻してセッション詳細を確認
  await api.links.create({
    taskId: task.id,
    url: foldedByPattern.url,
    label: "自動ログ1",
  });

  // 2. セッション詳細
  await page.goto(pathForChat(chat.id));
  await page.getByRole("button", { name: "セッション詳細" }).click();
  const detail = page.getByRole("complementary", { name: "セッション詳細" });
  const detailList = detail.getByRole("list", { name: "関連リンク" });
  await expect(detailList.getByRole("link", { name: /資料6/ })).toBeVisible();
  await expect(detailList.getByRole("link", { name: /資料5/ })).toBeHidden();
  await expect(
    detailList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeHidden();
  // セッション詳細では、6 件目以降は「もっと見る」、パターン一致は「他N件」で出す
  await detail.getByRole("button", { name: "もっと見る", exact: true }).click();
  await expect(detailList.getByRole("link", { name: /資料5/ })).toBeVisible();
  await expect(
    detailList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeHidden();
  await detailList.getByText("他1件", { exact: true }).click();
  await expect(
    detailList.getByRole("link", { name: /自動ログ1/ }),
  ).toBeVisible();
});

test("Chrome で開いている関連リンクを前面に出し、閉じられていたら通常のタブに戻す", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "Chrome の関連リンク" });
  const url = "https://example.com/pinned";
  const other = "https://example.com/folded";
  await api.preferences.setRelatedLinkPatterns({ patterns: [other] });
  const link = await api.links.create({ taskId: task.id, url, label: "資料" });
  await api.links.setPinned({ id: link.id, pinned: true });
  await api.links.create({ taskId: task.id, url: other, label: "詳細" });
  const chat = await api.chats.create({ taskId: task.id });
  await page.route("**/system/status", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json.canFocusChromeTab = true;
    await route.fulfill({ response, json: body });
  });
  let matches = [url, other];
  await page.route("**/chrome/matchOpenTabs", async (route) => {
    expect(route.request().postDataJSON().json.urls).toContain(url);
    await route.fulfill({ json: { json: matches } });
  });
  let calls = 0;
  await page.route("**/chrome/focusUrl", async (route) => {
    expect(route.request().postDataJSON().json.url).toBe(url);
    calls++;
    if (calls === 2) matches = [];
    await route.fulfill({ json: { json: calls === 1 } });
  });
  await page.context().route(url, (route) => route.fulfill({ body: "Docs" }));
  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const list = page.getByRole("list", { name: "関連リンク" });
  const icons = list.getByRole("img", { name: "Chrome で開いています" });
  await expect(icons).toHaveCount(1);
  await list.getByText("他1件").click();
  await expect(icons).toHaveCount(2);
  await list.getByRole("link", { name: /資料/ }).click();
  await expect.poll(() => calls).toBe(1);
  await expect.poll(() => page.context().pages().length).toBe(1);
  await page.goto(pathForChat(chat.id));
  await page.getByRole("button", { name: "セッション詳細" }).click();
  await expect(icons).toHaveCount(1);
  const popup = page.waitForEvent("popup");
  await list.getByRole("link", { name: /資料/ }).click();
  await expect(await popup).toHaveURL(url);
  await expect(icons).toHaveCount(0);
  matches = [url];
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(icons).toHaveCount(1);
});

test("120件超の関連リンクをタスク概要とセッション詳細で検索できる（#1019）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const task = await api.tasks.create({ name: "大規模関連リンクの検索" });
  await api.preferences.setRelatedLinkPatterns({
    patterns: ["https://fold.example.com/*"],
  });
  for (let i = 1; i <= 120; i++) {
    await api.links.create({
      taskId: task.id,
      url: `https://example.com/docs/${i}`,
      label: `資料${i}`,
    });
  }
  const pinned = await api.links.create({
    taskId: task.id,
    url: "https://example.com/important",
    label: "API 設計資料",
    description: "認証 フロー",
  });
  await api.links.setPinned({ id: pinned.id, pinned: true });
  const folded = await api.links.create({
    taskId: task.id,
    url: "https://fold.example.com/issues/1019",
    label: "API 関連ログ",
    description: "認証フローの結果",
  });
  const other = await api.tasks.create({ name: "別の関連リンク" });
  await api.links.create({
    taskId: other.id,
    url: "https://example.com/other",
    label: "API 別タスク",
  });
  const chat = await api.chats.create({ taskId: task.id });

  await page.goto(`${pathForTask(task.id)}#token=e2e-token`);
  const list = page.getByRole("list", { name: "関連リンク" });
  const searchButton = page.getByRole("button", { name: "関連リンクを検索" });
  const input = page.getByRole("searchbox", { name: "関連リンクの検索語" });
  await expect(list.getByText("他117件", { exact: true })).toBeVisible();
  await searchButton.click();
  await expect(input).toBeFocused();
  await input.fill("api 認証");
  await expect(page.getByText("2件 / 122件", { exact: true })).toBeVisible();
  await expect(list.getByRole("link")).toHaveCount(2);
  await expect(list.getByRole("link").first()).toHaveAttribute(
    "href",
    pinned.url,
  );
  await expect(list.getByRole("link").last()).toHaveAttribute(
    "href",
    folded.url,
  );
  await input.fill("docs/120");
  await expect(list.getByRole("link")).toHaveCount(1);
  await expect(list.getByRole("link").first()).toHaveAttribute(
    "href",
    "https://example.com/docs/120",
  );

  await input.fill("別タスク");
  await expect(
    list.getByText("一致する関連リンクがありません。"),
  ).toBeVisible();
  await expect(page.getByText("0件 / 122件", { exact: true })).toBeVisible();
  await input.fill("1019");
  await expect(list.getByRole("link").first()).toHaveAttribute(
    "href",
    folded.url,
  );
  await page
    .context()
    .route(folded.url, (route) => route.fulfill({ body: "Log" }));
  const popup = page.waitForEvent("popup");
  await list.getByRole("link").first().click();
  const tab = await popup;
  await expect(tab).toHaveURL(folded.url);
  await tab.close();

  await input.fill("API 関連ログ");
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await list.getByRole("button", { name: "「API 関連ログ」を編集" }).click();
  const form = list.getByRole("listitem");
  const title = form.getByRole("textbox", { name: "表示名（任意）" });
  await title.fill("変更後のログ");
  // 検索を閉じるとフォームがアンマウントされるため、編集中は検索を固定する。
  await expect(searchButton).toBeDisabled();
  await expect(input).toBeDisabled();
  await expect(title).toHaveValue("変更後のログ");
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    list.getByText("一致する関連リンクがありません。"),
  ).toBeVisible();
  await expect(input).toBeEnabled();
  await input.fill("変更後のログ");
  await expect(list.getByRole("link")).toHaveCount(1);
  if (process.env.MONET_LINK_SEARCH_SCREENSHOT) {
    await page.screenshot({ path: process.env.MONET_LINK_SEARCH_SCREENSHOT });
  }
  await input.press("Escape");
  await expect(input).toHaveCount(0);
  await expect(list.getByText("他117件", { exact: true })).toBeVisible();

  await page.goto(pathForChat(chat.id));
  await page.getByRole("button", { name: "セッション詳細" }).click();
  const detail = page.getByRole("complementary", { name: "セッション詳細" });
  const detailList = detail.getByRole("list", { name: "関連リンク" });
  await detail.getByRole("button", { name: "関連リンクを検索" }).click();
  const detailInput = detail.getByRole("searchbox", {
    name: "関連リンクの検索語",
  });
  await detailInput.fill("認証");
  await expect(detail.getByText("2件 / 122件", { exact: true })).toBeVisible();
  await expect(detailList.getByRole("link").first()).toHaveAttribute(
    "href",
    pinned.url,
  );
  await expect(detailList.getByRole("link").last()).toHaveAttribute(
    "href",
    folded.url,
  );
  await detailInput.press("Escape");
  await expect(detail).toBeVisible();
  await expect(detailInput).toHaveCount(0);
  await expect(detailList.getByText("他1件", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "関連リンクを検索" }).click();
  await detailInput.fill("認証");
  await api.links.update({
    id: folded.id,
    url: folded.url,
    label: "更新したログ",
    description: "別の説明",
  });
  await expect(detail.getByText("1件 / 122件", { exact: true })).toBeVisible({
    timeout: 10_000,
  });
  await detailInput.fill("更新したログ");
  await expect(detailList.getByRole("link").first()).toHaveAttribute(
    "href",
    folded.url,
  );
  await detail
    .getByRole("button", { name: "関連リンクの検索をクリア" })
    .click();
  await expect(detailInput).toHaveCount(0);
  await expect(detailList.getByText("他1件", { exact: true })).toBeVisible();

  await page.goto(pathForTask(task.id));
  await searchButton.click();
  await input.fill("認証");
  const otherOverview = page.getByRole("button", {
    name: "「別の関連リンク」の概要を開く",
    exact: true,
  });
  await page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("div.group")
    .filter({
      has: page.locator('[aria-label="「別の関連リンク」の概要を開く"]'),
    })
    .hover();
  await otherOverview.click();
  await expect(page).toHaveURL(new RegExp(`/t/${other.id}$`));
  await expect(
    page.getByRole("searchbox", { name: "関連リンクの検索語" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveCount(1);
  await expect(
    page.getByRole("list", { name: "関連リンク" }).getByRole("link"),
  ).toHaveAttribute("href", "https://example.com/other");
});
