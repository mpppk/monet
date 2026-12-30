import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/fetch";
import type { RouterClient } from "@orpc/server";
import type { Locator } from "@playwright/test";
import type { Router } from "../../src/router.ts";
import { startMenus, startWhenReady } from "./cos-start-menu.ts";
import { expect, type Page, test } from "./fixtures.ts";
import { returnPopupToOpener } from "./popup-return.ts";

const middle = async (target: Locator) => {
  const box = await target.boundingBox();
  if (box === null) throw new Error("表示されていません");
  return box.y + box.height / 2;
};

/** 入力欄の下で、worktree のブランチ名が環境名と同じ行に並び、押すと詳細を読める（#1241）。 */
const expectWorktreeInOneLine = async (region: Locator, name: string) => {
  const env = region.getByRole("button", { name: `環境: ${name}` });
  const chip = region.getByRole("button", { name: /^Git worktree: monet\// });
  await expect(chip).toHaveText(/^monet\/[0-9a-f-]{36}$/);
  await expect(chip).toHaveAttribute("title", /^Git worktree: monet\//);
  const timer = region.getByTestId("prompt-cache");
  await expect(timer).toBeVisible();
  const y = await middle(env);
  expect(Math.abs((await middle(chip)) - y)).toBeLessThan(3);
  // 環境名は省略せず、ブランチ名を先に縮める
  expect(
    await env
      .locator("span")
      .evaluate((label) => label.scrollWidth <= label.clientWidth),
  ).toBe(true);
  await chip.click();
  const panel = region.getByRole("dialog", { name: "Git worktree の詳細" });
  await expect(panel).toContainText((await chip.textContent()) ?? "");
  await expect(panel).toContainText(".monet-worktree-");
  await expect(panel).toContainText(/基点main（[0-9a-f]{10}）/);
  await expect(panel).toContainText("未統合コミット 0件");
  await expect(panel).toBeInViewport({ ratio: 1 });
  expect(await middle(env)).toBe(y);
  await panel.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(chip).toBeFocused();
  return { env, chip, timer, y };
};

const commit = (root: string, message: string) =>
  execFileSync(
    "git",
    [
      ...["-c", "user.name=Test", "-c", "user.email=test@example.com"],
      ...["commit", "-q", "--allow-empty", "-m", message],
    ],
    { cwd: root },
  );

/** 一時ディレクトリに、コミットが 1 つある Git のリポジトリを作る。使い終わったら tmp を消す。 */
const repository = () => {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), "monet-cos-")));
  const root = join(tmp, "project");
  mkdirSync(root);
  execFileSync("git", ["init", "-b", "main"], { cwd: root });
  commit(root, "init");
  return { tmp, root };
};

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
        json: {
          taskId: string;
          taskStatus: string;
          proposal: { title: string };
        }[];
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
  // 依頼の本文は出さず、始める前のアクション名はただの文字にする（#1274）
  await expect(panel.getByText("認証調査", { exact: true })).toBeVisible({
    timeout: 8000,
  });
  await expect(panel.locator("details")).toHaveCount(0);
  await expect(panel.getByText(/完了条件/)).toHaveCount(0);
  await expect(panel.getByRole("link")).toHaveCount(0);
  await panel.getByRole("button", { name: /まとめて開始/ }).click();
  // 送信した依頼は折りたたんだ別の欄に移り、移り先と状態ごとの件数が分かる（#1224）
  const delegated = page.getByRole("region", { name: "開始済みアクション" });
  const toggle = delegated.getByRole("button", {
    name: /^開始済みアクション /,
  });
  await expect(panel).toHaveCount(0);
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(delegated.getByRole("status")).toHaveText(
    "2件のアクションを開始し、ここに移しました。",
  );
  await expect(toggle).toContainText("回答終了 2件", { timeout: 10000 });
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(0);
  // 開始した2件は、CoS の会話に1枚の記録として出る（#1214）
  const main = page.getByRole("region", { name: "メインのチャット" });
  const note = main.locator("[data-thread-note]");
  await expect(note).toHaveCount(1);
  await expect(note.getByRole("listitem")).toHaveCount(2);
  await expect(note).toContainText("「認証調査」を開始");
  await expect(note).not.toContainText(/手動|AI/);
  await toggle.click();
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(2);
  await expect(
    delegated.getByRole("button", { name: /を非表示$/ }),
  ).toHaveCount(0);
  await expect(delegated.getByText("回答終了", { exact: true })).toHaveCount(
    2,
    {
      timeout: 10000,
    },
  );
  // 行の右端の「>」から、担当の会話をサイドチャットで開く（#1248）
  const openSide = delegated.getByRole("button", {
    name: "認証調査をサイドチャットで開く",
  });
  await openSide.hover();
  await expect(page.getByRole("tooltip")).toHaveText("サイドチャットで開く");
  const sent = await openSide
    .locator("..")
    .getByRole("link", { name: "認証調査", exact: true })
    .boundingBox();
  const chevron = await openSide.boundingBox();
  expect(chevron?.x).toBeGreaterThan((sent?.x ?? 0) + (sent?.width ?? 0));
  await openSide.click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await side.getByRole("button", { name: "メッセージを追加" }).last().click();
  const input = side.getByRole("textbox", {
    name: "サイドチャットのメッセージ",
  });
  await input.fill("結果を再確認");
  await input.press("Enter");
  await expect(
    delegated.locator("[data-cos-action]").filter({ hasText: "結果を再確認" }),
  ).toHaveCount(1, { timeout: 10000 });
  await page.reload();
  await toggle.click();
  await expect(
    delegated.locator("[data-cos-action]").filter({ hasText: "結果を再確認" }),
  ).toHaveCount(1);
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(2);
  // タスクを完了にした依頼だけが欄から外れ、戻すとまた出る。グラフの担当は減らない
  const rows = await call("cos/list", { id: page.url().split("/c/")[1] });
  // 開始した依頼のタスクは「進行中」になり、回答が終わってもそのまま（#1256）
  expect(rows.map((row) => row.taskStatus)).toEqual([
    "in_progress",
    "in_progress",
  ]);
  const taskId = rows.find((row) => row.proposal.title === "CI調査")?.taskId;
  const links = delegated.getByRole("link", { name: /調査$/ });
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

test("推奨アクションの記録から担当を開き、次の送信で一度だけAIへ渡す（#1214）", async ({
  page,
}) => {
  const name = `記録の確認${crypto.randomUUID().slice(0, 6)}`;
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
  const main = page.getByRole("region", { name: "メインのチャット" });
  const send = async (text: string) => {
    const add = main.getByRole("button", { name: "メッセージを追加" });
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    // 担当の会話から戻った直後は、読み込み終わるのを待つ
    await expect(add.or(box)).toBeVisible();
    if (await add.isVisible()) await add.click();
    await box.fill(text);
    await box.press("Enter");
  };
  await send("CoSの委任テスト");
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  await panel
    .getByRole("button", { name: "CI調査を非表示" })
    .click({ timeout: 8000 });
  const start = panel.getByRole("button", { name: "開始", exact: true });
  await expect(start).toHaveCount(1);
  await start.click();
  const note = main.locator("[data-thread-note]");
  await expect(note.getByRole("listitem")).toHaveCount(2);
  await expect(note.getByRole("listitem")).toHaveText([
    "「CI調査」を見送り",
    "「認証調査」を開始",
  ]);
  await expect(note.getByRole("button", { name: /会話を開く/ })).toHaveCount(0);
  const cosUrl = page.url();
  await note.getByRole("link", { name: "認証調査", exact: true }).click();
  await expect(page).not.toHaveURL(cosUrl);
  await page.goBack();
  await expect(page).toHaveURL(cosUrl);
  await send("届いた背景記録を教えて");
  // 画面では省いた情報も、AI には渡す
  await expect(
    main.getByText(
      /背景記録あり:.*見送り: CI調査 \/ 新規タスク「CI調査」.*開始（手動）: 認証調査.*chat_id: /s,
    ),
  ).toBeVisible();
  await send("届いた背景記録を教えて");
  await expect(main.getByText("背景記録なし")).toBeVisible();
});

test("サイドチャットと別ウィンドウでも、開始済みアクションと記録を同じ表示にし、名前から担当を開く（#1274）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const name = `表示の確認${crypto.randomUUID().slice(0, 6)}`;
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
  const main = page.getByRole("region", { name: "メインのチャット" });
  const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("届いた背景記録を教えて");
  await box.press("Enter");
  const answer = main.locator("[data-assistant-message]").last().locator("p");
  await expect(
    main.getByRole("button", { name: "回答をコピー" }),
  ).toBeVisible();
  await answer.first().evaluate((paragraph) => {
    const range = document.createRange();
    range.selectNodeContents(paragraph);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
  });
  const toolbar = main.getByRole("toolbar", { name: "選択範囲の操作" });
  await toolbar.getByRole("button", { name: "質問", exact: true }).click();
  await toolbar.getByRole("menuitem", { name: "サイドチャットで質問" }).click();
  const side = page.getByRole("complementary", { name: "サイドチャット" });
  await side
    .getByRole("textbox", { name: "サイドチャットのメッセージ" })
    .fill("CoSの委任テスト");
  await side.getByRole("button", { name: "送信", exact: true }).click();
  await side
    .getByRole("button", { name: "まとめて開始（2件）" })
    .click({ timeout: 10000 });

  const expectActions = async (pane: Locator) => {
    const delegated = pane.getByRole("region", { name: "開始済みアクション" });
    const toggle = delegated.getByRole("button", {
      name: /^開始済みアクション /,
    });
    await expect(toggle).toContainText("回答終了 2件", { timeout: 15000 });
    if ((await toggle.getAttribute("aria-expanded")) === "false")
      await toggle.click();
    const note = pane.locator("[data-thread-note]");
    await expect(note.getByRole("listitem")).toHaveCount(2, { timeout: 10000 });
    await expect(note).not.toContainText(/手動|AI|会話を開く/);
    for (const area of [delegated, note])
      await expect(
        area.getByRole("link", { name: "認証調査", exact: true }),
      ).toHaveAttribute("href", /^\/c\/[0-9a-f-]{36}$/);
    await expect(delegated.locator("details")).toHaveCount(0);
    // 記録は見出しを出さず、ベルで始まる 1 行にする。タスク名はその画面のツールチップで確かめる
    await expect(note.getByText("推奨アクションの記録")).toHaveCount(0);
    await expect(note.locator("li svg.lucide-bell")).toHaveCount(2);
    const link = note.getByRole("link", { name: "認証調査", exact: true });
    await link.hover();
    await expect(pane.page().getByRole("tooltip")).toContainText(
      /「認証調査」を開始タスク: /,
    );
    await pane.page().mouse.move(0, 0);
    return link;
  };
  await expectActions(side);
  // 生成中は文字ではなく、左ペインと同じアイコンにする。ほかの状態は文字のまま
  const showState = async (state: string, queued: boolean) => {
    await page.unroute("**/orpc/cos/list");
    await page.route("**/orpc/cos/list", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const row of body.json)
        if (row.report) Object.assign(row.report, { state, queued });
      await route.fulfill({ response, json: body });
    });
  };
  const card = side
    .getByRole("region", { name: "開始済みアクション" })
    .locator("[data-cos-action]")
    .first();
  const icon = card.getByRole("img", { name: "生成中" });
  await showState("生成中", true);
  await expect(icon).toBeVisible({ timeout: 10000 });
  await expect(icon).toHaveAttribute("title", "生成中");
  await expect(card).toContainText("予約あり");
  await expect(card).not.toContainText("生成中");
  await showState("承認待ち", true);
  await expect(card).toContainText("承認待ち・予約あり", { timeout: 10000 });
  await expect(icon).toHaveCount(0);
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
  const link = await expectActions(
    popup.getByRole("complementary", { name: "サイドチャット" }),
  );
  const href = (await link.getAttribute("href")) ?? "";
  // キーボードだけでも開ける
  await link.focus();
  await popup.keyboard.press("Enter");
  await expect(popup).toHaveURL(new RegExp(`${href}$`));
});

/** 新しい環境の CoS を開き、提案を登録したあとも回答を続けさせる（#1226）。 */
const openGeneratingCos = async (page: Page) => {
  const name = `生成中の開始${crypto.randomUUID().slice(0, 6)}`;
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
  await box.fill("CoSの委任テスト 生成を続ける");
  await box.press("Enter");
};
const cosPane = (page: Page) => ({
  panel: page.getByRole("region", { name: "CoSの推奨アクション" }),
  // 送信した依頼は、生成中でも折りたたんだ「開始済みアクション」に移る（#1224）
  delegated: page.getByRole("region", { name: "開始済みアクション" }),
  toggle: page.getByRole("button", { name: /^開始済みアクション / }),
  main: page.getByRole("region", { name: "メインのチャット" }),
  stop: page.getByRole("button", { name: "停止", exact: true }),
});

test("CoSの生成中に別の画面からも開始でき、回答は続き、記録は一度だけ渡る（#1226）", async ({
  page,
  context,
}) => {
  test.setTimeout(60000);
  await openGeneratingCos(page);
  const { panel, delegated, toggle, main, stop } = cosPane(page);
  await panel
    .getByRole("button", { name: "まとめて開始（2件）" })
    .click({ timeout: 8000 });
  await toggle.click();
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(2);
  await expect(stop).toBeVisible();
  // 生成中に開いた別の画面で、あとから登録された提案を始める
  const second = await context.newPage();
  await second.goto(page.url());
  const other = cosPane(second);
  const start = other.panel.getByRole("button", { name: "開始", exact: true });
  await expect(start).toHaveCount(1, { timeout: 10000 });
  await start.click();
  await expect(other.panel).toHaveCount(0);
  await other.toggle.click();
  await expect(
    other.delegated.getByRole("link", { name: /調査$/ }),
  ).toHaveCount(3);
  await expect(other.stop).toBeVisible();
  await expect(stop).toBeVisible();
  for (const pane of [main, other.main]) {
    await expect(pane.getByText(/最後まで答えました。/)).toBeVisible({
      timeout: 20000,
    });
    const note = pane.locator("[data-thread-note]");
    await expect(note).toHaveCount(1, { timeout: 10000 });
    await expect(note.getByRole("listitem")).toHaveCount(3);
  }
  await expect(stop).toBeHidden();
  const send = async (text: string) => {
    const add = main.getByRole("button", { name: "メッセージを追加" });
    if (await add.isVisible().catch(() => false)) await add.click();
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill(text);
    await box.press("Enter");
  };
  await send("届いた背景記録を教えて");
  await expect(main.getByText(/背景記録あり:.*追加調査/s)).toBeVisible();
  await send("届いた背景記録を教えて");
  await expect(main.getByText("背景記録なし")).toBeVisible();
});

test("CoSの生成を止めて再生成しても開始と記録が残り、生成中に登録した自動委任は回答のあとに始まる（#1226）", async ({
  page,
}) => {
  test.setTimeout(60000);
  await openGeneratingCos(page);
  const { panel, delegated, toggle, main, stop } = cosPane(page);
  const start = panel.getByRole("button", { name: "開始", exact: true });
  await expect(start).toHaveCount(2, { timeout: 8000 });
  await start.first().click();
  const sent = delegated.getByRole("link", { name: /調査$/ });
  await toggle.click();
  await expect(sent).toHaveCount(1);
  await expect(start).toHaveCount(1);
  await expect(stop).toBeVisible();
  await stop.click();
  const note = main.locator("[data-thread-note]");
  await expect(note.getByRole("listitem")).toHaveCount(1, { timeout: 10000 });
  await expect(toggle).toContainText("回答終了 1件", { timeout: 10000 });
  await main.getByRole("button", { name: "再生成" }).click();
  await expect(stop).toBeVisible();
  await startWhenReady(panel);
  await expect(panel.getByText(/作業場所が重なるため待機中/)).toBeVisible();
  await expect(sent).toHaveCount(1);
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(sent).toHaveCount(2, { timeout: 15000 });
  await expect(panel).toHaveCount(0);
  await expect(note.getByRole("listitem")).toHaveCount(2, { timeout: 10000 });
  await expect(note.last()).toContainText("「認証調査」を開始");
  await page.reload();
  await expect(note.getByRole("listitem")).toHaveCount(2);
  await toggle.click();
  await expect(sent).toHaveCount(2);
});

/** カードに出さない、基点とブランチの説明（#1270）。 */
const baseNote = /基点|専用ブランチ|未コミットの変更/;

test("作業場所を確認して CoS から専用 worktree に委任し、再読み込み後も担当で確認する", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { tmp, root } = repository();
  try {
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
    // 基点の説明は出さず、確認できないときだけ理由を出す（#1270）
    await expect(panel).not.toContainText(baseNote);
    await panel
      .getByRole("button", { name: "開始", exact: true })
      .first()
      .click();
    const delegated = page.getByRole("region", { name: "開始済みアクション" });
    await expect(delegated.getByRole("status")).toContainText(
      "を開始し、ここに移しました。",
    );
    await expect(delegated.getByRole("status")).toBeInViewport({ ratio: 1 });
    // 残りの提案は、推奨アクションに残る
    await expect(panel.locator("[data-cos-action]")).toHaveCount(1);
    const toggle = delegated.getByRole("button", {
      name: /^開始済みアクション /,
    });
    await toggle.click();
    // 送信済みのカードには、ブランチ名とパスを出さない
    const links = delegated.getByRole("link", { name: /調査$/ });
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
    await panel.getByRole("button", { name: "開始", exact: true }).click();
    const retry = panel.getByRole("button", { name: "再試行" });
    await expect(retry).toBeVisible();
    // 失敗した提案は自動委任に登録できないので、再試行だけを出す
    await expect(startMenus(panel)).toHaveCount(0);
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
    const main = page.getByRole("region", { name: "メインのチャット" });
    const row = await expectWorktreeInOneLine(main, name);
    expect(Math.abs((await middle(row.timer)) - row.y)).toBeLessThan(3);
    const label = (await row.chip.textContent()) ?? "";
    // 狭くなったら、ブランチ名だけを省略して 1 行を保つ
    const viewport = page.viewportSize();
    await page.setViewportSize({ width: 820, height: 720 });
    const truncated = (button: Locator) =>
      button
        .locator("span")
        .evaluate((text) => text.scrollWidth > text.clientWidth);
    await expect.poll(() => truncated(row.chip)).toBe(true);
    expect(await truncated(row.env)).toBe(false);
    const narrow = await middle(row.env);
    for (const item of [row.chip, row.timer])
      expect(Math.abs((await middle(item)) - narrow)).toBeLessThan(3);
    if (viewport !== null) await page.setViewportSize(viewport);

    // サイドチャットと、その別ウィンドウでも同じ表示にする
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
    await toolbar
      .getByRole("menuitem", { name: "サイドチャットで質問" })
      .click();
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    const sideInput = side.getByRole("textbox", {
      name: "サイドチャットのメッセージ",
    });
    await sideInput.fill("分岐の確認");
    // 開いた直後の Enter は無視されることがあるので、送信できる状態を待って押す
    await side.getByRole("button", { name: "送信", exact: true }).click();
    await expect(side.locator("[data-assistant-message]").last()).toContainText(
      "分岐の確認",
    );
    // 分岐した会話でも、担当の会話と同じ作業場所を示す（#1252）
    const sideRow = await expectWorktreeInOneLine(side, name);
    await expect(sideRow.chip).toHaveText(label);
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
    const popupRow = await expectWorktreeInOneLine(
      popup.getByRole("complementary", { name: "サイドチャット" }),
      name,
    );
    await expect(popupRow.chip).toHaveText(label);
    await returnPopupToOpener(popup);

    // 確認できないことは、閉じたままでも伝える
    const chip = main.getByRole("button", { name: /^Git worktree/ });
    const failed = main.getByRole("alert");
    await page.route("**/orpc/cos/worktree", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.json.status = null;
      await route.fulfill({ response, json: body });
    });
    await page.reload();
    await expect(failed).toHaveText(
      "変更を確認できません。作業場所は保持しています。",
    );
    await expect(chip).toHaveText(label);
    await expect(chip).toHaveAccessibleName(/変更を確認できません/);
    await page.unroute("**/orpc/cos/worktree");
    await page.route("**/orpc/cos/worktree", (route) => route.abort());
    await page.reload();
    await expect(failed).toHaveText("作業場所を確認できません。");
    await expect(chip).toHaveText("作業場所を確認できません。");
    expect(
      Math.abs((await middle(chip)) - (await middle(row.env))),
    ).toBeLessThan(3);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("環境の設定で worktree を既定にし、選んだ提案を自動委任でも専用の worktree で始める（#1228）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { tmp, root } = repository();
  try {
    const name = "並行の既定";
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
    const worktree = panel.getByRole("checkbox", {
      name: "別の Git worktree で実装",
    });
    await expect(worktree).toHaveCount(2);
    await expect(worktree.first()).not.toBeChecked();

    const openSettings = async () => {
      await page.getByRole("button", { name, exact: true }).hover();
      await page
        .getByRole("button", { name: `環境「${name}」のメニュー` })
        .click();
      await page.getByRole("menuitem", { name: "環境の設定" }).click();
    };
    await openSettings();
    const dialog = page.getByRole("dialog", { name: "環境の設定" });
    const limit = dialog.getByRole("combobox", {
      name: "自動委任の同時実行数",
    });
    const standard = dialog.getByRole("checkbox", {
      name: "新しい担当は別の Git worktree で実装",
    });
    const events = dialog.getByRole("checkbox", {
      name: "担当の状況が変わったら自動で報告",
    });
    const daily = dialog.getByRole("checkbox", {
      name: "変わったタスクを1日1回まとめて報告",
    });
    await expect(limit).toHaveValue("1");
    await expect(events).toBeChecked();
    await expect(daily).toBeChecked();
    await expect(limit.getByRole("option")).toHaveText(
      Array.from({ length: 8 }, (_, i) => `${i + 1}件`),
    );
    await limit.selectOption("8");
    await standard.check();
    await events.uncheck();
    await daily.uncheck();
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await openSettings();
    await expect(limit).toHaveValue("8");
    await expect(standard).toBeChecked();
    await expect(events).not.toBeChecked();
    await expect(daily).not.toBeChecked();
    await dialog.getByRole("button", { name: "キャンセル" }).click();

    // 環境の設定に合わせた初期値は、提案ごとに変えられる
    await expect(worktree.first()).toBeChecked();
    await expect(worktree.last()).toBeChecked();
    await expect(panel).not.toContainText(baseNote);
    await worktree.last().uncheck();
    await startWhenReady(panel);
    const delegated = page.getByRole("region", { name: "開始済みアクション" });
    const toggle = delegated.getByRole("button", {
      name: /^開始済みアクション /,
    });
    await expect(toggle).toContainText("回答終了 1件", { timeout: 15000 });
    await toggle.click();
    const links = delegated.getByRole("link", { name: /調査$/ });
    await expect(links).toHaveCount(1);
    // 使った作業場所と基点は、送信済みのカードではなく担当の会話で確認する
    await expect(delegated).not.toContainText(
      /monet\/[0-9a-f-]{36}|\.monet-worktree-|基点/,
    );
    await links.click();
    await page.getByRole("button", { name: /^Git worktree: monet\// }).click();
    await expect(
      page.getByRole("dialog", { name: "Git worktree の詳細" }),
    ).toContainText(/基点main（[0-9a-f]{10}）/);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("まとめて開始は、カードごとの worktree の選択を反映する（#1228）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const { tmp, root } = repository();
  try {
    const name = "まとめて並行";
    const env = await page.request.post("/orpc/environments/create", {
      headers: { Authorization: "Bearer e2e-token" },
      data: {
        json: {
          name,
          directories: [root],
          cosSettings: { limit: 1, worktree: true, events: true },
        },
      },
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
    const worktree = panel.getByRole("checkbox", {
      name: "別の Git worktree で実装",
    });
    await expect(worktree).toHaveCount(2);
    await worktree.last().uncheck();
    await expect(worktree.last()).not.toBeChecked();
    const listed = page.waitForResponse(
      async (r) =>
        r.url().includes("/orpc/cos/list") &&
        ((await r.json()) as { json: { chatId: string | null }[] }).json.filter(
          (row) => row.chatId,
        ).length === 2,
    );
    await panel.getByRole("button", { name: "まとめて開始（2件）" }).click();
    const { json: rows } = (await (await listed).json()) as {
      json: { chatId: string; proposal: { workspace?: { path: string } } }[];
    };
    const paths = rows.map((row) => row.proposal.workspace?.path);
    expect(paths.filter(Boolean)).toHaveLength(1);
    const response = await page.request.post("/orpc/chats/list", {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json: {} },
    });
    const { json: chats } = (await response.json()) as {
      json: { id: string; cwd: string }[];
    };
    for (const row of rows)
      expect(chats.find(({ id }) => id === row.chatId)?.cwd).toBe(
        row.proposal.workspace?.path ?? root,
      );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("worktree の基点を確認できなくても、原因を直せば再読み込みせずに始められる（#1228）", async ({
  page,
}) => {
  const { tmp, root } = repository();
  try {
    execFileSync("git", ["checkout", "-q", "--detach"], { cwd: root });
    const name = "基点の確認";
    const env = await page.request.post("/orpc/environments/create", {
      headers: { Authorization: "Bearer e2e-token" },
      data: {
        json: {
          name,
          directories: [root],
          cosSettings: { limit: 1, worktree: true, events: true },
        },
      },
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
    await expect(panel.getByText(/基点のブランチを確認できません/)).toHaveCount(
      2,
    );
    const start = panel.getByRole("button", { name: "開始", exact: true });
    await start.first().click();
    await expect(page.getByRole("alert")).toContainText(
      "worktree の基点を確認できないため開始しませんでした",
    );
    await expect(start).toHaveCount(2);
    execFileSync("git", ["checkout", "-q", "main"], { cwd: root });
    await start.first().click();
    await expect(
      page
        .getByRole("region", { name: "開始済みアクション" })
        .getByRole("status"),
    ).toContainText("を開始し、ここに移しました。");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("画面を開いた後に基点が進んでも、手動の開始は止まらず今の基点から始まる（#1270）", async ({
  page,
}) => {
  const { tmp, root } = repository();
  try {
    const name = "進んだ基点";
    const env = await page.request.post("/orpc/environments/create", {
      headers: { Authorization: "Bearer e2e-token" },
      data: {
        json: {
          name,
          directories: [root],
          cosSettings: { limit: 1, worktree: true, events: true },
        },
      },
    });
    expect(env.ok()).toBe(true);
    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const previewed = page.waitForResponse(/\/orpc\/cos\/preview$/);
    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("CoSの委任テスト");
    await input.press("Enter");
    const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
    const start = panel.getByRole("button", { name: "開始", exact: true });
    await expect(start).toHaveCount(2);
    await previewed;
    await expect(panel).not.toContainText(baseNote);
    commit(root, "advance");
    const head = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: root,
      encoding: "utf8",
    }).trim();
    await start.first().click();
    await expect(
      page
        .getByRole("region", { name: "開始済みアクション" })
        .getByRole("status"),
    ).toContainText("を開始し、ここに移しました。");
    await expect(page.getByRole("alert")).toHaveCount(0);
    const heads = execFileSync(
      "git",
      ["for-each-ref", "--format=%(objectname)", "refs/heads/monet"],
      { cwd: root, encoding: "utf8" },
    );
    expect(heads.trim()).toBe(head);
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
      .locator("[data-cos-action]")
      .filter({ hasText: title })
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
    page.getByRole("region", { name: "開始済みアクション" }),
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
      .locator("[data-cos-action]")
      .filter({ hasText: title })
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

  // 担当が複数でも、直接送ることが送信前に分かる（#1278）
  await expect(dialog).toContainText(
    "2件の担当の会話へ、回答済みの 2件を担当ごとにまとめて直接送信します。",
  );
  await dialog.getByRole("button", { name: "回答を送信" }).click();
  await expect(dialog.getByRole("alert")).toContainText("CI調査:", {
    timeout: 10000,
  });
  await expect(dialog.getByText("1 / 1")).toBeVisible();
  await dialog.getByRole("button", { name: "閉じる", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const delegated = page.getByRole("region", { name: "開始済みアクション" });
  await delegated.getByRole("button", { name: /^開始済みアクション / }).click();
  await expect(delegated).toContainText("判断を反映しました。", {
    timeout: 12000,
  });
  // 送れた回答だけを記録する（#1278）
  const note = page.getByRole("region", { name: "確認事項への回答" });
  await expect(note.getByRole("listitem")).toHaveCount(1);
  await expect(note).toContainText("段階移行");
  await expect(note).not.toContainText("見送り");
});

for (const place of ["メイン", "サイドチャット"] as const)
  test(`CoSで担当の確認事項に答えると、${place}の会話に1件の記録が残り、次の送信でAIへ渡す（#1278）`, async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const name = `回答の記録${crypto.randomUUID().slice(0, 6)}`;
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
    const main = page.getByRole("region", { name: "メインのチャット" });
    const dialog = page.getByRole("dialog", { name: "AIからの確認事項" });
    const send = async (pane: Locator, text: string) => {
      const add = pane.getByRole("button", { name: "メッセージを追加" });
      const box = pane.getByRole("textbox", { name: /メッセージ$/ });
      // サイドチャットでは、入力欄とボタンが両方出ることがある
      await expect(add.or(box).first()).toBeVisible();
      if (!(await box.isVisible())) await add.click();
      await box.fill(text);
      await pane.getByRole("button", { name: "送信", exact: true }).click();
    };
    const long = `見送ります。\n${"夜間の負荷が下がってから再実行する。".repeat(12)}`;

    let pane = main;
    if (place === "サイドチャット") {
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
      await toolbar
        .getByRole("menuitem", { name: "サイドチャットで質問" })
        .click();
      pane = page.getByRole("complementary", { name: "サイドチャット" });
    }

    await send(pane, "CoSの委任テスト 一括返信");
    await pane
      .getByRole("button", { name: "まとめて開始（2件）" })
      .click({ timeout: 15000 });
    const inbox = pane.getByRole("region", { name: "AIからの確認事項" });
    await expect(inbox).toContainText("AIからの確認事項（2件）", {
      timeout: 20000,
    });
    await inbox.getByRole("button", { name: "確認事項に回答する" }).click();
    // 担当の答え終わる順で、質問の順は変わる
    for (const step of [0, 1]) {
      const radio = dialog.getByRole("radio", { name: "段階移行" });
      await expect(dialog.getByText(`${step + 1} / 2`)).toBeVisible();
      const first = (await radio.count()) > 0;
      if (first) await radio.check();
      else await dialog.getByRole("textbox").fill(long);
      if (step === 0) {
        // 担当が 1 件でも、直接送ることが分かる
        await expect(dialog).toContainText(
          `担当「${first ? "認証調査" : "CI調査"}」の会話へ、回答済みの 1件を直接送信します。未回答の 1件はそのまま残ります。`,
        );
        await dialog.getByRole("button", { name: "次の質問" }).click();
      }
    }
    await dialog.getByRole("button", { name: "回答を送信" }).click();
    await expect(dialog).toHaveCount(0);

    const note = pane.getByRole("region", { name: "確認事項への回答" });
    await expect(note).toHaveCount(1);
    await expect(note.getByRole("listitem")).toHaveCount(2);
    const auth = note.getByRole("listitem").filter({ hasText: "段階移行と" });
    await expect(auth).toHaveText(
      "質問認証は段階移行と一括移行のどちらにしますか？回答段階移行認証調査",
    );
    const ci = note.getByRole("listitem").filter({ hasText: "再実行しますか" });
    const answer = ci.locator("dd").last();
    const clipped = () =>
      answer.evaluate((el) => el.scrollHeight > el.clientHeight);
    expect(await clipped()).toBe(true);
    await ci.getByRole("button", { name: "全文を表示" }).click();
    expect(await clipped()).toBe(false);
    await expect(ci.getByRole("button", { name: "短く表示" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    const link = auth.getByRole("link", { name: "認証調査", exact: true });
    await expect(link).toHaveAttribute("href", /^\/c\/[0-9a-f-]{36}$/);

    await send(pane, "届いた背景記録を教えて");
    await expect(
      pane.getByText(
        /利用者が担当へ直接回答（送信済み） \/ タスク「認証調査」 \/ 質問「認証は.*回答「段階移行」 \(task_id: .+, chat_id: .+\)/s,
      ),
    ).toBeVisible({ timeout: 15000 });
    // 答えた会話にだけ残る
    if (pane !== main)
      await expect(
        main.getByRole("region", { name: "確認事項への回答" }),
      ).toHaveCount(0);

    // 次のやり取りで折りたたまれても、開けば担当へのリンクを使える
    await expect(note).toHaveCount(0);
    await pane
      .getByRole("button", { name: /^自動通知（\d+件）$/ })
      .last()
      .click();
    await expect(note).toHaveCount(1);
    const href = (await link.getAttribute("href")) ?? "";
    await link.click();
    await expect(page).toHaveURL(new RegExp(`${href}$`));
    await expect(main.getByText(/回答：段階移行/)).toBeVisible();
    await expect(main.locator("[data-thread-note]")).toHaveCount(0);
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
  const add = startMenus(panel);
  await expect(add).toHaveCount(2);
  await expect(panel.getByRole("combobox", { name: /同時実行/ })).toHaveCount(
    0,
  );
  await startWhenReady(panel);
  const toggle = page
    .getByRole("region", { name: "開始済みアクション" })
    .getByRole("button", { name: /^開始済みアクション / });
  await expect(toggle).toContainText("回答終了 1件", { timeout: 15000 });
  await page.reload();
  await expect(add).toHaveCount(1);
  await toggle.click();
  await expect(
    page
      .getByRole("region", { name: "開始済みアクション" })
      .getByRole("link", { name: /調査$/ }),
  ).toHaveCount(1);
});

test("全体の同時生成の上限に達している間は、自動委任を失敗にせず待たせ、空いたら始める", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(60000);
  const { tmp, root } = repository();
  const api: RouterClient<Router> = createORPCClient(
    new RPCLink({
      url: `${baseURL}/orpc`,
      headers: { authorization: "Bearer e2e-token" },
    }),
  );
  const running: string[] = [];
  try {
    const name = "全体の上限";
    await api.environments.create({
      name,
      directories: [root],
      cosSettings: { limit: 8, worktree: true, events: false },
    });
    await page.goto("/#token=e2e-token");
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のCoSを開く` })
      .click();
    const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill("CoSの委任テスト");
    await box.press("Enter");
    const { panel, toggle, stop } = cosPane(page);
    const add = startMenus(panel);
    await expect(add).toHaveCount(2);
    await expect(stop).toHaveCount(0);

    // 別の会話で、同時に生成できる 3 件（E2E のサーバの上限）を使い切る
    const task = await api.tasks.create({ name: "上限まで生成" });
    for (let i = 0; i < 3; i++) {
      const { chatId } = await api.chats.start({
        taskId: task.id,
        chatId: crypto.randomUUID(),
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: "じっくり数えて" }],
        },
      });
      running.push(chatId);
    }
    await startWhenReady(panel);
    const reason = panel.getByText("monet 全体の同時生成の上限に達しています");
    await expect(reason).toBeVisible();
    // 1 秒ごとの確認を何度か挟んでも、失敗にも開始にもならない
    await page.waitForTimeout(2500);
    await expect(reason).toBeVisible();
    await expect(panel).not.toContainText("開始失敗");
    await expect(toggle).toHaveCount(0);

    await api.chat.stop({ chatId: running[0] ?? "" });
    await expect(toggle).toContainText("回答終了 1件", { timeout: 15000 });
    await expect(add).toHaveCount(1);
  } finally {
    for (const chatId of running) await api.chat.stop({ chatId });
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("提案に付いた前提タスクを初期値に表示し、未完了ならまとめて開始から除く（#1216）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const name = `前提の確認${crypto.randomUUID().slice(0, 6)}`;
  const call = async (path: string, json: object) => {
    const result = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return ((await result.json()) as { json: { id: string } }).json;
  };
  const env = await call("environments/create", {
    name,
    directories: [process.cwd()],
  });
  const design = await call("tasks/create", {
    name: "設計",
    environmentId: env.id,
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  await box.fill("CoSの委任テスト 前提付き");
  await box.press("Enter");
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  const card = panel
    .locator("[data-cos-action]")
    .filter({ hasText: "認証調査" });
  const select = card.getByRole("combobox", { name: "前提タスク" });
  const reason = card.getByText(/前提の理由.*設計の結論/);
  const bulk = panel.getByRole("button", { name: /まとめて開始/ });
  await expect(select).toHaveValue(design.id, { timeout: 8000 });
  await expect(reason).toBeVisible();
  await expect(card.getByText("前提が未完了 · 設計 の完了待ち")).toBeVisible();
  await expect(
    card.getByRole("button", { name: "完了後に開始" }),
  ).toBeEnabled();
  await expect(bulk).toHaveText("まとめて開始（1件）");
  await expect(panel.getByText("前提が未完了の1件は含みません")).toBeVisible();

  // 選び直した値は、一覧の読み直し（3 秒ごと）でも初期値に戻らない
  await select.selectOption("");
  await expect(bulk).toHaveText("まとめて開始（2件）");
  await expect(reason).toHaveCount(0);
  for (let i = 0; i < 2; i++)
    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
  await expect(select).toHaveValue("");

  // 表示中の前提で自動委任に登録し、解除すると手動に戻る
  await select.selectOption(design.id);
  await card.getByRole("button", { name: "完了後に開始" }).click();
  await expect(card.getByText("自動委任 · 設計 の完了待ち")).toBeVisible();
  await expect(reason).toBeVisible();
  await card.getByRole("button", { name: "自動委任を解除" }).click();
  await expect(select).toHaveValue(design.id);

  await bulk.click();
  // 始めた提案だけが移り、前提が未完了の提案は推奨アクションに残る（#1224）
  await expect(
    page.getByRole("button", { name: /^開始済みアクション / }),
  ).toHaveText(/(進行中|回答終了) 1件/);
  await expect(panel.locator("[data-cos-action]")).toHaveCount(1);
  await expect(
    card.getByRole("button", { name: "完了後に開始" }),
  ).toBeVisible();

  // 提案のあとで前提タスクがアーカイブされても、選び直せる
  await call("tasks/setArchived", { id: design.id, archived: true });
  await expect(
    card.getByText("前提タスクが見つかりません。選び直してください"),
  ).toBeVisible({ timeout: 8000 });
  const auto = startMenus(card);
  // 見つからない前提では登録できず、理由を読める
  await auto.click();
  const whenReady = card.getByRole("menuitem", {
    name: "条件がそろったら開始",
  });
  await expect(whenReady).toHaveAttribute("aria-disabled", "true");
  await expect(whenReady).toHaveAttribute(
    "title",
    "前提タスクが見つかりません。選び直してください",
  );
  await page.keyboard.press("Escape");
  await select.selectOption("");
  await auto.click();
  await expect(whenReady).not.toHaveAttribute("aria-disabled", "true");
});

/** 新しい環境の CoS で 2 件の提案を登録し、変更を頼めるようにする（#1230）。 */
const openProposals = async (
  page: Page,
  message: string,
  directory = process.cwd(),
) => {
  const name = `提案の変更${crypto.randomUUID().slice(0, 6)}`;
  const call = async (path: string, json: object) => {
    const result = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return ((await result.json()) as { json: { id: string } }).json;
  };
  const env = await call("environments/create", {
    name,
    directories: [directory],
  });
  const design = await call("tasks/create", {
    name: "設計",
    environmentId: env.id,
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const { panel, main, stop } = cosPane(page);
  const send = async (text: string) => {
    await expect(stop).toBeHidden({ timeout: 20000 });
    const add = main.getByRole("button", { name: "メッセージを追加" });
    if (await add.isVisible().catch(() => false)) await add.click();
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill(text);
    await box.press("Enter");
  };
  const card = (title: string) =>
    panel.locator("[data-cos-action]").filter({ hasText: title }).first();
  await send(message);
  await expect(card("認証調査")).toBeVisible({ timeout: 8000 });
  await expect(card("CI調査")).toBeVisible();
  // 画面の一覧を止めていても、サーバで送信済みになった件数を確かめる
  const cosId = decodeURIComponent(
    page.url().split("/c/")[1]?.split("?")[0] ?? "",
  );
  const sentCount = async () => {
    const rows = (await call("cos/list", { id: cosId })) as unknown as {
      chatId: string | null;
    }[];
    return rows.filter((row) => row.chatId).length;
  };
  return { call, design, panel, main, stop, send, card, sentCount };
};

test("CoSが書き換えた提案は、古い画面からの開始・まとめて開始・自動委任で送らず、変更前後を表示する（#1230）", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { panel, main, stop, send, card, sentCount } = await openProposals(
    page,
    "CoSの委任テスト",
  );
  // 一覧の読み直しを止めて、書き換え前の内容を見ている画面を再現する
  let stale: string | undefined;
  let frozen = false;
  await page.route("**/orpc/cos/list", async (route) => {
    if (frozen && stale !== undefined)
      return route.fulfill({ contentType: "application/json", body: stale });
    const response = await route.fetch();
    if (!frozen) stale = await response.text();
    return route.fulfill({ response });
  });
  // 操作の結果を受け取ったら、最新の一覧を読めるようにする
  page.on("request", (request) => {
    if (/\/orpc\/cos\/(act|configure)$/.test(request.url())) frozen = false;
  });
  const rewrite = async (prompt: string, extra = "") => {
    await expect(stop).toBeHidden({ timeout: 20000 });
    await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
    frozen = true;
    await send(`CoSの提案の変更テスト「${prompt}」${extra}`);
    await expect(main.getByText(/提案を変更しました。/).last()).toBeVisible();
    await expect(panel.getByText(prompt)).toHaveCount(0);
  };
  const auth = card("認証調査");
  const alert = page.getByRole("alert").filter({ hasText: "CoS が内容を" });

  // 生成中に開始を押す
  await rewrite("条件A", "生成を続ける");
  await expect(stop).toBeVisible();
  await auth.getByRole("button", { name: "開始", exact: true }).click();
  await expect(alert).toContainText("CoS が内容を書き換えたため、開始しません");
  await expect(stop).toBeVisible();
  expect(await sentCount()).toBe(0);
  const changes = auth.getByText("CoS が書き換えました（依頼内容）");
  await changes.click();
  await expect(
    auth.getByText("原因を調査する", { exact: false }),
  ).toBeVisible();
  await expect(auth.locator("dd")).toContainText("変更後条件A");
  await expect(
    panel.locator("[data-cos-action]").filter({ hasText: "認証調査" }),
  ).toHaveCount(1);

  // 自動委任への登録
  await rewrite("条件B");
  await startWhenReady(auth);
  await expect(alert).toContainText("自動委任に登録しませんでした");
  await expect(panel.getByText(/自動委任 ·/)).toHaveCount(0);

  // まとめて開始は、見ていたとおりの提案だけを始める
  await rewrite("条件C");
  await panel.getByRole("button", { name: "まとめて開始（2件）" }).click();
  await expect(alert).toContainText("認証調査を開始できませんでした");
  await expect.poll(sentCount).toBe(1);
  await expect(auth.locator("dd")).toContainText("変更後条件C");

  // 最新の内容を見てからなら始められる
  await auth.getByRole("button", { name: "開始", exact: true }).click();
  await expect.poll(sentCount).toBe(2);
  await expect(alert).toHaveCount(0);
  // 一覧のポーリングが受け取った応答を読み終えてからページを閉じる。
  await page.unrouteAll({ behavior: "wait" });
});

test("自動委任で待機中の提案を書き換え・取り下げると解除し、元に戻しても自動では始めない（#1230）", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { tmp, root } = repository();
  try {
    const { call, design, panel, main, send, card, sentCount } =
      await openProposals(page, "CoSの委任テスト 前提付き", root);
    const auth = card("認証調査");
    const register = auth.getByRole("button", { name: "完了後に開始" });
    const waiting = auth.getByText("自動委任 · 設計 の完了待ち");
    const worktree = auth.getByRole("checkbox", {
      name: "別の Git worktree で実装",
    });
    await worktree.check();
    await register.click();
    await expect(waiting).toBeVisible();
    await send("CoSの提案の変更テスト「条件を追加」");
    const released = auth.getByText(/書き換えにより自動委任を解除しました/);
    await expect(released).toBeVisible({ timeout: 8000 });
    await expect(waiting).toHaveCount(0);
    await expect(
      auth.getByRole("combobox", { name: "前提タスク" }),
    ).toHaveValue(design.id);
    // worktree の選択も残り、再読み込みしても確認してから登録し直せる
    await expect(released).toContainText(
      "worktree は、登録時の選択（使う）を初期値にしています",
    );
    await page.reload();
    await expect(worktree).toBeChecked();
    await register.click();
    await expect(waiting).toBeVisible();
    await expect(released).toHaveCount(0);

    // CoS が前提を付けていない提案に、利用者が前提を選んで登録する
    const ci = card("CI調査");
    const ciAfter = ci.getByRole("combobox", { name: "前提タスク" });
    await ciAfter.selectOption(design.id);
    await ci.getByRole("button", { name: "完了後に開始" }).click();
    await expect(ci.getByText("自動委任 · 設計 の完了待ち")).toBeVisible();

    await send("CoSの提案の変更テスト「認証も調べる」まとめる");
    const withdrawn = panel.getByText("CoS が取り下げた提案（1件）");
    await expect(withdrawn).toBeVisible({ timeout: 8000 });
    await expect(
      panel.getByRole("button", { name: "認証調査を非表示" }),
    ).toHaveCount(0);
    await expect(card("CI調査")).toContainText("CoS が書き換えました");
    await withdrawn.click();
    await expect(panel.getByText(/理由.*CI調査に統合したため/)).toBeVisible();

    // 前提が完了しても、取り下げた提案も元に戻した提案も始まらない
    await call("tasks/updateProgress", { id: design.id, status: "done" });
    const polls = async () => {
      for (let i = 0; i < 2; i++)
        await page.waitForResponse((r) => r.url().includes("/orpc/cos/list"));
    };
    await polls();
    await page.reload();
    // 自動委任は解除されても、利用者が選んだ前提は別の画面でも残る
    await expect(ciAfter).toHaveValue(design.id);
    await withdrawn.click();
    await panel.getByRole("button", { name: "認証調査を元に戻す" }).click();
    await expect(
      auth.getByRole("button", { name: "開始", exact: true }),
    ).toBeEnabled();
    await expect(withdrawn).toHaveCount(0);
    await expect(main.locator("[data-thread-note]").last()).toContainText(
      "「認証調査」の取り下げを元に戻した",
    );
    await polls();
    expect(await sentCount()).toBe(0);
    await expect(auth.getByText(/自動委任 ·/)).toHaveCount(0);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("CoSに頼むと、承認してから同じ環境のタスクを変え、担当へ直接返答を送る（#1237）", async ({
  page,
}) => {
  test.setTimeout(60_000);
  const call = async <T>(path: string, json: object) => {
    const result = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return ((await result.json()) as { json: T }).json;
  };
  const suffix = crypto.randomUUID().slice(0, 6);
  const [own, other] = await Promise.all(
    [`操作${suffix}`, `別の環境${suffix}`].map(async (name) => {
      const env = await call<{ id: string }>("environments/create", {
        name,
        directories: [process.cwd()],
      });
      const task = await call<{ id: string }>("tasks/create", {
        name: `認証を直す（${name}）`,
        environmentId: env.id,
      });
      const chat = await call<{ id: string }>("chats/create", {
        taskId: task.id,
      });
      return { name, task, chat };
    }),
  );
  if (!own || !other) throw Error("setup");
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name: own.name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${own.name}」のCoSを開く` })
    .click();
  await expect(page).toHaveURL(/\/c\/cos-/);
  const cosUrl = page.url();
  const main = page.getByRole("region", { name: "メインのチャット" });
  const send = async (...calls: [string, object][]) => {
    const add = main.getByRole("button", { name: "メッセージを追加" });
    if (await add.isVisible().catch(() => false)) await add.click();
    const box = main.getByRole("textbox", { name: "メッセージ", exact: true });
    await box.fill(`CoSの操作テスト ${JSON.stringify(calls)}`);
    await box.press("Enter");
  };
  const card = main.getByRole("region", { name: "ツール実行の承認" });
  const answers = main.getByText(/^操作しました。/);
  const statusOf = async (id: string) =>
    (await call<{ id: string; status: string }[]>("tasks/list", {})).find(
      (task) => task.id === id,
    )?.status;

  // 普通のスレッドと同じように、承認するまで変えない
  await send(["update_task", { task_id: own.task.id, status: "done" }]);
  await expect(card).toBeVisible();
  expect(await statusOf(own.task.id)).toBe("not_started");
  await card.getByRole("button", { name: "許可", exact: true }).click();
  await expect(answers).toHaveCount(1);
  expect(await statusOf(own.task.id)).toBe("done");

  // 別の環境のものは、承認も求めずに断る
  await send(
    ["update_task", { task_id: other.task.id, status: "done" }],
    ["send_to_thread", { chat_id: other.chat.id, prompt: "漏れる" }],
  );
  await expect(answers).toHaveCount(2);
  await expect(answers.last()).toContainText("この環境に見つかりません");
  await expect(answers.last()).not.toContainText(other.name);
  expect(await statusOf(other.task.id)).toBe("not_started");

  await send([
    "send_to_thread",
    { chat_id: own.chat.id, prompt: "マージしてください" },
  ]);
  await expect(card).toContainText("マージしてください");
  await expect(card).toContainText(`認証を直す（${own.name}）`);
  await card.getByRole("button", { name: "許可", exact: true }).click();
  await expect(answers).toHaveCount(3);

  // 担当の側では CoS から届いたと分かり、CoS の会話には送った内容が残る
  await page.goto(`/c/${own.chat.id}`);
  await expect(main.getByText("CoS から届いたメッセージ")).toBeVisible();
  await expect(main.getByText("マージしてください").first()).toBeVisible();
  await page.goto(`/c/${other.chat.id}`);
  await expect(page.getByText("漏れる")).toHaveCount(0);
  await page.goto(cosUrl);
  await expect(main.getByText(/マージしてください/).first()).toBeVisible();
});

test("タスクの状態の変更をCoSの会話に1件にまとめて記録し、画面で変えたものは未読にしない（#1243）", async ({
  page,
}) => {
  const call = async <T>(path: string, json: object) => {
    const result = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(result.ok(), await result.text()).toBe(true);
    return (await result.json()).json as T;
  };
  const name = `状態の記録${crypto.randomUUID().slice(0, 6)}`;
  const env = await call<{ id: string }>("environments/create", {
    name,
    directories: [process.cwd()],
  });
  const task = await call<{ id: string }>("tasks/create", {
    name: "記録されるタスク",
    environmentId: env.id,
  });
  await page.goto(`/#token=e2e-token`);
  const button = page.getByRole("button", { name, exact: true });
  await button.hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  await expect(page).toHaveURL(/\/c\/cos-/);

  await call("tasks/updateProgress", {
    id: task.id,
    status: "in_progress",
    source: "kanban",
  });
  await call("tasks/updateProgress", {
    id: task.id,
    status: "done",
    source: "command_palette",
    reason: "確認した",
  });
  await call("tasks/updateProgress", { id: task.id, progressNote: "メモだけ" });
  const chats = await call<{ id: string; unreadToken?: string }[]>(
    "chats/list",
    {},
  );
  expect(
    chats.find((chat) => chat.id === `cos-${env.id}`)?.unreadToken,
  ).toBeUndefined();
  await page.reload();
  const note = page.getByRole("region", { name: "タスクと担当の記録" });
  await expect(note).toHaveCount(1);
  await expect(note.getByRole("listitem")).toHaveText([
    "「記録されるタスク」 未着手 → 進行中（カンバン）",
    "「記録されるタスク」 進行中 → 完了（コマンドパレット） / 理由: 確認した",
  ]);
  await expect(page.locator("[data-assistant-message]")).toHaveCount(0);
});

/** CoS が開始を登録した「開始」は押せず、ホバーとフォーカスのときだけ根拠を読める（#1270）。 */
const expectStartReason = async (page: Page, panel: Locator) => {
  const start = panel.locator('button[aria-disabled="true"]');
  const tooltip = page.getByRole("tooltip");
  const reason = /CoS が開始を登録.*根拠にしたあなたの発言「確認なしで始めて」/;
  await expect(start).toHaveText("開始");
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription(reason);
  await expect(panel.getByText(/根拠にした/)).toBeHidden();
  await expect(tooltip).toHaveCount(0);
  await start.hover();
  await expect(tooltip).toHaveText(reason);
  await expect(tooltip).toBeInViewport({ ratio: 1 });
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
  // 直前のボタンから Tab で移る
  await start.focus();
  await page.keyboard.press("Shift+Tab");
  await expect(start).not.toBeFocused();
  await page.keyboard.press("Tab");
  await expect(start).toBeFocused();
  await expect(tooltip).toHaveText(reason);
  const acts: string[] = [];
  const watch = (request: { url: () => string }) => {
    if (request.url().includes("/orpc/cos/act")) acts.push(request.url());
  };
  page.on("request", watch);
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await start.click({ force: true });
  // 押したあとに始まった読み直しでも、送信済みへ移っていない
  const reload = await page.waitForRequest(/\/orpc\/cos\/list$/);
  await reload.response();
  page.off("request", watch);
  expect(acts).toEqual([]);
  await expect(start).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(tooltip).toHaveCount(0);
  await page.mouse.move(0, 0);
  // ツールチップが重なっていても、すぐ下の「開始を取り消す」を押せる
  await start.hover();
  await expect(tooltip).toBeVisible();
  await expect(tooltip).toHaveCSS("pointer-events", "none");
  await page.mouse.move(0, 0);
};

test("はっきり依頼した作業は確認なしで始まり、根拠を必要なときに読め、待機中なら取り消せる（#1254・#1270）", async ({
  page,
}) => {
  test.setTimeout(60000);
  const name = `確認なし${crypto.randomUUID().slice(0, 6)}`;
  const post = async (path: string, json: object) => {
    const response = await page.request.post(`/orpc/${path}`, {
      headers: { Authorization: "Bearer e2e-token" },
      data: { json },
    });
    expect(response.ok(), await response.text()).toBe(true);
    return (await response.json()).json;
  };
  const env = await post("environments/create", {
    name,
    directories: [process.cwd()],
  });
  await page.goto("/#token=e2e-token");
  await page.getByRole("button", { name, exact: true }).hover();
  await page
    .getByRole("button", { name: `環境「${name}」のCoSを開く` })
    .click();
  const box = page.getByRole("textbox", { name: "メッセージ", exact: true });
  const ask = async (text: string) => {
    await box.fill(text);
    await box.press("Enter");
  };
  const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
  const start = panel.getByRole("button", { name: "開始", exact: true });
  const delegated = page.getByRole("region", { name: "開始済みアクション" });
  const toggle = delegated.getByRole("button", {
    name: /^開始済みアクション /,
  });

  // 初期値は毎回確認する。はっきり頼んでも、押すまで始まらない
  await ask("CoSの委任テスト。確認なしで始めてください");
  await expect(start).toHaveCount(2);
  await expect(panel).not.toContainText("CoS が開始");
  await expect(delegated).toHaveCount(0);

  const openSettings = async () => {
    await page.getByRole("button", { name, exact: true }).hover();
    await page
      .getByRole("button", { name: `環境「${name}」のメニュー` })
      .click();
    await page.getByRole("menuitem", { name: "環境の設定" }).click();
  };
  await openSettings();
  const dialog = page.getByRole("dialog", { name: "環境の設定" });
  const mode = dialog.getByRole("combobox", { name: "作業の開始" });
  await expect(mode).toHaveValue("confirm");
  await mode.selectOption("自動");
  await dialog.getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await openSettings();
  await expect(mode).toHaveValue("requested");
  await expect(mode.locator("option:checked")).toHaveText("自動");
  await dialog.getByRole("button", { name: "キャンセル" }).click();
  await page.getByRole("button", { name: "メッセージを追加" }).click();

  // 頼んだ作業だけが、押さなくても始まる
  await ask("CoSの委任テスト。確認なしで始めてください");
  await expect(toggle).toContainText(/1件/, { timeout: 15000 });
  await toggle.click();
  // 根拠は、開始したカードにも記録にも出さない（#1274）
  await expect(delegated).not.toContainText("根拠");
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(1);
  // 前に確認待ちだった同じ提案を始め、二重には登録しない
  await expect(start).toHaveCount(2);
  const note = page.locator("[data-thread-note]");
  await expect(note).toContainText("「認証調査」を開始", { timeout: 10000 });
  await expect(note).not.toContainText(/根拠|確認なし/);
  await expect(toggle).toContainText("回答終了 1件", { timeout: 15000 });

  // 前提タスクを待つ間は理由を示し、始まる前に取り消せる
  const design = await post("tasks/create", {
    name: "設計",
    environmentId: env.id,
  });
  const worker = await post("chats/create", { taskId: design.id });
  await ask("CoSの委任テスト。前提付き。確認なしで始めてください");
  await expect(panel).toContainText("開始待ち · 設計 の完了待ち", {
    timeout: 10000,
  });
  await expect(
    panel.getByRole("link", { name: "設計", exact: true }),
  ).toHaveAttribute("href", `/c/${worker.id}`);
  await expectStartReason(page, panel);
  await panel.getByRole("button", { name: "開始を取り消す" }).click();
  await expect(start).toHaveCount(3);
  await expect(
    panel.getByRole("button", { name: "完了後に開始" }),
  ).toBeEnabled();
  // 取り消したら、根拠を出さない普通の「開始」に戻る
  await expect(panel.locator('button[aria-disabled="true"]')).toHaveCount(0);
  await expect(panel.getByText(/根拠にした/)).toHaveCount(0);
  await expect(start.first()).toBeEnabled();

  // 回答を止めると、始まる前の開始を確認待ちに戻す
  await ask(
    "CoSの委任テスト。一括返信。生成を続ける。確認なしで始めてください",
  );
  await expect(panel).toContainText(
    "開始待ち · CoS の回答が終わるのを待っています",
    { timeout: 10000 },
  );
  await page.getByRole("button", { name: "停止", exact: true }).click();
  await expect(panel).toContainText(
    "登録した回答が最後まで終わらなかったため、CoS が登録した開始を確認待ちに戻しました。",
    { timeout: 10000 },
  );
  await expect(delegated.getByRole("link", { name: /調査$/ })).toHaveCount(1);
});

test("開始待ちの理由の前提タスク名から、担当の会話をサイドチャットで開く", async ({
  page,
}) => {
  test.setTimeout(90000);
  const { call, design, main, card } = await openProposals(
    page,
    "CoSの委任テスト 前提付き",
  );
  const auth = card("認証調査");
  const reason = auth.getByText("自動委任 · 設計 の完了待ち");
  await auth.getByRole("button", { name: "完了後に開始" }).click();
  // 担当の会話が無ければ、文字のまま
  await expect(reason).toBeVisible();
  await expect(reason.locator("a, button")).toHaveCount(0);

  const chat = async (title: string) => {
    const { id } = await call("chats/create", { taskId: design.id });
    await call("chats/rename", { id, title });
    return id;
  };
  const first = await chat("設計の担当A");
  const link = reason.getByRole("link", { name: "設計", exact: true });
  await expect(link).toHaveAttribute("href", `/c/${first}`, { timeout: 8000 });
  const path = new URL(page.url()).pathname;
  const expectSide = async (id: string) => {
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    // 送った内容が届くことで、開いた会話を確かめる
    const text = `確認${crypto.randomUUID().slice(0, 6)}`;
    await side
      .getByRole("textbox", { name: "サイドチャットのメッセージ" })
      .fill(text);
    await side.getByRole("button", { name: "送信", exact: true }).click();
    await expect
      .poll(async () => JSON.stringify(await call("chats/get", { id })))
      .toContain(text);
    // メインの会話も、待っている状態も変わらない
    expect(new URL(page.url()).pathname).toBe(path);
    await expect(main.getByText("自動委任 · 設計 の完了待ち")).toBeVisible();
  };
  await link.click();
  await expectSide(first);

  // 担当が複数なら、選んだ会話を開く。キーボードだけで操作できる
  const second = await chat("設計の担当B");
  const choose = reason.getByRole("button", { name: "設計", exact: true });
  await expect(choose).toHaveAttribute("aria-expanded", "false", {
    timeout: 8000,
  });
  await choose.focus();
  await page.keyboard.press("Enter");
  const options = auth.getByRole("list", { name: "「設計」の担当の会話" });
  await expect(options.getByRole("listitem")).toHaveCount(2);
  await options.getByRole("link", { name: "設計の担当B" }).focus();
  await page.keyboard.press("Enter");
  await expectSide(second);

  // ほかの理由は文字のまま
  await call("tasks/updateProgress", { id: design.id, status: "on_hold" });
  const held = auth.getByText("自動委任 · 設計 は保留中");
  await expect(held).toBeVisible({ timeout: 8000 });
  await expect(held.locator("a, button")).toHaveCount(0);
  await expect(options).toHaveCount(0);
});

for (const detached of [false, true])
  test(`${detached ? "別ウィンドウ" : "サイドチャット"}のCoSでも、前提タスク名から担当の会話を開く`, async ({
    page,
  }) => {
    test.setTimeout(90000);
    const { call, design, main } = await openProposals(
      page,
      "CoSの委任テスト 前提付き",
    );
    const { id } = await call("chats/create", { taskId: design.id });
    await expect(
      main.getByRole("button", { name: "回答をコピー" }),
    ).toBeVisible({
      timeout: 20000,
    });
    const answer = main.locator("[data-assistant-message]").last().locator("p");
    await answer.first().evaluate((paragraph) => {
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
    const box = { name: "サイドチャットのメッセージ" };
    const side = page.getByRole("complementary", { name: "サイドチャット" });
    await side.getByRole("textbox", box).fill("CoSの委任テスト 前提付き");
    await side.getByRole("button", { name: "送信", exact: true }).click();
    await side
      .locator("[data-cos-action]")
      .filter({ hasText: "認証調査" })
      .getByRole("button", { name: "完了後に開始" })
      .click({ timeout: 15000 });
    const link = (scope: Page) =>
      scope
        .getByRole("complementary", { name: "サイドチャット" })
        .getByText("自動委任 · 設計 の完了待ち")
        .getByRole("link", { name: "設計", exact: true });
    await expect(link(page)).toHaveAttribute("href", `/c/${id}`, {
      timeout: 8000,
    });
    const path = new URL(page.url()).pathname;
    const expectOpened = async (scope: Page) => {
      const text = `確認${crypto.randomUUID().slice(0, 6)}`;
      const pane = scope
        .getByRole("complementary", { name: "サイドチャット" })
        .last();
      await expect(pane.getByText("自動委任 · 設計 の完了待ち")).toHaveCount(0);
      await pane.getByRole("textbox", box).fill(text);
      await pane.getByRole("button", { name: "送信", exact: true }).click();
      await expect
        .poll(async () => JSON.stringify(await call("chats/get", { id })))
        .toContain(text);
      expect(new URL(page.url()).pathname).toBe(path);
    };
    if (!detached) {
      await link(page).click();
      await expectOpened(page);
      return;
    }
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
    const popupUrl = popup.url();
    await link(popup).focus();
    await popup.keyboard.press("Enter");
    // 別ウィンドウは CoS の会話を残し、担当は元の画面の右側に開く
    await expectOpened(page);
    expect(popup.url()).toBe(popupUrl);
    await expect(link(popup)).toBeVisible();
  });
