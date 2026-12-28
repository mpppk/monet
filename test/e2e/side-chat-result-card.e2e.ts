import { randomUUID } from "node:crypto";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import { branchSummaryOf } from "../../src/chat/branch-summary.ts";
import type { Router } from "../../src/router.ts";
import { pathForChat } from "../../src/web/lib/route.ts";
import { expect, test } from "./fixtures.ts";

test("サイドチャットの結果をコンパクトにし、質問全文と引き継ぎを確認する（#1079・#1130）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const question = (text: string) => ({
    id: randomUUID(),
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
  });
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream) {
    }
  };
  const parent = await api.chats.create({});
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("親の質問") }),
  );
  const fork = (await api.chats.get({ id: parent.id })).messages.at(-1);
  if (!fork) throw new Error("分岐点がありません");
  const side = randomUUID();
  // 500 文字の開始記録には入り切らない末尾まで質問全文を読める。
  const long = question(
    `最初の質問${"調査条件を確認する。".repeat(60)}完全な質問末尾`,
  );
  await api.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId: side,
    message: long,
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await api.chat.reconnect({ chatId: side }));
  const other = randomUUID();
  const waiting = question("別のサイドチャットで承認を待つ");
  await api.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId: other,
    message: waiting,
    selectBranch: false,
    sideDelivery: true,
  });
  const short = question("二番目の質問");
  await drain(await api.chat.send({ chatId: side, message: short }));

  const data = async () =>
    (await api.chats.get({ id: parent.id })).messages.flatMap((m) => {
      const receipt = branchSummaryOf(m.parts);
      return receipt ? [{ id: m.id, receipt }] : [];
    });
  await expect
    .poll(
      async () =>
        (await data()).filter(({ receipt }) => receipt.sideChat === "completed")
          .length,
    )
    .toBe(2);
  await page.goto(`${pathForChat(parent.id)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const results = main.getByRole("region", { name: "サイドチャットの結果" });
  await expect(results).toHaveCount(1);
  await expect(results).toContainText("二番目の質問");
  const history = main.getByText("過去の結果（1件）");
  await history.click();
  await expect(results).toHaveCount(2);
  const first = results.filter({
    has: page
      .getByRole("button", { name: "送信した質問の全文" })
      .filter({ hasText: "最初の質問" }),
  });
  const second = results.filter({
    has: page
      .getByRole("button", { name: "送信した質問の全文" })
      .filter({ hasText: "二番目の質問" }),
  });
  const firstText = first.locator(":scope > [data-branch-summary-text]");
  const resultSwitch = first
    .getByRole("switch", { name: "AIのコンテキストに含める" })
    .first();
  const firstHeader = first.getByRole("button", { name: "送信した質問の全文" });
  await expect(firstText).toHaveAttribute("data-expanded", "false");
  await expect(firstText).not.toContainText("完全な質問末尾");
  if (process.env.MONET_CAPTURE_1079 === "1")
    await first.screenshot({ path: "/tmp/monet-1079-collapsed.png" });
  await expect(
    first.getByRole("button", { name: "サイドチャットを開く" }),
  ).toBeVisible();
  // 右端の「>」はサイドチャット、その左の「⌄」「⌃」は開閉で、見分けられる（#1248）
  const headerButtons = first.locator("header").getByRole("button");
  await expect(headerButtons.last()).toHaveAccessibleName(
    "サイドチャットを開く",
  );
  await expect(headerButtons.last().locator("svg")).toHaveClass(
    /lucide-chevron-right/,
  );
  await expect(headerButtons.nth(-2)).toHaveAccessibleName("結果を展開");
  await expect(headerButtons.nth(-2).locator("svg")).toHaveClass(
    /lucide-chevron-down/,
  );
  await headerButtons.last().hover();
  await expect(page.getByRole("tooltip")).toHaveText("サイドチャットで開く");
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  const starts = main.getByRole("region", {
    name: "サイドチャットで実行を開始",
  });
  await expect(starts).toHaveCount(1);
  await expect(starts).toContainText(waiting.parts[0]?.text ?? "");
  await expect(
    second.locator(":scope > [data-branch-summary-text]"),
  ).toHaveAttribute("data-expanded", "false");
  await firstHeader.hover();
  await expect(page.getByRole("tooltip")).toHaveText(long.parts[0]?.text ?? "");
  await firstHeader.focus();
  await page.mouse.move(0, 0);
  await expect(page.getByRole("tooltip")).toHaveText(long.parts[0]?.text ?? "");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await expect(resultSwitch).toHaveAttribute("aria-checked", "false");
  await resultSwitch.click();
  await expect(resultSwitch).toHaveAttribute("aria-checked", "true");
  await first.getByRole("button", { name: "結果を展開" }).press("Enter");
  await expect(firstText).toContainText("完全な質問末尾");
  await expect(
    first.getByRole("button", { name: "結果を折りたたむ" }).locator("svg"),
  ).toHaveClass(/lucide-chevron-up/);
  if (process.env.MONET_CAPTURE_1079 === "1")
    await first.screenshot({ path: "/tmp/monet-1079-expanded.png" });
  await expect(resultSwitch).toHaveAttribute("aria-checked", "true");
  await first.getByRole("button", { name: "結果を折りたたむ" }).click();
  await expect(firstText).toHaveAttribute("data-expanded", "false");
  const detail = first.getByText("開始記録の設定", { exact: true });
  await expect(detail).toHaveCount(0);
  await expect(firstText).toContainText("要約（");
  await firstText.click();
  await expect(firstText).toContainText("完全な質問末尾");
  await first.getByRole("button", { name: "結果を折りたたむ" }).click();
  await expect(detail).toHaveCount(0);

  // 更新に失敗しても前状態と折りたたみは維持される。
  const route = "**/orpc/chats/setSideChatReceiptIncluded";
  let finishFailure = () => {};
  const gate = new Promise<void>((resolve) => {
    finishFailure = resolve;
  });
  await page.route(route, async (request) => {
    await gate;
    await request.fulfill({ status: 500, body: "{}" });
  });
  try {
    await resultSwitch.click();
    await expect(resultSwitch).toBeDisabled();
    await expect(resultSwitch).toHaveAttribute("aria-checked", "true");
  } finally {
    finishFailure();
  }
  await expect(first.getByRole("alert")).toContainText(
    "設定を更新できませんでした",
  );
  await expect(resultSwitch).toHaveAttribute("aria-checked", "true");
  await page.unroute(route);
  await resultSwitch.click();
  await expect(resultSwitch).toHaveAttribute("aria-checked", "false");
  await expect(firstText).toHaveAttribute("data-expanded", "false");
  if (process.env.MONET_CAPTURE_1079 === "1")
    await first.screenshot({ path: "/tmp/monet-1079-excluded.png" });
  await expect(
    second.locator(":scope > [data-branch-summary-text]"),
  ).toHaveAttribute("data-expanded", "false");

  // 旧カード相当のレスポンスでも質問IDから全文を取得する（元サイドチャット API は実データ）。
  let sourceUnavailable = false;
  await page.route("**/orpc/chats/get", async (request) => {
    const response = await request.fetch();
    const body = await response.json();
    if (sourceUnavailable && body.json?.chat?.id === side) {
      return request.fulfill({ status: 404, body: "{}" });
    }
    if (body.json?.chat?.id === parent.id) {
      for (const message of body.json.messages) {
        for (const part of message.parts) {
          if (part.type === "data-branch-summary")
            delete part.data.questionText;
        }
      }
    }
    await request.fulfill({ response, json: body });
  });
  await page.reload();
  await history.click();
  await expect(resultSwitch).toHaveAttribute("aria-checked", "false");
  await expect(firstText).toHaveAttribute("data-expanded", "false");
  await firstHeader.click();
  await expect(page.getByRole("tooltip")).toHaveText(long.parts[0]?.text ?? "");
  await page.keyboard.press("Escape");
  await expect(detail).toHaveCount(0);
  sourceUnavailable = true;
  await page.reload();
  await history.click();
  await firstHeader.focus();
  await expect(page.getByRole("tooltip")).toContainText(
    "開始記録の抜粋（全文を取得できませんでした）",
  );
  await expect(page.getByRole("tooltip")).not.toContainText("完全な質問末尾");
  await page.keyboard.press("Escape");
  await page.unroute("**/orpc/chats/get");

  const saved = await data();
  const firstResult = saved.find(
    ({ receipt }) =>
      receipt.sideChat === "completed" && receipt.fromMessageId === long.id,
  );
  const firstStart = saved.find(
    ({ receipt }) =>
      receipt.sideChat === "started" && receipt.fromMessageId === long.id,
  );
  expect(firstStart?.receipt.includeInContext).toBeUndefined();
  expect(firstResult?.receipt.includeInContext).toBe(false);
  expect(firstResult?.receipt.questionText).toBe(long.parts[0]?.text);
  expect(
    saved.filter(({ receipt }) => receipt.sideChat === "started"),
  ).toHaveLength(2);
  // 未完了・停止した別実行は開始記録を残す。
  await api.chat.stop({ chatId: other });
  await expect(
    starts.filter({ hasText: waiting.parts[0]?.text ?? "" }),
  ).toBeVisible();
  // 台本はAI入力に「承認」が含まれると承認待ちになる。停止した実行は
  // 親の追加質問に渡さず、継承したカードの読取専用表示を確認する。
  const waitingReceipt = saved.find(
    ({ receipt }) =>
      receipt.sideChat === "started" && receipt.fromMessageId === waiting.id,
  );
  if (!waitingReceipt) throw new Error("別実行の開始記録なし");
  await api.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: waitingReceipt.id,
    includeInContext: false,
  });
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("親の続き") }),
  );
  const branchPoint = (await api.chats.get({ id: parent.id })).messages.at(-1);
  if (!branchPoint) throw new Error("分岐点なし");
  const inherited = randomUUID();
  await api.chat.branch({
    parentId: parent.id,
    messageId: branchPoint.id,
    branchId: inherited,
    message: question("引き継いだ会話"),
    selectBranch: false,
  });
  await drain(await api.chat.reconnect({ chatId: inherited }));
  await page.goto(`${pathForChat(inherited)}#token=e2e-token`);
  await history.click();
  await expect(resultSwitch).toBeDisabled();
  await expect(resultSwitch).toHaveAttribute("aria-checked", "false");
  await expect(detail).toHaveCount(0);
});

test("逆順で完了した結果は途中の発言をまたいで開始位置に収まり、履歴は動かない（#1130）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const question = (text: string) => ({
    id: randomUUID(),
    role: "user" as const,
    parts: [{ type: "text" as const, text }],
  });
  const drain = async (stream: AsyncIterable<unknown>) => {
    for await (const _ of stream) {
    }
  };
  const parent = await api.chats.create({});
  await drain(
    await api.chat.send({ chatId: parent.id, message: question("親の質問") }),
  );
  const fork = (await api.chats.get({ id: parent.id })).messages.at(-1);
  if (!fork) throw new Error("分岐点がありません");

  const slow = randomUUID();
  const fast = randomUUID();
  await api.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId: slow,
    message: question("ゆっくり最初の調査"),
    selectBranch: false,
    sideDelivery: true,
  });
  const history = async () => (await api.chats.get({ id: parent.id })).messages;
  const start = (await history()).at(-1);
  if (!start || branchSummaryOf(start.parts)?.sideChat !== "started")
    throw new Error("開始記録なし");
  await api.chats.setSideChatReceiptIncluded({
    id: parent.id,
    messageId: start.id,
    includeInContext: false,
  });
  const middle = question("途中の発言");
  await drain(await api.chat.send({ chatId: parent.id, message: middle }));
  await api.chat.branch({
    parentId: parent.id,
    messageId: fork.id,
    branchId: fast,
    message: question("二番目の調査"),
    selectBranch: false,
    sideDelivery: true,
  });
  await drain(await api.chat.reconnect({ chatId: fast }));
  await drain(await api.chat.reconnect({ chatId: slow }));
  const original = (await history()).flatMap((m) => {
    const data = branchSummaryOf(m.parts);
    return data?.sideChat === "completed" ? [data.sourceChatId] : [];
  });
  expect(original).toEqual([fast, slow]);
  await page.setViewportSize({ width: 390, height: 850 });
  await page.goto(`${pathForChat(parent.id)}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const order = main.locator(
    `[data-side-chat-receipt], [data-message-id="${middle.id}"]`,
  );
  await expect(order).toHaveCount(3);
  await expect(order.nth(0)).toContainText("最初の調査");
  await expect(order.nth(1)).toContainText("途中の発言");
  await expect(order.nth(2)).toContainText("二番目の調査");
  await expect(order.first().getByRole("switch")).toHaveAttribute(
    "aria-checked",
    "false",
  );
  await page.reload();
  await expect(order.first()).toContainText("最初の調査");
  expect(
    await order.first().evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  // 狭い幅でも、右端の「>」からサイドチャットを開ける（#1248）
  await order
    .first()
    .getByRole("button", { name: "サイドチャットを開く" })
    .click();
  await expect(
    page.getByRole("complementary", { name: "サイドチャット" }),
  ).toContainText("最初の調査");
});
