import { expect, type Locator, type Page, test } from "./fixtures.ts";

const HEADING = "タスクと担当の記録";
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
  // 文は変わらず、名前と理由の中の「進行中 → 完了」は文字のまま
  await expect(rows.nth(1)).toHaveText(
    `「${long}」 進行中 → 要確認（カンバン） / 理由: ${reason}`,
  );
  await expect(rows.nth(5)).toHaveText(
    "「「保留 → 完了」の表示」 未着手 → 進行中（カンバン）",
  );
  await expectBadges(rows.nth(5), "未着手", "進行中");
  await expect(note.locator("[data-thread-note-state]")).toHaveText(
    "次にこの会話で送るときに、AI へ渡します。",
  );
  for (const width of [1280, 640, 375]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(note).toBeVisible();
    await expectNoOverflow(note);
  }
});

test("過去の記録もサイドチャットと別ウィンドウで同じバッジで出し、読み取れない行とほかの通知は文のまま出す", async ({
  page,
}) => {
  test.setTimeout(60000);
  const env = await openCos(page);
  const worker = await call<{ id: string }>(page, "chats/create", {});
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
  }));
  const expectNote = async (pane: Locator) => {
    const note = pane.getByRole("region", { name: "以前の見出し" }).last();
    const rows = note.getByRole("listitem");
    await expect(rows).toHaveCount(3, { timeout: 10000 });
    await expectBadges(rows.nth(0), "進行中", "要確認");
    await expect(
      note.getByRole("button", { name: `会話を開く（${change}）` }),
    ).toBeVisible();
    for (const [index, text] of kept.entries())
      await expect(rows.nth(index + 1)).toHaveText(text);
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
      parts: [{ type: "text", text: "分岐の質問" }],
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
  // 会話へのリンクは今までどおり
  await note.getByRole("button", { name: /^会話を開く/ }).click();
  await expect(page).toHaveURL(new RegExp(`/c/${worker.id}`));
});
