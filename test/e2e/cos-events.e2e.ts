import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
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
    await openCos();
    const input = page.getByRole("textbox", {
      name: "メッセージ",
      exact: true,
    });
    await input.fill("CoSの委任テスト");
    await input.press("Enter");
    const panel = page.getByRole("region", { name: "CoSの推奨アクション" });
    await expect(panel.getByText("認証調査").first()).toBeVisible();
    await panel
      .getByRole("button", { name: "開始", exact: true })
      .first()
      .click();

    const main = page.getByRole("main");
    const report = main.getByRole("region", { name: "タスクイベント" });
    await expect(report).toHaveCount(1, { timeout: 20_000 });
    await expect(report.getByText(/回答が終わりました/)).toBeVisible();
    // 利用者の質問は最初の 1 件だけ。知らせには編集などの操作を付けず、続く回答の操作は残す（#1274）
    await expect(main.locator("[data-user-message]")).toHaveCount(1);
    await expect(report.getByRole("button")).toHaveCount(0);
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
    await expect(
      popup.getByRole("region", { name: "タスクイベント" }),
    ).toHaveCount(1);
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
  } finally {
    await stop(server.child);
    rmSync(dir, { recursive: true, force: true });
  }
});
