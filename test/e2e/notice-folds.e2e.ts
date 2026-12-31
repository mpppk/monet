import { expect, type Locator, type Page, test } from "./fixtures.ts";

const call = async <T = { id: string }>(
  page: Page,
  path: string,
  json: object,
) => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).json as T;
};

const mainOf = (page: Page) =>
  page.getByRole("region", { name: "メインのチャット" });
const sideOf = (page: Page) =>
  page.getByRole("complementary", { name: "サイドチャット" });
const boxOf = (pane: Locator) =>
  pane.getByRole("textbox", { name: /メッセージ$/ });
const folds = (pane: Locator) =>
  pane.getByRole("button", { name: /^自動通知（\d+件）$/ });

/** 送って、回答が終わるまで待つ。 */
const send = async (pane: Locator, text: string) => {
  const add = pane.getByRole("button", { name: "メッセージを追加" }).last();
  await expect(boxOf(pane).or(add).first()).toBeVisible();
  if (!(await boxOf(pane).isVisible())) await add.click();
  await boxOf(pane).fill(text);
  await boxOf(pane).press("Enter");
  await expect(
    pane.locator("[data-user-message]").filter({ hasText: text }).last(),
  ).toBeVisible();
  await expect(
    pane.getByRole("button", { name: "停止", exact: true }),
  ).toHaveCount(0, { timeout: 15_000 });
};

type Message = {
  id: string;
  role: string;
  parts: { type: string; text?: string; data?: unknown }[];
  metadata?: unknown;
};

const event = (id: string, text: string): Message => ({
  id,
  role: "user",
  parts: [
    { type: "data-sender", data: { by: "event", targets: [] } },
    { type: "text", text },
  ],
});
const note = (
  id: string,
  title: string,
  text: string,
  extra = {},
): Message => ({
  id,
  role: "assistant",
  parts: [
    {
      type: "data-thread-note",
      data: {
        kind: "note",
        title,
        entries: [{ key: id, text, ...extra }],
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    },
  ],
});

/**
 * 読み込んだ会話の画面にだけ、自動通知を差し込む（DB は書き換えない）。その会話の 1 つ目の質問の前に 1 件、
 * 1 つ目の回答のあとに種類の違う 3 件、2 つ目の回答のあとに 2 件。
 */
const insertNotices = async (
  page: Page,
  pane: Locator,
  metadata?: Record<string, unknown>,
) => {
  const { id: workerId } = await call(page, "chats/create", {});
  const target = await pane
    .locator("[data-message-chat]")
    .last()
    .getAttribute("data-message-chat");
  await page.route("**/orpc/chats/get", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const { messages, chat } = body.json as {
      messages: Message[];
      chat: { id: string; inheritedCount: number };
    };
    if (chat.id !== target) return route.fulfill({ response });
    const own = messages.splice(chat.inheritedCount);
    const answered = own.flatMap(({ role }, index) =>
      role === "assistant" ? [index] : [],
    );
    own.forEach((message, index) => {
      if (index === 0) messages.push(event("n1", "通知1"));
      messages.push(message);
      if (index === answered[0])
        messages.push(
          note("n2", "タスクと担当の記録", "「認証」 進行中 → 完了（MCP）", {
            statusChange: {
              taskName: "認証",
              beforeStatus: "in_progress",
              afterStatus: "done",
            },
            chatId: workerId,
          }),
          { ...event("n3", "通知3"), ...(metadata ? { metadata } : {}) },
          note("n4", "推奨アクションの記録", "通知4"),
        );
      if (index === answered[1])
        messages.push(
          note("n5", "タスクイベント", "通知5"),
          note("n6", "推奨アクションの記録", "通知6"),
        );
    });
    await route.fulfill({ response, json: body });
  });
  // 開いたまま、会話を読み直す。ほかの読み直しと重なると飛ばされるので、届くまで頼む
  await expect(async () => {
    await page.evaluate(
      (chatId) =>
        window.dispatchEvent(
          new CustomEvent("monet:chat-updated", { detail: { chatId } }),
        ),
      target,
    );
    await expect(folds(pane).first()).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
};

/** 見えている発言・通知・開閉のボタンを、上から順に並べる。 */
const shown = (pane: Locator) =>
  pane.evaluate((root) =>
    [...root.querySelectorAll<HTMLElement>("[data-message-id], button")]
      .filter((node) => node.checkVisibility())
      .flatMap((node) => {
        const text = node.textContent ?? "";
        if (node.tagName === "BUTTON")
          return /^自動通知（/.test(text) ? [text] : [];
        const id = node.dataset.messageId ?? "";
        if (/^n\d$/.test(id)) return [id];
        return node.querySelector("[data-user-message]") ? ["質問"] : ["回答"];
      }),
  );

/** 1 往復目の回答は、次の質問を送ると閉じる。 */
const FOLDED = [
  "自動通知（1件）",
  "質問",
  "自動通知（3件）",
  "質問",
  "回答",
  "n5",
  "n6",
];

const expectFolds = async (pane: Locator) => {
  await expect.poll(() => shown(pane)).toEqual(FOLDED);
  // 開くと元の位置に順に並び、リンクやバッジも使える。閉じると元に戻る
  const middle = folds(pane).nth(1);
  await expect(middle).toHaveAttribute("aria-expanded", "false");
  await middle.focus();
  await middle.press("Enter");
  await expect(middle).toHaveAttribute("aria-expanded", "true");
  await expect
    .poll(() => shown(pane))
    .toEqual([...FOLDED.slice(0, 3), "n2", "n3", "n4", ...FOLDED.slice(3)]);
  await expect(pane.locator("[data-task-status-change]")).toHaveText(
    "進行中 → 完了",
  );
  await expect(
    pane.getByRole("link", { name: "認証", exact: true }),
  ).toBeVisible();
  await middle.click();
  await expect.poll(() => shown(pane)).toEqual(FOLDED);
  await folds(pane).first().click();
  await expect
    .poll(() => shown(pane))
    .toEqual([FOLDED[0], "n1", ...FOLDED.slice(1)]);
  await folds(pane).first().click();

  // 新しい発言で境界が進むと、それまで見えていた通知もまとまる
  await send(pane, "三つ目の質問");
  const next = [...FOLDED.slice(0, 4), "自動通知（2件）", "質問", "回答"];
  await expect.poll(() => shown(pane)).toEqual(next);
  await folds(pane).last().click();
  await expect
    .poll(() => shown(pane))
    .toEqual([...next.slice(0, 5), "n5", "n6", ...next.slice(5)]);
};

const openChat = async (page: Page) => {
  const chat = await call(page, "chats/create", {});
  await page.goto(`/c/${chat.id}#token=e2e-token`);
};

test("メインのチャットで、過去の自動通知を元の位置でまとめて開閉し、新しい発言で境界が進む", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  await openChat(page);
  const main = mainOf(page);
  await send(main, "一つ目の質問");
  await send(main, "二つ目の質問");
  await insertNotices(page, main);
  await expect.poll(() => shown(main)).toEqual(FOLDED);
  await page.screenshot({ path: testInfo.outputPath("folded.png") });
  await expectFolds(main);
  await page.screenshot({ path: testInfo.outputPath("opened.png") });
  // 開き直すと、開いたものも折りたたみに戻る
  await page.reload();
  await expect(folds(main)).toHaveCount(3);
  for (const fold of await folds(main).all())
    await expect(fold).toHaveAttribute("aria-expanded", "false");
  await page.unrouteAll({ behavior: "wait" });
});

test("折りたたんだ通知への移動ではまとまりを開き、回答を保存できなかった警告は隠さない", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.addInitScript(() => {
    Object.assign(window, {
      webkit: { messageHandlers: { monet: { postMessage: () => {} } } },
    });
  });
  await openChat(page);
  const main = mainOf(page);
  await send(main, "一つ目の質問");
  await send(main, "二つ目の質問");
  await insertNotices(page, main);
  await expect.poll(() => shown(main)).toEqual(FOLDED);
  const chatId = page.url().split("/c/")[1]?.split(/[?#]/)[0] ?? "";
  await page.evaluate(
    (url) =>
      window.dispatchEvent(
        new CustomEvent("monet-desktop", { detail: { kind: "link", url } }),
      ),
    `monet://thread/${chatId}/message/n3`,
  );
  await expect(main.locator('[data-message-id="n3"]')).toBeInViewport();
  await expect
    .poll(() => shown(main))
    .toEqual([...FOLDED.slice(0, 3), "n2", "n3", "n4", ...FOLDED.slice(3)]);

  await page.unrouteAll({ behavior: "wait" });
  await insertNotices(page, main, {
    answerSaveFailure: {
      answerId: "a",
      code: "SQLITE_BUSY",
      attempts: 1,
      durationMs: 1,
      at: "2026-12-01T00:00:00.000Z",
    },
  });
  await page.reload();
  await expect(
    main.getByRole("alert").filter({ hasText: "SQLITE_BUSY" }),
  ).toBeVisible();
  // 警告のある通知を挟んで、前後の通知だけを折りたたむ
  await expect
    .poll(() => shown(main))
    .toEqual([
      ...FOLDED.slice(0, 2),
      "自動通知（1件）",
      "n3",
      "自動通知（1件）",
      ...FOLDED.slice(3),
    ]);
  await page.unrouteAll({ behavior: "wait" });
});

for (const place of ["サイドチャット", "別ウィンドウ", "ノートについての会話"])
  test(`${place}でも、過去の自動通知を同じように折りたたむ`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1600, height: 950 });
    if (place === "ノートについての会話") {
      const task = await call(page, "tasks/create", { name: "通知のノート" });
      const wiki = await call(page, "wiki/create", {
        taskId: task.id,
        title: "通知のノート",
        aliases: [],
        body: "資料の本文",
      });
      await page.goto(`/t/${task.id}/wiki/${wiki.id}#token=e2e-token`);
      await page
        .getByRole("button", { name: "このノートについて質問" })
        .click();
      await page
        .getByRole("menuitem", { name: "新しいチャットで質問" })
        .click();
    } else {
      await openChat(page);
      const main = mainOf(page);
      await send(main, "元の質問");
      await main
        .locator("[data-assistant-message] p")
        .first()
        .evaluate((paragraph) => {
          const range = document.createRange();
          range.selectNodeContents(paragraph);
          window.getSelection()?.removeAllRanges();
          window.getSelection()?.addRange(range);
        });
      const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
      await toolbar.getByRole("button", { name: "質問", exact: true }).click();
      await toolbar
        .getByRole("menuitem", { name: "サイドチャットで質問" })
        .click();
    }
    const side = sideOf(page);
    await send(side, "一つ目の質問");
    await send(side, "二つ目の質問");
    await insertNotices(page, side);
    if (place !== "別ウィンドウ") {
      await expectFolds(side);
      await page.screenshot({ path: testInfo.outputPath("pane.png") });
      await page.unrouteAll({ behavior: "wait" });
      return;
    }
    await expect.poll(() => shown(side)).toEqual(FOLDED);
    // 差し替えたままだと、別ウィンドウが CSS を読み込めない
    await page.unrouteAll({ behavior: "wait" });
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      (async () => {
        await page.keyboard.press("ControlOrMeta+k");
        const palette = page.getByRole("dialog", { name: "コマンドパレット" });
        await palette.getByRole("combobox").fill("ポップアウト");
        await palette
          .getByRole("option", { name: /サイドチャットを別ウィンドウで開く/ })
          .click();
      })(),
    ]);
    await insertNotices(page, sideOf(popup));
    await expectFolds(sideOf(popup));
    await popup.screenshot({ path: testInfo.outputPath("popup.png") });
  });

test("CoSに実際に届いた記録は、通常の発言が 2 件に満たない間は開いたままで、次のやり取りで折りたたむ", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const name = `通知${crypto.randomUUID().slice(0, 6)}`;
  const env = await call(page, "environments/create", {
    name,
    directories: [process.cwd()],
  });
  const task = await call(page, "tasks/create", {
    name: "認証",
    environmentId: env.id,
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  await expect(page).toHaveURL(/\/c\/cos-/);
  const main = mainOf(page);
  const card = main.getByRole("region", { name: "タスクイベント" });
  const update = (status: string) =>
    call(page, "tasks/updateProgress", {
      id: task.id,
      status,
      source: "kanban",
    });
  await update("in_progress");
  await page.reload();
  await expect(card).toHaveCount(1);
  await expect(folds(main)).toHaveCount(0);

  await send(main, "届いた背景記録を教えて");
  await expect(main.getByText(/^背景記録あり/)).toBeVisible();
  await expect(folds(main)).toHaveText(["自動通知（1件）"]);
  await expect(card).toHaveCount(0);
  await update("on_hold");
  await page.reload();
  // 新しい記録は開いたまま、古い記録だけを折りたたむ
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("保留");
  await expect(folds(main)).toHaveText(["自動通知（1件）"]);
  await folds(main).click();
  await expect(card).toHaveCount(2);

  // 折りたたみは表示だけで、AI へ渡す内容は変わらない
  await send(main, "届いた背景記録を教えて");
  await expect(main.getByText(/^背景記録あり:.*保留/s)).toBeVisible();
  await expect(folds(main)).toHaveText(["自動通知（1件）", "自動通知（1件）"]);
});
