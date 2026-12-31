import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { starts } from "./cos-start-menu.ts";
import { expect, test } from "./fixtures.ts";

/** 自動の報告を動かすサーバ。ほかのテストの CoS に割り込まないよう、専用に起動する。 */
const startServer = (dbPath: string) =>
  new Promise<{ child: ChildProcess; url: string }>((resolve, reject) => {
    const child = spawn("bun", ["test/e2e/server.ts"], {
      env: {
        ...process.env,
        E2E_PORT: "0",
        E2E_DB_PATH: dbPath,
        E2E_COS_EVENTS: "1",
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("サーバが起動しませんでした"));
    }, 30_000);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      const url = /e2e server:\s*(\S+)/.exec(output)?.[1];
      if (url === undefined) return;
      clearTimeout(timer);
      child.stdout?.resume();
      resolve({ child, url });
    });
    child.on("exit", () => clearTimeout(timer));
  });
const stop = (child: ChildProcess) =>
  new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once("exit", () => resolve());
    child.kill("SIGKILL");
  });

test("担当が答え終えると CoS が自動で報告し、再起動しても繰り返さない（#1244）", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const dir = mkdtempSync(path.join(tmpdir(), "monet-e2e-cos-events-"));
  const dbPath = path.join(dir, "db.sqlite");
  let server = await startServer(dbPath);
  try {
    const call = async <T>(name: string, json: object) => {
      const result = await page.request.post(
        new URL(`/orpc/${name}`, server.url).href,
        { headers: { Authorization: "Bearer e2e-token" }, data: { json } },
      );
      expect(result.ok(), await result.text()).toBe(true);
      return (await result.json()).json as T;
    };
    const env = await call<{ id: string }>("environments/create", {
      name: "報告",
      directories: [process.cwd()],
    });
    const openCos = async () => {
      await page.goto(new URL("/#token=e2e-token", server.url).href);
      await page.getByRole("button", { name: "報告", exact: true }).hover();
      await page
        .getByRole("button", { name: "環境「報告」のCoSを開く" })
        .click();
      await expect(page).toHaveURL(/\/c\/cos-/);
    };
    const task = await call<{ id: string }>("tasks/create", {
      name: "認証",
      environmentId: env.id,
    });
    const update = (status: string, reason: string) =>
      call("tasks/updateProgress", {
        id: task.id,
        status,
        reason,
        source: "kanban",
      });
    await openCos();
    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("CoSの委任テスト");
    await input.press("Enter");
    const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
    await expect(panel.getByText("認証調査").first()).toBeVisible();
    await update("in_progress", "着手する");
    await starts(panel).first().click();

    const main = page.getByRole("main");
    const events = main.getByRole("region", { name: "タスクイベント" });
    // 担当が答え終えたら、AI の報告を待たずに記録を読める。報告が始まると、知らせの側だけに出る
    await expect(events.getByText(/回答が終わりました/)).toBeVisible({
      timeout: 20_000,
    });
    const report = main.locator("[data-task-event]");
    await expect(report).toHaveCount(1, { timeout: 20_000 });
    await expect(report.getByText(/回答が終わりました/)).toBeVisible();
    await expect(main.getByText(/回答が終わりました/)).toHaveCount(1);
    // 状態の変更は名前と状態だけを出し、理由は名前から確かめる
    const change = events
      .getByRole("listitem")
      .filter({ hasText: "未着手 → 進行中" });
    await expect(change).toHaveText("認証 未着手 → 進行中");
    await change.getByRole("button", { name: "認証", exact: true }).hover();
    await expect(page.getByRole("tooltip")).toContainText("理由: 着手する");
    // 利用者の質問は最初の 1 件だけ。知らせには編集などの操作を付けず、続く回答の操作は残す（#1274）
    await expect(main.locator("[data-user-message]")).toHaveCount(1);
    await expect(report.getByRole("button")).toHaveCount(1);
    await expect(
      report.getByRole("button", { name: /^サイドチャットで開く/ }),
    ).toBeVisible();
    await expect(report.getByRole("link", { name: /の会話「/ })).toBeVisible();
    await expect(
      main.getByRole("button", { name: "回答をコピー" }),
    ).toHaveCount(2);
    // 別ウィンドウでも同じカードで出す
    const [popup] = await Promise.all([
      page.waitForEvent("popup"),
      (async () => {
        await page.keyboard.press("ControlOrMeta+k");
        const palette = page.getByRole("dialog", { name: "コマンドパレット" });
        await palette.getByRole("combobox").fill("ポップアウト");
        await palette
          .getByRole("option", { name: /メイン.*別ウィンドウで開く/ })
          .click();
      })(),
    ]);
    await expect(popup.locator("[data-task-event]")).toHaveCount(1);
    await expect(popup.getByText(/回答が終わりました/)).toHaveCount(1);
    await expect(popup.locator("[data-user-message]")).toHaveCount(1);
    await popup.close();
    // 担当の会話ではなく CoS の会話だけに出る。承認は求めずに答え終える
    await expect(page.getByRole("button", { name: "許可" })).toHaveCount(0);

    // 起動し直しても、答え終えた出来事は繰り返さない
    await stop(server.child);
    server = await startServer(dbPath);
    await openCos();
    await expect(report).toHaveCount(1);
    await page.waitForTimeout(3500);
    await expect(report).toHaveCount(1);
    expect(
      await call<{ items: unknown[] }>("queue/list", {
        chatId: `cos-${env.id}`,
      }),
    ).toMatchObject({ items: [], paused: false });
    // 通常の状態の変更は、AI を起動せずに記録だけが増える
    await update("done", "確認した");
    await page.waitForTimeout(3000);
    await page.reload();
    await expect(events.last().getByRole("listitem").last()).toHaveText(
      /^認証 .+ → .+$/,
    );
    await expect(events.last()).toHaveAttribute("data-thread-note", "true");
    await expect(report).toHaveCount(1);
    await expect(
      main.getByRole("button", { name: "回答をコピー" }),
    ).toHaveCount(2);
    // 知らせに続く回答から分岐でき、引き継いだ知らせはグラフのプレビューでも利用者の吹き出しにしない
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
    await side
      .getByRole("textbox", { name: "サイドチャットのメッセージ" })
      .fill("届いた背景記録を教えて");
    await side.getByRole("button", { name: "送信", exact: true }).click();
    await expect(side.getByText(/^背景記録/)).toBeVisible();
    const branchId = await side
      .locator("[data-message-chat]")
      .last()
      .getAttribute("data-message-chat");
    await page
      .getByRole("button", { name: "分岐・経路グラフに切り替え" })
      .click();
    await page.locator('[data-graph-kind="side-chat"]').hover();
    await expect(
      page
        .locator('[data-graph-preview-kind="side-chat"]')
        .locator("[data-task-event]"),
    ).toHaveCount(1);
    await expect(
      page
        .locator('[data-graph-preview-kind="side-chat"]')
        .getByText(/回答が終わりました/),
    ).toHaveCount(1);
    // 分岐した会話が引き継いだ履歴でも、元の会話をサイドチャットで開いても、出来事は 1 回だけ出す
    await page.goto(new URL(`/c/${branchId}`, server.url).href);
    await expect(main.locator("[data-task-event]")).toHaveCount(1);
    await expect(main.getByText(/回答が終わりました/)).toHaveCount(1);
    await page.getByRole("button", { name: "会話を切り替える" }).click();
    await page.getByRole("button", { name: /をサイドで開く/ }).click();
    await expect(side.locator("[data-task-event]")).toHaveCount(1);
    await expect(side.getByText(/回答が終わりました/)).toHaveCount(1);
    await side
      .getByRole("listitem")
      .filter({ hasText: /→ 完了/ })
      .getByRole("button", { name: "認証", exact: true })
      .hover();
    await expect(page.getByRole("tooltip")).toContainText("理由: 確認した");
  } finally {
    await stop(server.child);
    rmSync(dir, { recursive: true, force: true });
  }
});
