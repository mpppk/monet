import { popOutSide } from "./cos-start-menu.ts";
import { expect, type Locator, type Page, test } from "./fixtures.ts";

/** 名前にマウスを重ねたときと、フォーカスしたときに、同じ詳細が出る。 */
const expectDetail = async (name: Locator, texts: string[]) => {
  const page = name.page();
  const tooltip = page.getByRole("tooltip");
  const check = async () => {
    await expect(tooltip).toHaveCount(1);
    for (const text of texts) await expect(tooltip).toContainText(text);
  };
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await name.hover();
  await check();
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  await name.focus();
  await check();
  await name.blur();
  await expect(tooltip).toHaveCount(0);
};

const HEADING = "タスクイベント";
const call = async <T>(page: Page, path: string, json: object) => {
  const result = await page.request.post(`/orpc/${path}`, {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json },
  });
  expect(result.ok(), await result.text()).toBe(true);
  return (await result.json()).json as T;
};

/** 新しい環境を作り、その CoS の会話を開く。 */
const openCos = async (page: Page) => {
  const name = `状態のバッジ${crypto.randomUUID().slice(0, 6)}`;
  const env = await call<{ id: string }>(page, "environments/create", {
    name,
    directories: [process.cwd()],
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  await expect(page).toHaveURL(/\/c\/cos-/);
  return env;
};

/** 行のバッジが「変更前 → 変更後」の順に、状態ごとの色で並んでいるか。 */
const expectBadges = async (row: Locator, before: string, after: string) => {
  const change = row.locator("[data-task-status-change]");
  await expect(change).toHaveText(`${before} → ${after}`);
  await expect(change.locator("svg")).toHaveCount(1);
  const colors = {
    未着手: /bg-muted/,
    進行中: /bg-sky-500/,
    要確認: /bg-rose-500/,
    保留: /bg-amber-500/,
    完了: /bg-emerald-500/,
  } as Record<string, RegExp>;
  for (const [label, badge] of [
    [before, change.locator("> span").first()],
    [after, change.locator("> span").last()],
  ] as const) {
    await expect(badge).toHaveText(label);
    await expect(badge).toHaveClass(colors[label] ?? /^$/);
    await expect(badge).toHaveClass(/rounded-full/);
  }
};

/** AI へ渡す前後の案内を出さず、一覧の下に空の行や余白を残さないか。 */
const expectPlainEnd = async (note: Locator) => {
  await expect(note).not.toContainText(/AI へ渡します|AI に渡しました/);
  expect(
    await note.evaluate((node) => {
      const { paddingTop, paddingBottom } = getComputedStyle(node);
      const last = node.querySelector("li:last-child");
      return {
        even: paddingTop === paddingBottom,
        rest: Math.round(
          node.getBoundingClientRect().bottom -
            (last?.getBoundingClientRect().bottom ?? 0) -
            Number.parseFloat(paddingBottom),
        ),
      };
    }),
  ).toEqual({ even: true, rest: 1 }); // 残りは枠線の 1px だけ
};

const expectNoOverflow = async (target: Locator) =>
  expect(
    await target.evaluate((node) =>
      [node, ...node.querySelectorAll("li, li > span")]
        .filter((item) => item.scrollWidth > item.clientWidth + 1)
        .map((item) => `${item.scrollWidth} > ${item.clientWidth}`),
    ),
  ).toEqual([]);

test("状態の変更の記録を、すべての状態・長文・狭い画面でもバッジと矢印で出す", async ({
  page,
}) => {
  const env = await openCos(page);
  const long = `長い名前${"とても長いタスク名".repeat(8)}${"a".repeat(20)}`;
  const task = await call<{ id: string }>(page, "tasks/create", {
    name: long,
    environmentId: env.id,
  });
  const tricky = await call<{ id: string }>(page, "tasks/create", {
    name: "「保留 → 完了」の表示",
    environmentId: env.id,
  });
  const update = (id: string, status: string, reason?: string) =>
    call(page, "tasks/updateProgress", {
      id,
      status,
      source: "kanban",
      ...(reason === undefined ? {} : { reason }),
    });
  const reason = `進行中 → 完了 にする前の確認。${"理由の説明が続く。".repeat(15)}`;
  await update(task.id, "in_progress");
  await update(task.id, "needs_review", reason);
  await update(task.id, "on_hold");
  await update(task.id, "done");
  await update(task.id, "not_started");
  await update(tricky.id, "in_progress");
  await page.reload();
  const note = page.getByRole("region", { name: HEADING });
  const rows = note.getByRole("listitem");
  await expect(rows).toHaveCount(6);
  const states = ["未着手", "進行中", "要確認", "保留", "完了", "未着手"];
  for (const [index, before] of states.slice(0, -1).entries())
    await expectBadges(rows.nth(index), before, states[index + 1] ?? "");
  // 名前と状態だけを出し、変更元と理由は名前から確かめる
  await expect(rows.nth(1)).toHaveText(`${long} 進行中 → 要確認`);
  await expect(rows.nth(5)).toHaveText("「保留 → 完了」の表示 未着手 → 進行中");
  await expect(note).not.toContainText(/カンバン|理由|会話を開く/);
  // 関係する会話が無いので、開く操作は出さない
  await expect(note.getByRole("link")).toHaveCount(0);
  await expect(
    note.getByRole("button", { name: /サイドチャット/ }),
  ).toHaveCount(0);
  await expectDetail(rows.nth(1).getByRole("button"), [
    long,
    "変更元: カンバン",
    `理由: ${reason}`,
  ]);
  await rows.nth(1).getByRole("button").click();
  await expect(page).toHaveURL(/\/c\/cos-/);
  await expectBadges(rows.nth(5), "未着手", "進行中");
  await expectPlainEnd(note);
  for (const width of [1280, 640, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(note).toBeVisible();
    await expectNoOverflow(note);
    // 長い名前は省略し、状態と同じ行に収める
    if (width > 375)
      for (const row of await rows.all())
        expect((await row.boundingBox())?.height).toBeLessThanOrEqual(36);
  }
});

test("過去の記録もサイドチャットと別ウィンドウで同じバッジで出し、読み取れない行とほかの通知は文のまま出す", async ({
  page,
}) => {
  test.setTimeout(60000);
  const env = await openCos(page);
  const worker = await call<{ id: string }>(page, "chats/create", {});
  const other = await call<{ id: string }>(page, "chats/create", {});
  const taskId = crypto.randomUUID();
  const change = "「認証」 進行中 → 要確認（会話「担当」） / 理由: 確認したい";
  const kept = [
    "「A」 保留 → 完了（仮）」 進行中 → 完了（MCP）",
    "「認証」の担当「調査」: 回答終了（進行中 → 完了）",
  ];
  const entries = [change, ...kept].map((text, index) => ({
    key: index === 2 ? "worker:x" : `${taskId}:${crypto.randomUUID()}`,
    text,
    taskId,
    ...(index === 0 ? { chatId: worker.id } : {}),
    ...(index === 2 ? { chatId: other.id } : {}),
  }));
  const expectNote = async (pane: Locator) => {
    const note = pane.getByRole("region", { name: "以前の見出し" }).last();
    const rows = note.getByRole("listitem");
    await expect(rows).toHaveCount(3, { timeout: 10000 });
    await expectBadges(rows.nth(0), "進行中", "要確認");
    await expect(rows.nth(0)).toHaveText(
      // アイコンの説明は、重ねるまで画面には出ない
      /^認証 進行中 → 要確認サイドチャットで開く$/,
    );
    const name = rows.nth(0).getByRole("link", { name: "認証", exact: true });
    await expect(name).toHaveAttribute("href", `/c/${worker.id}`);
    await expectDetail(name, ["変更元: 会話「担当」", "理由: 確認したい"]);
    // 会話の分からない行には出さず、ほかの出来事は全文のまま名前から開ける
    await expect(rows.nth(1).getByRole("link")).toHaveCount(0);
    await expect(
      rows.nth(2).getByRole("link", { name: "「認証」の担当「調査」" }),
    ).toHaveAttribute("href", `/c/${other.id}`);
    await expect(
      note.getByRole("button", { name: /^サイドチャットで開く/ }),
    ).toHaveCount(2);
    await expect(note.getByRole("button", { name: /会話を開く/ })).toHaveCount(
      0,
    );
    for (const [index, text] of kept.entries())
      await expect(
        rows
          .nth(index + 1)
          .locator("> span")
          .first(),
      ).toHaveText(text);
    await expect(note.locator("[data-task-status-change]")).toHaveCount(1);
    await expectNoOverflow(note);
    return note;
  };
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("届いた背景記録を教えて");
  await box.press("Enter");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }).first(),
  ).toBeVisible();
  const [forkMessageId] = (
    await call<{ messages: { id: string; role: string }[] }>(
      page,
      "chats/get",
      { id: `cos-${env.id}` },
    )
  ).messages
    .filter(({ role }) => role === "assistant")
    .map(({ id }) => id);
  await call(page, "chat/branch", {
    parentId: `cos-${env.id}`,
    messageId: forkMessageId,
    branchId: crypto.randomUUID(),
    selectBranch: false,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "数えて" }],
    },
  });
  // 値を持たない以前の記録を、読み込んだ会話の末尾に足す（DB は書き換えない）
  await page.route("**/orpc/chats/get", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.json?.messages?.push({
      id: `old-note-${body.json.chat?.id ?? body.json.id}`,
      role: "assistant",
      parts: [
        {
          type: "data-thread-note",
          data: {
            kind: "note",
            // 見出しが変わっても、記録の形で見分ける
            title: "以前の見出し",
            entries,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        },
      ],
    });
    await route.fulfill({ response, json: body });
  });
  await page.reload();
  await expectNote(main);
  await page.getByRole("button", { name: "会話を切り替える" }).click();
  await page.getByRole("button", { name: /をサイドで開く/ }).click();
  await expectNote(page.getByRole("complementary", { name: "サイドチャット" }));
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
  const note = await expectNote(
    popup.getByRole("complementary", { name: "サイドチャット" }),
  );
  await expect(
    note.locator("[data-task-status-change] > span").first(),
  ).toHaveCSS("white-space", "nowrap");
  await expectNoOverflow(note);
  // 名前は、これまでのボタンと同じく元の画面で担当を開く
  await note.getByRole("link", { name: "認証", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${worker.id}`));
});

for (const from of ["メイン", "サイドチャット", "別ウィンドウ"] as const)
  test(`${from}のタスクイベントから、名前とアイコンでそれぞれの担当の会話を開く`, async ({
    page,
  }) => {
    test.setTimeout(60000);
    const env = await openCos(page);
    const cosUrl = page.url();
    const cosId = `cos-${env.id}`;
    const main = page.getByRole("region", { name: "メインのチャット" });
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill("届いた背景記録を教えて");
    await box.press("Enter");
    await expect(
      main.getByRole("button", { name: "回答をコピー" }).first(),
    ).toBeVisible();
    const branchId = crypto.randomUUID();
    if (from !== "メイン") {
      const { messages } = await call<{
        messages: { id: string; role: string }[];
      }>(page, "chats/get", { id: cosId });
      await call(page, "chat/branch", {
        parentId: cosId,
        messageId: messages.find(({ role }) => role === "assistant")?.id,
        branchId,
        selectBranch: false,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "数えて" }],
        },
      });
    }
    const [first, second, event] = await Promise.all(
      [0, 1, 2].map(() => call<{ id: string }>(page, "chats/create", {})),
    );
    if (!first || !second || !event) throw new Error("会話を作れません");
    const taskId = crypto.randomUUID();
    const long = "とても長いタスク名".repeat(10);
    const status = (taskName: string, chatId: string) => ({
      key: `${taskId}:${crypto.randomUUID()}`,
      text: `「${taskName}」 要確認 → 進行中（会話「担当」） / 理由: 再開`,
      taskId,
      chatId,
      statusChange: {
        taskName,
        beforeStatus: "needs_review",
        afterStatus: "in_progress",
      },
    });
    await page.route("**/orpc/chats/get", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const id = body.json?.chat?.id;
      if (id === cosId || id === branchId)
        body.json.messages.push({
          id: `note-${id}`,
          role: "assistant",
          parts: [
            {
              type: "data-thread-note",
              data: {
                kind: "note",
                title: "確認用のイベント",
                entries: [
                  status("一つ目", first.id),
                  status(long, second.id),
                  {
                    key: "worker:x",
                    text: "「一つ目」の会話「調査」: 回答が終わりました",
                    taskId,
                    chatId: event.id,
                  },
                ],
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            },
          ],
        });
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    let pane = main;
    if (from !== "メイン") {
      await page.getByRole("button", { name: "会話を切り替える" }).click();
      await page.getByRole("button", { name: /をサイドで開く/ }).click();
      pane = side;
      await expect(
        side.getByRole("region", { name: "確認用のイベント" }),
      ).toBeVisible();
    }
    if (from === "別ウィンドウ") {
      await page.unrouteAll({ behavior: "wait" });
      pane = (await popOutSide(page)).pane;
    }
    const rows = pane
      .getByRole("region", { name: "確認用のイベント" })
      .last()
      .getByRole("listitem");
    await expect(rows).toHaveCount(3);
    await expectNoOverflow(rows.nth(1));
    expect((await rows.nth(1).boundingBox())?.height).toBeLessThanOrEqual(36);
    await expectDetail(rows.nth(1).getByRole("link"), [
      long,
      "変更元: 会話「担当」",
      "理由: 再開",
    ]);
    if (process.env.SHOT) {
      await rows.nth(1).getByRole("link").hover();
      await pane.page().screenshot({ path: `${process.env.SHOT}-${from}.png` });
    }

    // アイコンは CoS を残したまま、その行の会話をサイドチャットで開く
    await rows
      .nth(1)
      .getByRole("button", { name: /^サイドチャットで開く/ })
      .click();
    await expect(page).toHaveURL(new RegExp(cosId));
    const opened = side.last();
    const input = opened.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    // サイドチャットから開くと、その右に並ぶ
    await expect(
      opened.getByRole("region", { name: "確認用のイベント" }),
    ).toHaveCount(0);
    await input.fill("二つ目の担当への確認");
    await input.press("Enter");
    const textsOf = async (id: string) =>
      JSON.stringify(await call<object>(page, "chats/get", { id }));
    await expect
      .poll(() => textsOf(second.id))
      .toContain("二つ目の担当への確認");
    for (const { id } of [first, event])
      expect(await textsOf(id)).not.toContain("二つ目の担当への確認");
    if (from !== "メイン") {
      await page.unrouteAll({ behavior: "ignoreErrors" });
      return;
    }

    // 名前は、元の画面でその行の会話を開く。キーボードでも同じ
    await rows.nth(0).getByRole("link").press("Enter");
    await expect(page).toHaveURL(new RegExp(`/c/${first.id}`));
    await page.goto(cosUrl);
    await rows.nth(2).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(`/c/${event.id}`));
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

for (const delivered of [false, true])
  test(`AI へ渡す${delivered ? "後" : "前"}のタスクイベントに、メイン・サイドチャット・別ウィンドウのどこでも案内を出さず、ほかの記録の案内は残す`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    const env = await openCos(page);
    const cosId = `cos-${env.id}`;
    const main = page.getByRole("region", { name: "メインのチャット" });
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill("届いた背景記録を教えて");
    await box.press("Enter");
    await expect(
      main.getByRole("button", { name: "回答をコピー" }).first(),
    ).toBeVisible();
    const { messages } = await call<{
      messages: { id: string; role: string }[];
    }>(page, "chats/get", { id: cosId });
    await call(page, "chat/branch", {
      parentId: cosId,
      messageId: messages.find(({ role }) => role === "assistant")?.id,
      branchId: crypto.randomUUID(),
      selectBranch: false,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text: "数えて" }],
      },
    });
    const taskId = crypto.randomUUID();
    // 今の見出し・以前の見出し・別の種類の記録を、読み込んだ会話の末尾に足す（DB は書き換えない）
    const titles = ["タスクイベント", "タスクと担当の記録", "ほかの記録"];
    await page.route("**/orpc/chats/get", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const id = body.json?.chat?.id ?? body.json?.id;
      body.json?.messages?.push(
        ...titles.map((title, index) => ({
          id: `note-${index}-${id}`,
          role: "assistant",
          parts: [
            {
              type: "data-thread-note",
              data: {
                kind: "note",
                title,
                entries: [
                  {
                    key: `${taskId}:${crypto.randomUUID()}`,
                    taskId,
                    text: `「認証${index}」 未着手 → 進行中（MCP）`,
                  },
                ],
                createdAt: "2026-12-01T00:00:00.000Z",
              },
            },
          ],
        })),
        ...(delivered
          ? [
              {
                id: `after-${id}`,
                role: "user",
                parts: [{ type: "text", text: "次の質問" }],
              },
            ]
          : []),
      );
      await route.fulfill({ response, json: body });
    });
    const expectNotes = async (pane: Locator) => {
      for (const [index, title] of titles.entries()) {
        const note = pane.getByRole("region", { name: title, exact: true });
        await expect(note).toHaveCount(1, { timeout: 10_000 });
        await expect(note.getByRole("listitem")).toHaveText(
          `認証${index} 未着手 → 進行中`,
        );
        if (index < 2) await expectPlainEnd(note);
        else
          await expect(note.locator("[data-thread-note-state]")).toHaveText(
            delivered
              ? "AI に渡しました。"
              : "次にこの会話で送るときに、AI へ渡します。",
          );
      }
    };
    await page.reload();
    await expectNotes(main);
    await page.getByRole("button", { name: "会話を切り替える" }).click();
    await page.getByRole("button", { name: /をサイドで開く/ }).click();
    await expectNotes(
      page.getByRole("complementary", { name: "サイドチャット" }),
    );
    await page.screenshot({ path: testInfo.outputPath("side.png") });
    // 差し替えたままだと、別ウィンドウが CSS を読み込めない
    await page.unrouteAll({ behavior: "wait" });
    await expectNotes((await popOutSide(page)).pane);
  });

test("案内を外しても、タスクイベントは次に送る質問で一度だけ AI へ渡る", async ({
  page,
}) => {
  const env = await openCos(page);
  const task = await call<{ id: string }>(page, "tasks/create", {
    name: "認証",
    environmentId: env.id,
  });
  await call(page, "tasks/updateProgress", {
    id: task.id,
    status: "in_progress",
    source: "kanban",
  });
  await page.reload();
  const note = page.getByRole("region", { name: HEADING });
  await expect(note).toHaveCount(1);
  await expectPlainEnd(note);
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const answers = page.locator("[data-assistant-message]");
  const ask = async (count: number) => {
    if (!(await box.isVisible()))
      await page.getByRole("button", { name: "メッセージを追加" }).click();
    await box.fill("届いた背景記録を教えて");
    await box.press("Enter");
    await expect(answers).toHaveCount(count, { timeout: 15_000 });
    await expect(
      page.getByRole("button", { name: "回答をコピー" }),
    ).toHaveCount(count, { timeout: 15_000 });
  };
  await ask(1);
  await expect(answers.last()).toContainText("「認証」 未着手 → 進行中");
  // 渡したあとは「自動通知」にまとまる
  await page.getByRole("button", { name: /^自動通知/ }).click();
  await expectBadges(note.getByRole("listitem"), "未着手", "進行中");
  await expectPlainEnd(note);
  await ask(2);
  await expect(answers.last()).not.toContainText("未着手 → 進行中");
});
