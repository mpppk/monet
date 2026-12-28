import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "./fixtures.ts";

test("環境ごとにCoSを開き、別ウィンドウとコマンドパレットから同じ会話に戻る（#1134）", async ({
  page,
  context,
}) => {
  const token = "e2e-token";
  const name = `CoS確認${crypto.randomUUID().slice(0, 6)}`;
  const result = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: `Bearer ${token}` },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(result.ok(), await result.text()).toBe(true);
  const second = await context.newPage();
  await Promise.all(
    [page, second].map(async (p) => {
      await p.goto(`/#token=${token}`);
      const env = p.getByRole("button", { name, exact: true });
      await expect(env).toBeVisible();
      if ((await env.getAttribute("aria-expanded")) === "true")
        await env.click();
      await expect(env).toHaveAttribute("aria-expanded", "false");
      await p.mouse.move(0, 0);
      await env.blur();
      await expect(
        p.getByRole("button", { name: `環境「${name}」のCoSを開く` }),
      ).toBeHidden();
      await env.hover();
      await p
        .getByRole("button", { name: `環境「${name}」のCoSを開く` })
        .click();
      await expect(p).toHaveURL(/\/c\/cos-/);
    }),
  );
  await expect(second).toHaveURL(page.url());
  const url = page.url();
  await page.goto("/tasks");
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+K");
  const palette = page.getByRole("dialog", { name: "コマンドパレット" });
  await palette.getByRole("combobox", { name: "コマンドを検索" }).fill("CoS");
  await palette.getByRole("option", { name: /CoSを開く/ }).click();
  await palette.getByRole("option", { name }).click();
  await expect(page).toHaveURL(url);
  await expect(
    page.locator("li[data-unassigned]").getByText("CoS", { exact: true }),
  ).toHaveCount(0);
});

test("CoSの提案内容を確認し、まとめて開始し、再読み込み後も担当へ移動できる（#1135）", async ({
  page,
}) => {
  const name = "委任テスト";
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  const call = async (path: string, json: object) => {
    const result = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return (
      (await result.json()) as {
        json: { taskId: string; proposal: { title: string } }[];
      }
    ).json;
  };
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト");
  await box.press("Enter");
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  await panel
    .locator("summary")
    .filter({ hasText: "認証調査" })
    .click({ timeout: 8000 });
  await expect(
    panel.locator("details[open]").getByText(/完了条件.*結果を報告/),
  ).toBeVisible();
  await panel.getByRole("button", { name: /まとめて開始/ }).click();
  // 送信した依頼は折りたたんだ別の欄に移り、移り先と状態ごとの件数が分かる（#1224）
  const delegated = page.getByRole("region", { name: "委任した作業" });
  const toggle = delegated.getByRole("button", { name: /^委任した作業 / });
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(delegated.getByRole("status")).toHaveText(
    "2件の依頼を送信し、ここに移しました。",
  );
  await expect(toggle).toContainText("回答終了 2件", { timeout: 10000 });
  await expect(delegated.getByRole("link", { name: "送信済み" })).toHaveCount(
    0,
  );
  await toggle.click();
  await expect(delegated.getByRole("link", { name: "送信済み" })).toHaveCount(
    2,
  );
  await expect(
    delegated.getByRole("button", { name: /を非表示$/ }),
  ).toHaveCount(0);
  await expect(delegated.getByText("回答終了", { exact: true })).toHaveCount(
    2,
    {
      timeout: 10000,
    },
  );
  await delegated
    .getByRole("button", { name: "認証調査をサイドチャットで開く" })
    .click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await side.getByRole("button", { name: "メッセージを追加" }).last().click();
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("結果を再確認");
  await input.press("Enter");
  await expect(
    delegated.locator("summary").filter({ hasText: "結果を再確認" }),
  ).toHaveCount(1, { timeout: 10000 });
  await page.reload();
  await toggle.click();
  await expect(
    delegated.locator("summary").filter({ hasText: "結果を再確認" }),
  ).toHaveCount(1);
  await expect(delegated.getByRole("link", { name: "送信済み" })).toHaveCount(
    2,
  );
  // タスクを完了にした依頼だけが欄から外れ、戻すとまた出る。グラフの担当は減らない
  const rows = await call("cos/list", { id: page.url().split("/c/")[1] });
  const taskId = rows.find((row) => row.proposal.title === "CI調査")?.taskId;
  const links = delegated.getByRole("link", { name: "送信済み" });
  await call("tasks/updateProgress", { id: taskId, status: "in_progress" });
  await call("tasks/updateProgress", { id: taskId, status: "done" });
  await expect(links).toHaveCount(1, { timeout: 10000 });
  await expect(toggle).toContainText("回答終了 1件");
  await call("tasks/updateProgress", { id: taskId, status: "in_progress" });
  await expect(links).toHaveCount(2, { timeout: 10000 });
  await call("tasks/updateProgress", { id: taskId, status: "done" });
  await expect(links).toHaveCount(1, { timeout: 10000 });
  await page
    .getByRole("button", { name: "分岐・経路グラフに切り替え" })
    .click();
  const workers = page.locator('[data-graph-kind="delegation"]');
  await expect(workers).toHaveCount(2);
  await expect(
    page.locator('[data-edge-kind="delegation"][stroke-dasharray="3 2"]'),
  ).toHaveCount(2);
  await expect(workers.first()).toContainText("回答終了");
  await workers.first().hover();
  await expect(
    page.locator('[data-graph-preview-kind="delegation"]'),
  ).toBeVisible();
  await workers.first().click();
  await expect(page).toHaveURL(/\/c\/[a-f0-9-]+$/);
});

test("作業場所を確認して CoS から専用 worktree に委任し、再読み込み後も担当で確認する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const tmp = mkdtempSync(join(tmpdir(), "monet-cos-"));
  const root = join(tmp, "project");
  mkdirSync(root);
  try {
    execFileSync("git", ["init", "-b", "main"], { cwd: root });
    execFileSync(
      "git",
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.com",
        "commit",
        "--allow-empty",
        "-m",
        "init",
      ],
      { cwd: root },
    );
    const name = "並行実装";
    const env = await page.request.post("/orpc/environments/create", {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json: { name, directories: [root] } },
    });
    expect(env.ok()).toBe(true);
    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("CoSの委任テスト");
    await input.press("Enter");
    const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
    await panel
      .getByRole("checkbox", { name: "別の Git worktree で実装" })
      .first()
      .check();
    await expect(panel.getByText(/開始時に .*project の main/)).toBeVisible();
    await panel
      .getByRole("button", { name: "開始", exact: true })
      .first()
      .click();
    const delegated = page.getByRole("region", { name: "委任した作業" });
    await expect(delegated.getByRole("status")).toContainText(
      "を送信し、ここに移しました。",
    );
    await expect(delegated.getByRole("status")).toBeInViewport({ ratio: 1 });
    // 残りの提案は、推奨アクションに残る
    await expect(panel.locator("summary")).toHaveCount(1);
    const toggle = delegated.getByRole("button", { name: /^委任した作業 / });
    await toggle.click();
    // 送信済みのカードには、ブランチ名とパスを出さない
    const links = delegated.getByRole("link", { name: "送信済み" });
    const location = /monet\/[0-9a-f-]{36}|\.monet-worktree-/;
    await expect(links).toHaveCount(1);
    await expect(delegated).not.toContainText(location);
    await expect(toggle).toContainText("回答終了 1件", { timeout: 10000 });
    await expect(delegated).not.toContainText(location);

    // worktree を作ったあとに開始に失敗した依頼では、作業場所の表示を残す
    const hook = join(root, ".git", "hooks", "post-checkout");
    mkdirSync(join(root, ".git", "hooks"), { recursive: true });
    writeFileSync(
      hook,
      '#!/bin/sh\n[ -n "$HOOKED" ] || HOOKED=1 git checkout -q --detach\n',
      { mode: 0o755 },
    );
    await panel
      .getByRole("checkbox", { name: "別の Git worktree で実装" })
      .check();
    await expect(panel.getByText(/開始時に .*project の main/)).toBeVisible();
    await panel.getByRole("button", { name: "開始", exact: true }).click();
    const retry = panel.getByRole("button", { name: "再試行" });
    await expect(retry).toBeVisible();
    await expect(panel).toContainText(location);
    rmSync(hook);
    const [branch, path] = (
      (await panel.getByText(/^monet\/.* · /).textContent()) ?? ""
    ).split(" · ");
    execFileSync("git", ["checkout", "-q", branch ?? ""], { cwd: path });
    await retry.click();
    await expect(links).toHaveCount(2);
    await expect(delegated).not.toContainText(location);
    await links.first().click();
    const details = page.getByText(/Git worktree · monet/);
    await details.click();
    await expect(page.getByText(/未統合コミット 0件/)).toBeVisible();
    const label = (await details.textContent()) ?? "";
    await page.reload();
    await expect(details).toHaveText(label);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("CoSの確認事項から担当の承認カードを開き、却下と後で（スヌーズ）を同期する（#1137）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const name = "返事待ちの確認";
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  const cos = page.getByRole("button", { name: `環境「${name}」のCoSを開く` });
  await cos.click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト 返事待ち");
  await box.press("Enter");
  const start = (title: string) =>
    page
      .locator("summary")
      .filter({ hasText: title })
      .locator("../..")
      .getByRole("button", { name: "開始", exact: true })
      .click();
  await start("認証調査");
  const inbox = page.getByRole("region", { name: "AIからの確認事項" }).first();
  await expect(inbox).toContainText("AIからの確認事項（2件）", {
    timeout: 12000,
  });
  await start("CI調査");
  await expect(inbox).toContainText("承認待ち（1件）", { timeout: 12000 });
  const badge = page.getByRole("img", { name: /CoSの返事待ち/ });
  await expect(badge).toHaveText("3", { timeout: 12000 });
  await inbox.getByRole("button", { name: "承認カードを開く" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  const card = side.getByRole("region", { name: "ツール実行の承認" });
  await expect(card).toContainText("touch e2e.txt");
  await card.getByRole("button", { name: "拒否" }).click();
  await card.getByRole("button", { name: "拒否する" }).click();
  await expect(inbox).not.toContainText("承認待ち", { timeout: 10000 });
  await expect(badge).toHaveText("2", { timeout: 10000 });

  await inbox.getByRole("button", { name: "確認事項に回答する" }).click();
  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  await expect(dialog).toContainText("担当：認証調査");
  await expect(dialog.getByText("1 / 2")).toBeVisible();
  await dialog.getByRole("button", { name: "後で" }).click();
  await expect(dialog.getByText("1 / 1")).toBeVisible();
  await dialog.getByRole("button", { name: "後で" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(badge).toHaveCount(0, { timeout: 10000 });
  await page.reload();
  await expect(
    page.getByRole("region", { name: "委任した作業" }),
  ).toBeVisible();
  await expect(inbox).toHaveCount(0);
});

test("CoSの確認事項ダイアログで複数担当にまとめて回答し、直接回答済みの担当との競合を検知する（#1138）", async ({
  page,
}) => {
  test.setTimeout(90000);
  const name = "まとめて回答の確認";
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト 一括返信");
  await box.press("Enter");
  const start = (title: string) =>
    page
      .locator("summary")
      .filter({ hasText: title })
      .locator("../..")
      .getByRole("button", { name: "開始", exact: true })
      .click();
  await start("認証調査");
  const inbox = page.getByRole("region", { name: "AIからの確認事項" }).first();
  await expect(inbox).toContainText("AIからの確認事項（1件）", {
    timeout: 15000,
  });
  await start("CI調査");
  await expect(inbox).toContainText("AIからの確認事項（2件）", {
    timeout: 15000,
  });

  // 2 問目（CI調査）の会話 ID を取得しておく（ダイアログを開いたまま直接回答を再現する）
  const cosId = page.url().split("/c/")[1]?.split("?")[0] ?? "";
  const listed = await page.request.post("/orpc/replies/list", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { id: cosId } },
  });
  const rows = (
    (await listed.json()) as {
      json: { chatId: string; title: string }[];
    }
  ).json;
  const ciChatId = rows.find((r) => r.title === "CI調査")?.chatId;
  expect(ciChatId).toBeTruthy();

  await inbox.getByRole("button", { name: "確認事項に回答する" }).click();
  const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
  await expect(dialog.getByText("1 / 2")).toBeVisible();
  await expect(dialog).toContainText("担当：認証調査");
  await expect(dialog).toContainText("認証の移行方法を決める段階です。");
  await dialog.getByRole("radio", { name: "段階移行" }).check();
  await dialog.getByRole("button", { name: "次の質問" }).click();
  await expect(dialog.getByText("2 / 2")).toBeVisible();
  await expect(dialog).toContainText("担当：CI調査");
  await expect(dialog).toContainText("依頼：CIの再実行を聞く");
  await expect(dialog).not.toContainText("認証の移行方法を決める段階です。");
  await dialog
    .getByRole("textbox", { name: /CIはいつ再実行しますか/ })
    .fill("見送り");

  // 送信前に CI調査 へ直接回答された状態を再現する
  const direct = await page.request.post("/orpc/queue/add", {
    headers: { Authorization: "Bearer e2e-token" },
    data: {
      json: {
        chatId: ciChatId,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "担当で直接回答" }],
        },
      },
    },
  });
  expect(direct.ok()).toBe(true);

  await dialog.getByRole("button", { name: "回答を送信" }).click();
  await expect(dialog.getByRole("alert")).toContainText("CI調査:", {
    timeout: 10000,
  });
  await expect(dialog.getByText("1 / 1")).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const delegated = page.getByRole("region", { name: "委任した作業" });
  await delegated.getByRole("button", { name: /^委任した作業 / }).click();
  await expect(delegated).toContainText("判断を反映しました。", {
    timeout: 12000,
  });
});

test("ルーティンの実行先を環境のCoSに固定し、見回り・停止・変更を行う（#1139）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const name = "定期報告の確認";
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name: "設定", exact: true }).click();
  await page.getByRole("menuitem", { name: "ルーティン", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "ルーティン" });
  await dialog.getByRole("button", { name: "新しいルーティン" }).click();
  await dialog
    .getByRole("textbox", { name: "名前", exact: true })
    .fill("朝の見回り");
  await dialog
    .getByRole("combobox", { name: "環境", exact: true })
    .selectOption({ label: name });
  await dialog.getByRole("combobox", { name: "実行先" }).selectOption("cos");
  const mode = dialog.getByRole("combobox", { name: "CoSの実行内容" });
  await mode.selectOption("patrol");
  const save = dialog.getByRole("button", { name: "保存", exact: true });
  await save.click();
  const run = dialog.getByRole("button", { name: "今すぐ実行" });
  await run.click();
  const history = dialog.getByRole("region", { name: "実行履歴" });
  await expect(history).toContainText("新しい停滞 0件");
  await dialog.getByRole("button", { name: "停止", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "有効にする" }),
  ).toBeVisible();
  await mode.selectOption("watch");
  await dialog.getByRole("textbox", { name: "プロンプト" }).fill("常に未達成");
  await save.click();
  await expect(dialog.getByText("監視モード", { exact: true })).toBeVisible();
});

test("選んだ提案だけを自動委任し、再読込後も重複しない（#1140）", async ({
  page,
}) => {
  const name = "自動委任" + crypto.randomUUID().slice(0, 6);
  const env = await page.request.post("/orpc/environments/create", {
    headers: { Authorization: "Bearer e2e-token" },
    data: { json: { name, directories: [process.cwd()] } },
  });
  expect(env.ok()).toBe(true);
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: "環境「" + name + "」のCoSを開く" })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト");
  await box.press("Enter");
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  const add = panel.getByRole("button", { name: "この提案を自動委任" });
  await expect(add).toHaveCount(2);
  const limit = panel.getByRole("combobox", { name: /同時実行上限/ });
  await limit.selectOption("2");
  await add.first().click();
  const toggle = page
    .getByRole("region", { name: "委任した作業" })
    .getByRole("button", { name: /^委任した作業 / });
  await expect(toggle).toContainText("回答終了 1件", { timeout: 15000 });
  await page.reload();
  await expect(limit).toHaveValue("2");
  await expect(add).toHaveCount(1);
  await toggle.click();
  await expect(page.getByRole("link", { name: "送信済み" })).toHaveCount(1);
});
