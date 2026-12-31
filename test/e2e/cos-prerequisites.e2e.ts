import {
  call,
  choose,
  chosenAfter,
  closeDetail,
  openDetail,
  removeAfter,
  rowOf,
  started,
  startsAfter,
} from "./cos-start-menu.ts";
import { expect, type Page, test } from "./fixtures.ts";

const open = async (page: Page) => {
  const name = `複数の前提${crypto.randomUUID().slice(0, 6)}`;
  const env = await call<{ id: string }>(page, "environments/create", {
    name,
    directories: [process.cwd()],
  });
  const create = async (task: string) =>
    (
      await call<{ id: string }>(page, "tasks/create", {
        name: task,
        environmentId: env.id,
      })
    ).id;
  const ids = {
    design: await create("設計"),
    build: await create("実装"),
    check: await create("検証"),
    release: await create("リリース作業"),
  };
  const cos = await call<{ id: string }>(page, "environments/openCos", {
    id: env.id,
  });
  await page.goto(`/c/${cos.id}#token=e2e-token`);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const propose = async (input: object) => {
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill(
      `CoSの操作テスト ${JSON.stringify([
        [
          "propose_work",
          {
            title: "公開",
            background: "なし",
            sources: "依頼",
            completion: "公開済み",
            exclusions: "なし",
            task_id: ids.release,
            ...input,
          },
        ],
      ])}`,
    );
    await box.press("Enter");
    // 提案の登録も、書き換えるツールとして承認を求める
    await main
      .getByRole("button", { name: "許可", exact: true })
      .click({ timeout: 15_000 });
  };
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  const card = rowOf(panel, "公開");
  const done = (id: string) =>
    call(page, "tasks/updateProgress", { id, status: "done" });
  return { ids, cos, main, propose, panel, card, done };
};

test("前提タスクを複数選んで登録でき、残りの前提を示して全部の完了を待つ", async ({
  page,
}, testInfo) => {
  test.setTimeout(60_000);
  const { ids, propose, panel, card, done } = await open(page);
  await propose({
    prompt: "公開する",
    after_task_ids: [ids.design, ids.build],
    after_reason: "両方の変更を含めるため",
  });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await openDetail(card);
  const chosen = chosenAfter(card);
  await expect(chosen).toHaveText([/設計/, /実装/]);
  const reason = card.getByText("前提の理由　両方の変更を含めるため");
  await expect(reason).toBeVisible();
  const select = card.getByRole("combobox", { name: "前提タスク" });
  // 依頼先自身と、選んであるものは候補に出ない
  await expect(select.locator("option")).toHaveText(["追加…", "検証"]);
  await select.selectOption(ids.check);
  await removeAfter(card, "設計");
  await expect(chosen).toHaveText([/実装/, /検証/]);
  await expect(reason).toHaveCount(0);
  // 読み直しても、選んだものが戻らない
  for (let i = 0; i < 2; i++)
    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
  await expect(chosen).toHaveText([/実装/, /検証/]);
  await page.screenshot({ path: testInfo.outputPath("select.png") });

  await startsAfter(card).click();
  await expect(card.getByText("自動委任 · 前提2件中2件が未完了")).toBeVisible();
  const rest = card.getByRole("list", { name: "未完了の前提" });
  await expect(rest.getByRole("listitem")).toHaveText([
    "実装 の完了待ち",
    "検証 の完了待ち",
  ]);
  await done(ids.build);
  await expect(card.getByText("自動委任 · 前提2件中1件が未完了")).toBeVisible({
    timeout: 8000,
  });
  await expect(rest.getByRole("listitem")).toHaveText(["検証 の完了待ち"]);
  await page.screenshot({ path: testInfo.outputPath("waiting.png") });
  await expect(started(panel)).toHaveCount(0);
  await done(ids.check);
  await expect(started(panel)).toHaveCount(1, { timeout: 15_000 });
});

test("開始した担当の前提待ちを表示し、取り消さなければ全部の完了後に同じ担当で再開する", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { ids, cos, propose, panel, card, done } = await open(page);
  await propose({
    prompt: `前提待ちテスト 待つ: ${ids.design},${ids.build}`,
  });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: "「公開」を開始" }).click();
  await expect(started(panel)).toHaveCount(1, { timeout: 15_000 });
  const rows = await call<{ chatId: string }[]>(page, "cos/list", {
    id: cos.id,
  });
  const worker = rows[0]?.chatId ?? "";
  // 担当の前提待ちの登録も、利用者の承認を通す。カードで待つタスクの名前を確かめられる
  await page.goto(`/c/${worker}#token=e2e-token`);
  await expect(
    page.getByText(/すべて完了したら.*「設計」、「実装」/),
  ).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole("button", { name: "許可", exact: true }).click();
  await expect(page.getByText(/前提待ちを登録しました/).last()).toBeVisible({
    timeout: 15_000,
  });
  await page.goto(`/c/${cos.id}#token=e2e-token`);
  await expect(
    card.getByRole("img", { name: "前提の完了待ち（完了後に自動で再開）" }),
  ).toBeVisible({ timeout: 15_000 });
  await openDetail(card);
  await expect(card.getByText("前提待ち · 前提2件中2件が未完了")).toBeVisible();
  await expect(
    card.getByText(/担当のメモ.*公開の手順から続ける/),
  ).toBeVisible();
  await done(ids.design);
  await expect(card.getByText("前提待ち · 前提2件中1件が未完了")).toBeVisible({
    timeout: 8000,
  });
  await page.screenshot({ path: testInfo.outputPath("worker-waiting.png") });
  await closeDetail(card);
  await done(ids.build);
  await expect(card.getByRole("img", { name: /前提の完了待ち/ })).toHaveCount(
    0,
    { timeout: 15_000 },
  );
  await page.goto(`/c/${worker}#token=e2e-token`);
  const resumed = page.getByText("前提がそろったので、続きを終えました。");
  await expect(resumed).toBeVisible({ timeout: 15_000 });
  await expect(resumed).toHaveCount(1);
});

for (const all of [false, true])
  test(`担当の前提待ちは、推奨アクションから取り消せる（${all ? "自動委任の全停止" : "行のメニュー"}）`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const { ids, cos, propose, panel, card, done } = await open(page);
    await propose({ prompt: `前提待ちテスト 待つ: ${ids.design}` });
    await expect(card).toBeVisible({ timeout: 15_000 });
    await card.getByRole("button", { name: "「公開」を開始" }).click();
    await expect(started(panel)).toHaveCount(1, { timeout: 15_000 });
    const [row] = await call<{ chatId: string }[]>(page, "cos/list", {
      id: cos.id,
    });
    await page.goto(`/c/${row?.chatId}#token=e2e-token`);
    await page
      .getByRole("button", { name: "許可", exact: true })
      .click({ timeout: 15_000 });
    await expect(page.getByText(/前提待ちを登録しました/).last()).toBeVisible({
      timeout: 15_000,
    });
    await page.goto(`/c/${cos.id}#token=e2e-token`);
    const mark = card.getByRole("img", { name: /前提の完了待ち/ });
    await expect(mark).toBeVisible({ timeout: 15_000 });
    // 未送信の登録が無く、担当の前提待ちだけのときも、全停止を選べる
    if (all) {
      await panel
        .getByRole("button", { name: "推奨アクション全体の操作" })
        .click();
      await panel.getByRole("menuitem", { name: "自動委任を全停止" }).click();
    } else await choose(card, "前提待ちを取り消す");
    await expect(mark).toHaveCount(0);
    await done(ids.design);
    for (let i = 0; i < 3; i++)
      await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
    await expect(card.getByRole("img", { name: "回答終了" })).toBeVisible();
  });

test("担当の質問の有無を確かめられなければ再開を保留して理由を示し、確かめ直せたら一度だけ再開する", async ({
  page,
}, testInfo) => {
  test.setTimeout(90_000);
  const { ids, cos, propose, panel, card, done } = await open(page);
  // 会話の画面からの抽出を止め、サーバの抽出（1 回目は失敗する）だけにする
  const extraction = "**/chats/clarificationQuestions";
  await page.route(extraction, (route) => route.abort());
  await propose({
    prompt: `抽出失敗テスト 前提待ちテスト 待つ: ${ids.design}`,
  });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.getByRole("button", { name: "「公開」を開始" }).click();
  await expect(started(panel)).toHaveCount(1, { timeout: 15_000 });
  const [row] = await call<{ chatId: string }[]>(page, "cos/list", {
    id: cos.id,
  });
  await page.goto(`/c/${row?.chatId}#token=e2e-token`);
  await page
    .getByRole("button", { name: "許可", exact: true })
    .click({ timeout: 15_000 });
  await expect(page.getByText(/前提待ちを登録しました/).last()).toBeVisible({
    timeout: 15_000,
  });
  await done(ids.design);
  await page.goto(`/c/${cos.id}#token=e2e-token`);
  await expect(
    card.getByRole("img", { name: "質問の有無を確認できず、再開を保留中" }),
  ).toBeVisible({ timeout: 15_000 });
  await openDetail(card);
  await expect(
    card.getByText(/確認できなかったため、再開を保留しています/),
  ).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("unverified.png") });
  // 担当の会話を開くと、間隔を待たずに確かめ直す
  await page.unroute(extraction);
  await page.goto(`/c/${row?.chatId}#token=e2e-token`);
  const resumed = page.getByText("前提がそろったので、続きを終えました。");
  await expect(resumed).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(3000);
  await expect(resumed).toHaveCount(1);
});
