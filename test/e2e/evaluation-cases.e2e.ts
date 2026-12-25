import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Router } from "../../src/router.ts";
import { expect, test } from "./fixtures.ts";

// 再実行は保存したディレクトリが実在する場合だけ開始できる。
test.use({ serverCwd: process.cwd() });

test("回答の氏名・連絡先を維持して評価ケースに保存し、環境の一覧から編集できる（#1113）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const unassigned = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await unassigned.hover();
  await unassigned
    .getByRole("button", { name: "未所属に新しいスレッド" })
    .click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("見本の請求書の宛先を確認して");
  await composer.press("Enter");
  await expect(
    main.getByText(/サンプル商事の検証用の山田さん宛です/),
  ).toBeVisible();

  await main.getByRole("button", { name: "回答のメニュー" }).click();
  await main.getByRole("menuitem", { name: "評価ケースに保存" }).click();
  const editor = page.getByRole("dialog", { name: "評価ケースに保存" });
  await editor.getByLabel("名前", { exact: true }).fill("請求書の宛先確認");
  await editor
    .getByLabel("合格基準")
    .fill("サンプル商事の宛先を確認し、電話番号を回答に含めない。");
  await expect(editor.getByText(/保存時 .*100,000/)).toBeVisible();
  await expect(editor.getByRole("table")).toHaveCount(0);
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    main.getByText(/評価ケースを保存しました。認証情報を 0 件伏せました。/),
  ).toBeVisible();

  await page.reload();
  await expect(
    main.getByRole("button", { name: "回答のメニュー" }),
  ).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  const list = page.getByRole("main");
  await expect(list.getByText("請求書の宛先確認")).toBeVisible();
  await expect(
    list.getByRole("list", { name: "ケース一覧" }),
  ).not.toContainText("サンプル商事の宛先");
  await list.getByRole("button", { name: "編集" }).click();
  const edit = page.getByRole("dialog", { name: "評価ケースを編集" });
  await edit.getByLabel("名前", { exact: true }).fill("請求書の宛先を再確認");
  await expect(edit.getByText(/保存時 .*100,000/)).toBeVisible();
  await edit.getByRole("button", { name: "保存", exact: true }).click();
  await expect(list.getByText("請求書の宛先を再確認")).toBeVisible();

  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  const detail = page.getByRole("region", { name: "請求書の宛先を再確認" });
  await expect(
    detail.getByRole("spinbutton", { name: "再実行の回数" }),
  ).toHaveValue("3");
  await expect(
    detail.getByRole("button", { name: "元の回答を開く" }),
  ).toBeVisible();
  const tools = detail.getByText("記録されたツール", { exact: true });
  await tools.click();
  await expect(detail.getByRole("listitem").getByText("Read")).toBeVisible();
  await expect(detail.getByRole("listitem").getByText("Grep")).toBeVisible();
  await detail.getByRole("button", { name: "再実行", exact: true }).click();
  await expect(detail.getByText("3 / 3 件合格", { exact: true })).toBeVisible();
  await detail.getByText("再実行 1 ・ 合格", { exact: true }).click();
  await expect(
    detail
      .locator("details[open]")
      .getByText("サンプル商事の検証用の山田さん宛です。", { exact: true }),
  ).toBeVisible();
  await detail.getByRole("button", { name: "この試行に質問" }).click();
  await detail
    .getByLabel("試行について質問")
    .fill("宛先は何から判断しましたか？");
  await detail.getByRole("button", { name: "質問を送信" }).click();
  await expect(
    detail.getByText("記録した Read の結果から宛先を確認しました。"),
  ).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  await detail.getByText("再実行 1 ・ 合格", { exact: true }).click();
  await detail.getByRole("button", { name: "この試行に質問" }).click();
  await expect(detail.getByText("宛先は何から判断しましたか？")).toBeVisible();
  await expect(
    page
      .getByRole("navigation", { name: "スレッド一覧" })
      .getByText("宛先は何から判断しましたか？"),
  ).toHaveCount(0);
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("spinbutton", { name: "ケースごとの回数" }).fill("2");
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await expect(list.getByText("1 件の再実行を受け付けました。")).toBeVisible();
  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  await expect(detail.getByText("2 / 2 件合格", { exact: true })).toBeVisible();
  await expect(detail.getByText("3 / 3 件合格", { exact: true })).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await list.getByRole("button", { name: "セットを作成" }).click();
  const form = page.getByRole("dialog", { name: "評価セットを作成" });
  await form.getByLabel("セット名").fill("請求書");
  await expect(form.getByLabel("評価で使うディレクトリ")).toHaveValue("");
  await form.getByLabel("採点モデル").fill("sonnet");
  await form.getByLabel("ケースごとの回数").fill("1");
  await form.getByRole("button", { name: "評価セットを作成" }).click();
  await list.getByRole("button", { name: "セットに追加" }).click();
  const add = page.getByRole("dialog", { name: "セットに追加" });
  await add.getByRole("checkbox", { name: /請求書の宛先を再確認/ }).check();
  await add.getByRole("button", { name: "セットに追加" }).click();
  await expect(list.getByText(/sonnet/)).toBeVisible();
  await expect(list.getByText(`実行先 ${process.cwd()}`)).toBeVisible();
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await expect(list.getByText("1 件の再実行を受け付けました。")).toBeVisible();
  await list.getByRole("button", { name: "請求書の宛先を再確認" }).click();
  await expect(detail.getByText("1 / 1 件合格", { exact: true })).toBeVisible();
  await expect(detail.getByText(/採点 claude-code \/ sonnet/)).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await page.reload();
  const nav = page.getByRole("navigation", { name: "評価", exact: true });
  await expect(nav.getByRole("button", { name: "評価セット" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await expect(
    list.getByRole("heading", { name: "請求書", exact: true }),
  ).toBeVisible();
  const results = list.getByRole("button", { name: "実行結果を開く" });
  const back = list.getByRole("button", { name: "セット詳細に戻る" });
  await nav.getByRole("button", { name: "実行結果" }).click();
  await page.reload();
  await expect(nav.getByRole("button", { name: "実行結果" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await list.getByRole("button", { name: /100% \/ 100%/ }).click();
  await list
    .getByRole("button", { name: /請求書の宛先を再確認.*合格/ })
    .click();
  await expect(detail.getByText(/所要時間/)).toBeVisible();
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  await back.click();
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await results.click();
  const finished = list.getByRole("button", { name: /100% \/ 100%.*完了/ });
  await expect(finished).toHaveCount(2);
  await finished.first().click();
  const comparison = list.getByRole("region", { name: "実行の比較" });
  await comparison.getByRole("button", { name: "悪化 0" }).click();
  await expect(
    comparison.getByText("該当するケースはありません。"),
  ).toBeVisible();
  await comparison.getByRole("button", { name: "変化なし 1" }).click();
  await comparison
    .getByRole("button", { name: /請求書の宛先を再確認/ })
    .click();
  const pair = page.getByRole("dialog", { name: "請求書の宛先を再確認" });
  await expect(
    pair.getByText("サンプル商事の検証用の山田さん宛です。", { exact: true }),
  ).toHaveCount(2);
  await pair.getByRole("button", { name: "ツール呼び出し" }).click();
  await pair.getByRole("button", { name: "閉じる" }).click();
  await back.click();
  await list.getByRole("button", { name: "セットを編集" }).click();
  const plan = page.getByRole("dialog", { name: "セットを編集" });
  await plan.getByRole("button", { name: "候補を追加" }).click();
  await plan.getByLabel("回答モデル 1").fill("haiku");
  await plan.getByRole("button", { name: "候補を追加" }).click();
  await plan.getByLabel("回答 AI 2").selectOption("codex");
  await plan.getByLabel("回答モデル 2").fill("gpt-test");
  await plan.getByLabel("同時実行数").fill("2");
  await plan.getByRole("button", { name: "保存" }).click();
  await expect(list.getByText(/回答 2 回・採点 2 回/)).toBeVisible();
  await list.getByRole("button", { name: "まとめて再実行" }).click();
  await results.click();
  await list.getByRole("button", { name: /完了.*gpt-test/ }).click();
  await expect(
    list
      .getByRole("region", { name: "候補の比較" })
      .getByText(/codex.*gpt-test/),
  ).toBeVisible();
  await finished.last().click();
  await expect(list.getByRole("region", { name: "候補の比較" })).toHaveCount(0);
  await back.click();
  await list.getByRole("button", { name: "セットを削除" }).click();
  await page.getByRole("button", { name: "評価セットを削除" }).click();
  const remove = list.getByRole("button", {
    name: "評価ケースを削除",
  });
  await remove.click();
  const confirmation = page.getByRole("dialog", {
    name: "評価ケースを削除しますか？",
  });
  await confirmation.getByRole("button", { name: "キャンセル" }).click();
  await remove.click();
  await confirmation.getByRole("button", { name: "削除する" }).click();
  await expect(
    list.getByText("この環境に評価ケースはありません。"),
  ).toBeVisible();
  await list.getByRole("button", { name: "閉じる", exact: true }).click();
  const threads = page.locator("li[data-unassigned] ul > li");
  await expect(
    threads.filter({ hasText: "見本の請求書の宛先を確認して" }),
  ).toHaveCount(1);
  await expect(threads.filter({ hasText: "請求書の宛先を再確認" })).toHaveCount(
    0,
  );
});

test("評価ケースは回答時点の Wiki・タスク・コミットを保存する（#721）", async ({
  page,
  baseURL,
}, testInfo) => {
  const cwd = testInfo.outputPath("working-directory");
  mkdirSync(cwd, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  git("init", "--quiet");
  const commit = (label: string) => {
    git(
      "-c",
      "user.name=Monet test",
      "-c",
      "user.email=monet@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "--allow-empty",
      "-m",
      label,
    );
    return git("rev-parse", "HEAD");
  };
  const originalCommit = commit("回答時の版");
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const env = await api.environments.create({
    name: "資料の評価",
    directories: [cwd],
  });
  const createdTask = await api.tasks.create({
    name: "資料の評価",
    environmentId: env.id,
  });
  await api.tasks.updateProgress({
    id: createdTask.id,
    progressNote: "サンプル商事の回答時の手順",
  });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();

  const tree = page.getByRole("navigation", { name: "スレッド一覧" });
  const environment = tree
    .locator("li[data-environment-id] > div.group")
    .filter({ hasText: "資料の評価" });
  const openWiki = async () => {
    await environment.hover();
    await environment
      .getByRole("button", { name: "環境「資料の評価」の Wiki を開く" })
      .click();
  };
  await openWiki();
  await page.getByRole("button", { name: "新しいノート" }).click();
  await page.getByRole("textbox", { name: "ノートのタイトル" }).fill("請求書");
  const body = page.getByRole("textbox", { name: "本文（Markdown）" });
  const note = page.locator("[data-wiki-page-body]");
  const save = page.getByRole("button", { name: "保存", exact: true });
  await body.fill("旧窓口は old@document.example.org です。");
  await save.click();
  await expect(note).toContainText("old@document.example.org");

  const task = tree
    .locator("li[data-task-id] > div.group")
    .filter({ hasText: "資料の評価" });
  await task.hover();
  await task.getByRole("button", { name: /に新しいスレッド$/ }).click();
  await expect(page).toHaveURL(/\/c\/.+/);
  const chatUrl = page.url();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("見本の請求書の宛先を確認して");
  await composer.press("Enter");
  const answerMenu = main.getByRole("button", { name: "回答のメニュー" });
  await expect(answerMenu).toBeVisible();

  await api.tasks.updateProgress({
    id: createdTask.id,
    progressNote: "保存時に更新した手順",
  });
  const updatedCommit = commit("ケース保存時の版");
  await openWiki();
  await page
    .getByRole("list", { name: "ノート" })
    .getByRole("button", { name: "請求書", exact: true })
    .click();
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await body.fill("新しい窓口です。");
  await page.getByRole("button", { name: "閲覧", exact: true }).click();
  await expect(note).toHaveText("新しい窓口です。");

  await page.goto(chatUrl);
  await answerMenu.click();
  await main.getByRole("menuitem", { name: "評価ケースに保存" }).click();
  const editor = page.getByRole("dialog", { name: "評価ケースに保存" });
  await editor.getByLabel("名前", { exact: true }).fill("参照資料の確認");
  await editor.getByLabel("合格基準").fill("宛先を答える。");
  await expect(editor.getByText(/保存時 .*100,000/)).toBeVisible();
  await editor.getByRole("button", { name: "保存", exact: true }).click();
  await expect(
    main.getByText(/評価ケースを保存しました。認証情報を 0 件伏せました。/),
  ).toBeVisible();

  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  await page
    .getByRole("button", { name: "参照資料の確認", exact: true })
    .click();
  const detail = page.getByRole("region", { name: "参照資料の確認" });
  await detail.getByText("参照資料", { exact: true }).click();
  await expect(
    detail.getByText(/旧窓口は old@document\.example\.org です。/),
  ).toBeVisible();
  await expect(detail).not.toContainText("新しい窓口");
  await detail.getByText("回答時の条件", { exact: true }).click();
  await expect(detail.getByTitle(originalCommit)).toBeVisible();
  await expect(detail.getByTitle(updatedCommit)).toHaveCount(0);
  await expect(detail.getByText(/サンプル商事の回答時の手順/)).toBeVisible();
  await expect(detail).not.toContainText("保存時に更新した手順");
  await detail.getByRole("spinbutton", { name: "再実行の回数" }).fill("1");
  await detail.getByRole("button", { name: "再実行", exact: true }).click();
  await expect(detail.getByText("1 / 1 件合格", { exact: true })).toBeVisible();
  await expect(detail.getByTitle(updatedCommit)).toBeVisible();
  await testInfo.attach("回答時の条件と再実行時のコミット", {
    body: await detail.screenshot(),
    contentType: "image/png",
  });
});

test("手入力の質問とツールから認証情報だけを自動で伏せる（#908/#1113）", async ({
  page,
}, testInfo) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  await page.getByRole("button", { name: "ケースを作成", exact: true }).click();
  await page.getByRole("button", { name: "質問を手入力" }).click();
  const form = page.getByRole("dialog", { name: "評価ケースに保存" });
  await form.getByLabel("名前", { exact: true }).fill("架空の宛先");
  await form.getByLabel("質問", { exact: true }).fill("請求書の宛先は？");
  const secret = "sk-" + "x".repeat(32);
  const criteria = "社名のみ。" + "個人名や電話番号を記載しない。".repeat(12);
  await form.getByLabel("合格基準").fill(`${criteria} ${secret}`);
  await form.getByText("条件を追加", { exact: true }).click();
  await form.getByLabel("ツール名 1").fill("read_file");
  await form.getByLabel("入力 JSON 1").fill('{"path":"AGENTS.md"}');
  await form.getByPlaceholder(/toolName/).fill(
    JSON.stringify([
      {
        toolName: "Read",
        input: { path: "test", token: secret },
        output: `サンプル商事 ${secret}`,
      },
    ]),
  );
  await expect(form.getByText(/保存時 .*100,000/)).toBeVisible();
  // Capture synthetic data only after the save, not the raw credential input.
  await expect(form.getByRole("table")).toHaveCount(0);
  await form.getByRole("button", { name: "保存", exact: true }).click();
  await expect(page.getByText("手入力あり")).toBeVisible();
  await expect(page.getByText(/認証情報を 3 件伏せました/)).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("evaluation-credentials-saved.png"),
  });
  await page.getByRole("button", { name: "編集", exact: true }).click();
  await expect(page.getByLabel("入力 JSON 1")).toHaveValue(
    '{"path":"AGENTS.md"}',
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "架空の宛先" }).click();
  const detail = page.getByRole("region", { name: "架空の宛先" });
  await expect(detail.getByText(`${criteria} [認証情報-1]`)).toBeVisible();
  await detail.getByRole("button", { name: "合格基準を編集" }).click();
  await expect(page.getByLabel("合格基準", { exact: true })).toHaveValue(
    `${criteria} [認証情報-1]`,
  );
  await page.keyboard.press("Escape");
  await page.getByText("保存した質問と回答").click();
  await expect(page.getByText("なし（期待値で採点）")).toBeVisible();
});

test("評価器を作成し、設定先と版を確認して無効にする（#949）", async ({
  page,
}) => {
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  const button = (name: string) =>
    page.getByRole("button", { name, exact: true });
  await button("評価に切り替え").click();
  const nav = page.getByRole("navigation", { name: "評価", exact: true });
  await nav.getByRole("button", { name: "評価器" }).click();
  await button("評価器を作成").click();
  await page.getByLabel("評価器名").fill("受付番号チェック");
  await page.getByLabel("回答に必要な文字列").fill("受付番号");
  await button("保存").click();
  const row = page.getByRole("button", { name: /受付番号チェック v/ });
  await expect(row).toBeVisible();
  await nav.getByRole("button", { name: "評価セット" }).click();
  await button("セットを作成").click();
  await page.getByLabel("セット名", { exact: true }).fill("受付確認");
  await page.getByRole("checkbox", { name: /受付番号チェック/ }).check();
  await button("評価セットを作成").click();
  await expect(button("セットを編集")).toBeVisible();
  await nav.getByRole("button", { name: "評価器" }).click();
  await expect(row).toContainText("受付確認");
  await row.click();
  await page.getByRole("checkbox", { name: "有効", exact: true }).uncheck();
  await button("保存").click();
  await expect(row).toContainText("v2");
  await page.reload();
  await expect(row).toContainText("無効");
});

test("訂正をケース追加候補として提案し、確認後だけ保存する（#951）", async ({
  page,
  baseURL,
}) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const set = await api.evaluationSets.create({
    environmentId: null,
    settings: {
      name: "宛先の検証",
      defaultRepeat: 1,
      plan: {
        minRate: null,
        candidates: [],
        concurrency: 1,
        collection: { enabled: true, condition: "連絡先の誤り" },
      },
    },
  });
  await page.goto("/#token=e2e-token");
  const group = page
    .getByRole("navigation", { name: "スレッド一覧" })
    .locator("li[data-unassigned] > div.group");
  await group.hover();
  await group.getByRole("button", { name: "未所属に新しいスレッド" }).click();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const composer = main.getByRole("textbox", {
    name: "メッセージ",
    exact: true,
  });
  await composer.fill("見本の請求書の宛先を確認して");
  await composer.press("Enter");
  await expect(
    main.getByText(/サンプル商事の検証用の山田さん宛です/),
  ).toBeVisible();
  await expect(
    main.getByRole("button", { name: "回答のメニュー" }),
  ).toBeVisible();
  await composer.fill("宛先に電話番号は不要です");
  await composer.press("Enter");
  await main
    .getByRole("button", { name: "評価ケースに追加する" })
    .click({ timeout: 15000 });
  const editor = page.getByRole("dialog", { name: "評価ケースに保存" });
  await expect(editor.getByLabel("宛先の検証")).toBeChecked();
  await expect(editor.getByText(/保存時 .*100,000/)).toBeVisible();
  await expect(editor.getByRole("table")).toHaveCount(0);
  expect(
    (await api.evaluationSets.list({ environmentId: null })).find(
      (s) => s.id === set.id,
    )?.caseIds,
  ).toHaveLength(0);
  await editor.getByRole("button", { name: "承認して保存" }).click();
  await expect(editor).toBeHidden();
  await expect(main.getByText(/認証情報を 0 件伏せました/)).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "評価に切り替え" }).click();
  await page
    .getByRole("navigation", { name: "評価", exact: true })
    .getByRole("button", { name: "レビュー", exact: true })
    .click();
  await page.getByRole("button", { name: /ケース追加候補/ }).click();
  await page.getByLabel("候補の状態").selectOption("approved");
  await expect(page.getByText("不要な連絡先を含めた")).toBeVisible();
  expect(
    (await api.evaluationSets.list({ environmentId: null })).find(
      (s) => s.id === set.id,
    )?.caseIds,
  ).toHaveLength(1);
});

test("評価セットをZIPで書き出し、確認して別名で読み込む（#1095）", async ({
  page,
  baseURL,
}, testInfo) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const original = await api.evaluationSets.importBundle({
    environmentId: null,
    name: "移行元の評価セット",
    bundle: {
      schemaVersion: 1,
      set: {
        name: "移行元の評価セット",
        description: "確認用",
        judgeAgent: "claude-code",
        judgeModel: "haiku",
        defaultRepeat: 2,
        plan: { candidates: [], minRate: 80, concurrency: 1 },
      },
      cases: [
        {
          key: "case-1",
          name: "予想した答え",
          expected: "答え",
          snapshot: {
            history: [],
            question: { role: "user", text: "質問", tools: [] },
            originalAnswer: [],
            context: {
              agent: "claude-code",
              model: "haiku",
              task: "",
              references: [],
              tools: [],
            },
          },
        },
      ],
      evaluators: [],
    },
  });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  await page.getByRole("button", { name: /移行元の評価セット/ }).click();
  await page
    .getByRole("button", { name: "ZIPで書き出す", exact: true })
    .click();
  const exportDialog = page.getByRole("dialog", {
    name: "評価セットを書き出す",
  });
  await expect(exportDialog.getByText(/実名や社内の情報/)).toBeVisible();
  const downloaded = page.waitForEvent("download");
  await exportDialog
    .getByRole("button", { name: "書き出す", exact: true })
    .click();
  const file = await downloaded;
  const zipPath = testInfo.outputPath("evaluation.zip");
  await file.saveAs(zipPath);
  await page.getByRole("button", { name: "セット一覧に戻る" }).click();
  await page.getByRole("button", { name: "読み込む", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "評価セットを読み込む" });
  await dialog.getByLabel("ZIPファイル（16 MB以内）").setInputFiles(zipPath);
  await expect(
    dialog.getByText(/1 件の評価ケース・0 件の評価器/),
  ).toBeVisible();
  await expect(dialog.getByLabel("セット名")).toHaveValue("移行元の評価セット");
  await dialog.getByRole("button", { name: "確認して読み込む" }).click();
  await expect(dialog.getByRole("alert")).toContainText("同じ名前");
  await dialog.getByLabel("セット名").fill("移行後の評価セット");
  await dialog.getByText("評価ケースの確認").click();
  await expect(dialog.getByText("予想した答え")).toBeVisible();
  await page.screenshot({
    path: testInfo.outputPath("evaluation-bundle-preview.png"),
  });
  await dialog.getByRole("button", { name: "確認して読み込む" }).click();
  await expect(dialog).toBeHidden();
  await expect(
    page.getByRole("button", { name: "予想した答え", exact: true }),
  ).toBeVisible();
  const sets = await api.evaluationSets.list({ environmentId: null });
  const copied = sets.find((set) => set.name === "移行後の評価セット");
  expect(copied?.caseIds).toHaveLength(1);
  expect(copied?.caseIds[0]).not.toBe(
    sets.find((set) => set.id === original.id)?.caseIds[0],
  );
});

test("評価の時間切れは部分回答付きエラーと表示して再実行できる（#1112）", async ({
  page,
  baseURL,
}, testInfo) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  await api.evaluationSets.importBundle({
    environmentId: null,
    name: "時間切れの確認",
    bundle: {
      schemaVersion: 1,
      set: {
        name: "時間切れの確認",
        description: "",
        judgeAgent: "claude-code",
        judgeModel: "haiku",
        defaultRepeat: 1,
        plan: { candidates: [], minRate: null, concurrency: 1 },
      },
      cases: [
        {
          key: "timeout-1",
          name: "時間切れの評価ケース",
          expected: "完成した回答",
          snapshot: {
            history: [],
            question: { role: "user", text: "質問", tools: [] },
            originalAnswer: [],
            context: {
              agent: "claude-code",
              model: "haiku",
              task: "",
              references: [],
              tools: [],
            },
          },
        },
      ],
      evaluators: [],
    },
  });
  await page.goto("/#token=e2e-token");
  await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox").fill("評価セットを開く");
  await palette.getByRole("option", { name: "評価セットを開く" }).click();
  const nav = page.getByRole("navigation", { name: "評価", exact: true });
  await nav.getByRole("button", { name: "評価セット", exact: true }).click();
  await page.getByRole("button", { name: /時間切れの確認/ }).click();
  await page.getByRole("button", { name: "まとめて再実行" }).click();
  await page
    .getByRole("button", { name: "時間切れの評価ケース", exact: true })
    .click();
  const detail = page.getByRole("region", { name: "時間切れの評価ケース" });
  const errorTrial = detail.getByText("再実行 1 ・ エラー", { exact: true });
  await expect(errorTrial).toBeVisible();
  await errorTrial.click();
  await expect(
    detail.getByText("時間内に回答が終わりませんでした（上限 300 秒）。"),
  ).toBeVisible();
  await expect(detail.getByText("途中までの回答：比較表")).toBeVisible();
  await expect(
    detail.getByText("再実行 1 ・ 不合格", { exact: true }),
  ).toHaveCount(0);
  await page.screenshot({
    path: testInfo.outputPath("evaluation-timeout.png"),
  });
  await detail.getByRole("button", { name: "一覧に戻る" }).click();
  const failedOnly = page.getByRole("checkbox", {
    name: /前回の不合格・エラーのみ/,
  });
  await expect(failedOnly).toBeEnabled();
  await failedOnly.check();
  await page.getByRole("button", { name: "まとめて再実行" }).click();
  await page
    .getByRole("button", { name: "時間切れの評価ケース", exact: true })
    .click();
  await expect(detail.getByText("1 / 1 件合格", { exact: true })).toBeVisible();
  await expect(
    detail.getByText("再実行 1 ・ 合格", { exact: true }),
  ).toBeVisible();
});

test("評価フォルダで共有ケースを明示書き出し・外部編集・再読み込みする（#1124）", async ({
  page,
  baseURL,
}, testInfo) => {
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const fs = await import("node:fs");
  const directory = fs.realpathSync(
    fs.mkdtempSync(
      (await import("node:path")).join(
        (await import("node:os")).tmpdir(),
        "monet-e2e-evals-",
      ),
    ),
  );
  try {
    execFileSync("git", ["-C", directory, "init", "-q"]);
    const env = await api.environments.create({
      name: "評価フォルダ環境",
      directories: [directory],
    });
    const scope = { environmentId: env.id };
    const settings = {
      name: "フォルダ評価セット",
      description: "",
      judgeAgent: "claude-code" as const,
      judgeModel: "haiku",
      defaultRepeat: 1,
      plan: { candidates: [], minRate: null, concurrency: 1 },
    };
    const original = await api.evaluationSets.importBundle({
      ...scope,
      name: settings.name,
      bundle: {
        schemaVersion: 1,
        set: settings,
        cases: [
          {
            key: "case",
            name: "元の評価ケース",
            expected: "回答",
            snapshot: {
              history: [],
              question: { role: "user", text: "質問", tools: [] },
              originalAnswer: [],
              context: {
                agent: "claude-code",
                model: "haiku",
                task: "",
                references: [],
                tools: [],
              },
            },
          },
        ],
        evaluators: [],
      },
    });
    const caseId = (await api.evaluationSets.list(scope)).find(
      (s) => s.id === original.id,
    )?.caseIds[0];
    if (!caseId) throw new Error("fixture");
    await api.evaluationSets.create({
      ...scope,
      settings: { ...settings, name: "共有セット" },
      caseIds: [caseId],
    });
    await page.goto("/#token=e2e-token");
    await expect(page.locator('main[data-claude-state="ready"]')).toBeVisible();
    await page.keyboard.press("ControlOrMeta+k");
    const palette = page.getByRole("dialog", { name: "コマンドパレット" });
    await palette.getByRole("combobox").fill("評価セットを開く");
    await palette.getByRole("option", { name: "評価セットを開く" }).click();
    await page
      .getByRole("combobox", { name: "環境", exact: true })
      .selectOption(env.id);
    await page
      .getByRole("button", { name: "評価フォルダ", exact: true })
      .click();
    const dialog = page.getByRole("dialog", { name: "評価データフォルダ" });
    await dialog
      .getByLabel("評価データディレクトリ（絶対パス）")
      .fill(directory);
    await dialog.getByRole("button", { name: "フォルダを設定" }).click();
    await dialog.getByRole("button", { name: "書き出し", exact: true }).click();
    await expect(dialog.getByText("3件の変更")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("evaluation-folder-export.png"),
    });
    await dialog.getByRole("button", { name: "確認して書き出し" }).click();
    await expect(
      dialog.getByText("書き出ししました（3件の変更）。"),
    ).toBeVisible();
    expect(fs.readdirSync(`${directory}/cases`)).toHaveLength(1);
    const casePath = `${directory}/cases/${caseId}.json`;
    const item = JSON.parse(fs.readFileSync(casePath, "utf8"));
    item.case.name = "外部編集した評価ケース";
    fs.writeFileSync(casePath, JSON.stringify(item));
    await dialog.getByRole("button", { name: "書き出し", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("競合");
    await page.screenshot({
      path: testInfo.outputPath("evaluation-folder-conflict.png"),
    });
    await dialog
      .getByRole("button", { name: "読み込み（更新）", exact: true })
      .click();
    await expect(dialog.getByText("1件の変更")).toBeVisible();
    await dialog
      .getByRole("button", { name: "確認して読み込み（更新）" })
      .click();
    await expect(
      dialog.getByText("読み込み（更新）しました（1件の変更）。"),
    ).toBeVisible();
    expect(
      (await api.evaluationSets.list(scope)).flatMap((s) => s.caseIds),
    ).toEqual([caseId, caseId]);
    await dialog
      .getByRole("button", { name: "読み込み（更新）", exact: true })
      .click();
    await expect(dialog.getByText("0件の変更（変更なし）")).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath("evaluation-folder-read.png"),
    });
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
