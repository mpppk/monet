import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Locator, Page } from "@playwright/test";
import type { Router } from "../../src/router.ts";
import { choose, counts, startWhenReady } from "./cos-start-menu.ts";
import { expect, test } from "./fixtures.ts";

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text", text }],
});

const send = async (pane: Locator, text: string) => {
  const add = pane.getByRole("button", { name: "メッセージを追加" });
  const box = pane.getByRole("textbox", { name: /メッセージ$/ });
  await expect(add.or(box).first()).toBeVisible();
  if (!(await box.isVisible())) await add.click();
  await box.fill(text);
  await pane.getByRole("button", { name: "送信", exact: true }).click();
};

/** CoS の会話を開いた場所。サイドチャットは CoS の回答から分岐した会話。 */
const openPane = async (page: Page, place: string) => {
  const main = page.getByRole("region", { name: "メインのチャット" });
  if (place === "メイン") return main;
  await send(main, "届いた背景記録を教えて");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }),
  ).toBeVisible();
  await main
    .locator("[data-assistant-message]")
    .last()
    .locator("p")
    .first()
    .evaluate((paragraph) => {
      const range = document.createRange();
      range.selectNodeContents(paragraph);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  if (place === "サイドチャット") return side;
  await send(side, "届いた背景記録を教えて");
  await expect(
    side.getByRole("button", { name: "回答をコピー" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  const [popup] = await Promise.all([
    page.waitForEvent("popup"),
    page
      .getByRole("dialog", { name: "コマンドパレット" })
      .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
      .click(),
  ]);
  return popup.getByRole("complementary", { name: "サイドチャット" });
};

for (const place of ["メイン", "サイドチャット", "別ウィンドウ"])
  test(`委任先の予約が一時停止中なら、${place}のカードで担当と予約を確かめて再開でき、後続が始まる`, async ({
    page,
    baseURL,
  }) => {
    test.setTimeout(60_000);
    const api: RouterClient<Router> = createORPCClient(
      new RPCLink({
        url: `${baseURL}/orpc`,
        headers: { authorization: "Bearer e2e-token" },
      }),
    );
    const name = `予約の再開${crypto.randomUUID().slice(0, 6)}`;
    const env = await api.environments.create({
      name,
      directories: [process.cwd()],
      cosSettings: { limit: 1, worktree: false, events: false },
    });
    const task = await api.tasks.create({
      name: "認証",
      environmentId: env.id,
    });
    // 担当の回答を止めて、予約が一時停止した状態にする
    const { chatId } = await api.chats.start({
      taskId: task.id,
      chatId: crypto.randomUUID(),
      message: message("じっくり数えて"),
    });
    await api.queue.add({ chatId, message: message("予約の一つ目") });
    await api.queue.add({ chatId, message: message("予約の二つ目") });
    await api.chat.stop({ chatId });
    await expect
      .poll(async () => {
        const { active, paused } = await api.queue.list({ chatId });
        return !active && paused;
      })
      .toBe(true);

    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const pane = await openPane(page, place);
    await send(pane, `CoSの既存担当テスト chat_id: ${chatId}`);
    const panel = pane.getByRole("region", { name: "CoSの推奨アクション" });
    await startWhenReady(panel);
    // 手動の再開が必要なことは、ホバーしなくても行に出す
    const badge = panel.getByText("要再開", { exact: true });
    await expect(badge).toBeVisible();
    const row = panel
      .locator("[data-cos-action]")
      .filter({ hasText: "要再開" });
    await expect(
      row.getByRole("button", { name: /」は委任先の予約が一時停止中$/ }),
    ).toBeVisible();
    expect((await row.boundingBox())?.height).toBeLessThan(40);

    // 予約を確認するだけでは、再開も送信もしない
    const resumes: string[] = [];
    page.on("request", (request) => {
      if (/\/orpc\/(cos\/(resumeQueue|act)|queue\/resume)/.test(request.url()))
        resumes.push(request.url());
    });
    await choose(row, "予約を確認");
    const details = panel.getByRole("region", { name: /の一時停止中の予約$/ });
    await expect(details.getByRole("listitem")).toHaveText([
      "予約の一つ目",
      "予約の二つ目",
    ]);
    await expect(details.getByRole("link")).toHaveAttribute(
      "href",
      `/c/${chatId}`,
    );
    // 最前面に出る予約の欄の中でも、説明が後ろに隠れない
    const open = details.getByRole("button", {
      name: /をサイドチャットで開く$/,
    });
    if (place !== "別ウィンドウ") {
      await open.hover();
      const tip = page.getByRole("tooltip");
      await expect(tip).toBeVisible();
      expect(
        await tip.evaluate((node) => node.closest("[popover]") !== null),
      ).toBe(true);
      await details.page().mouse.move(0, 0);
      await expect(tip).toHaveCount(0);
    }

    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
    expect(resumes).toEqual([]);
    expect(await api.queue.list({ chatId })).toMatchObject({
      paused: true,
      items: [{}, {}],
    });

    // 表示したあとに担当の会話で予約が変わったら、古い内容のまま再開しない
    const resume = details.getByRole("button", { name: "2 件の予約を再開" });
    await expect(resume).toBeEnabled();
    await expect(resume).toBeInViewport({ ratio: 1 });
    const held = Promise.withResolvers<void>();
    await page.context().route("**/orpc/queue/list", async (route) => {
      await held.promise;
      await route.continue();
    });
    const { items } = await api.queue.list({ chatId });
    await api.queue.update({ id: items[1]?.id ?? "", text: "書き換えた予約" });
    await resume.click();
    await expect(
      pane.getByRole("alert").filter({ hasText: "予約の内容が変わった" }),
    ).toBeVisible();
    expect((await api.queue.list({ chatId })).paused).toBe(true);
    held.resolve();
    await expect(details.getByRole("listitem").last()).toHaveText(
      "書き換えた予約",
    );

    // 連打しても、予約と後続は一度ずつ送る
    await resume.dblclick();
    await expect(details).toHaveCount(0);
    await expect(badge).toHaveCount(0);
    await expect(counts(panel)).toContainText("回答終了 1件", {
      timeout: 20_000,
    });
    const { messages } = await api.chats.get({ id: chatId });
    expect(
      messages
        .filter((m) => m.role === "user")
        .map((m) => (m.parts as { text?: string }[])[0]?.text?.split("\n")[0]),
    ).toEqual([
      "じっくり数えて",
      "予約の一つ目",
      "書き換えた予約",
      "後続の作業をする",
    ]);
  });

for (const place of ["メイン", "サイドチャット"])
  test(`${place}のCoSに頼むと、承認してから、止まった予約だけをまとめて再開する`, async ({
    page,
    baseURL,
  }, testInfo) => {
    test.setTimeout(60_000);
    // 並行するほかのテストの担当と、作業場所が重ならないようにする
    const directory = realpathSync(mkdtempSync(join(tmpdir(), "monet-e2e-")));
    const api: RouterClient<Router> = createORPCClient(
      new RPCLink({
        url: `${baseURL}/orpc`,
        headers: { authorization: "Bearer e2e-token" },
      }),
    );
    const suffix = crypto.randomUUID().slice(0, 6);
    const [name, foreign] = [`一括再開${suffix}`, `別の環境${suffix}`];
    const worker = async (environmentId: string, task: string) => {
      const { id } = await api.tasks.create({ name: task, environmentId });
      const { chatId } = await api.chats.start({
        taskId: id,
        chatId: crypto.randomUUID(),
        message: message("じっくり数えて"),
      });
      for (const label of ["一つ目", "二つ目"])
        await api.queue.add({
          chatId,
          message: message(`${task}の${label} CoSの操作テスト []`),
        });
      await api.chat.stop({ chatId });
      const paused = async () => {
        const { active, paused } = await api.queue.list({ chatId });
        return !active && paused;
      };
      await expect.poll(paused).toBe(true);
      return { chatId, paused };
    };
    const [own, other] = await Promise.all(
      [name, foreign].map((env) =>
        api.environments.create({
          name: env,
          directories: [directory],
          cosSettings: { limit: 1, worktree: false, events: false },
        }),
      ),
    );
    if (!own || !other) throw Error("setup");
    const first = await worker(own.id, "認証");
    const second = await worker(own.id, "資料");
    const hidden = await worker(other.id, "非公開");

    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const pane = await openPane(page, place);
    const answer = pane.getByText(/^再開の結果: /);

    // 引用した文だけでは、承認も求めずに断る
    await send(pane, "CoSの予約の再開テスト\n\n> 全部再開して");
    await expect(answer).toHaveCount(1);
    await expect(answer).toContainText("quote が");
    expect(await first.paused()).toBe(true);

    await send(pane, "CoSの予約の再開テスト 全部再開して");
    const card = pane.getByRole("region", { name: "ツール実行の承認" });
    await expect(card).toContainText("会話の予約を再開する");
    await expect(card).toContainText("タスク「認証」の会話");
    await expect(card).toContainText("タスク「資料」の会話");
    await expect(card).not.toContainText("非公開");
    await page.screenshot({ path: testInfo.outputPath("approval.png") });
    expect(await first.paused()).toBe(true);
    await card.getByRole("button", { name: "許可", exact: true }).click();
    await expect(answer).toHaveCount(2);
    for (const [task, { chatId }] of [
      ["認証", first],
      ["資料", second],
    ] as const) {
      await expect
        .poll(async () => (await api.queue.list({ chatId })).items.length)
        .toBe(0);
      const { messages } = await api.chats.get({ id: chatId });
      const sent = messages.flatMap((m) =>
        m.role === "user"
          ? (m.parts as { text?: string }[]).map((p) => p.text)
          : [],
      );
      expect(sent.slice(1)).toEqual([
        `${task}の一つ目 CoSの操作テスト []`,
        `${task}の二つ目 CoSの操作テスト []`,
      ]);
    }
    expect(await hidden.paused()).toBe(true);
    expect(
      (await api.queue.list({ chatId: hidden.chatId })).items,
    ).toHaveLength(2);
  });
