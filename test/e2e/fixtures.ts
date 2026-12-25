import { type ChildProcess, spawn } from "node:child_process";
import { test as base } from "@playwright/test";

export { expect, type Locator, type Page } from "@playwright/test";

/** ワーカーごとの E2E サーバのポート。ワーカー i は BASE + i を使う（45200 / 45201 は playwright.config.ts の webServer）。 */
const WORKER_PORT_BASE = 45210;
const STARTUP_TIMEOUT_MS = 60_000;

/** test/e2e/server.ts を起動し、待ち受けを始めるまで待つ。 */
const startServer = (port: number, copilotReady: boolean, serverCwd: string) =>
  new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn("bun", ["test/e2e/server.ts"], {
      env: {
        ...process.env,
        E2E_CWD: serverCwd,
        E2E_PORT: String(port),
        E2E_COPILOT_READY: copilotReady ? "1" : "0",
        // 開発モード（HMR・未圧縮のバンドル）で配信しない。ページの読み込みが速くなる
        NODE_ENV: "production",
      },
      stdio: ["ignore", "pipe", "inherit"],
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`E2E サーバ（ポート ${port}）が起動しませんでした`));
    }, STARTUP_TIMEOUT_MS);
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes("e2e server:")) {
        clearTimeout(timer);
        // 以降の出力も読み捨てて、パイプが詰まらないようにする
        child.stdout?.resume();
        resolve(child);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`E2E サーバ（ポート ${port}）が終了しました（code ${code}）`),
      );
    });
  });

/**
 * E2E のテスト。ワーカーごとに E2E サーバ（インメモリ DB）を 1 つ起動し、`baseURL` をそこへ向ける。
 * DB はワーカーの中のテストで共有する（テストをまたいで状態が残る）が、ほかのワーカーとは共有しない。
 */
export const test = base.extend<
  {
    /**
     * ノートの本文の編集の方式（note-editor.tsx）。既存のテストは「本文（Markdown）」の欄に
     * Markdown を入れるので、既定では Markdown にしておく。null なら設定しない（見たまま）。
     */
    noteEditorMode: "visual" | "markdown" | null;
  },
  { e2eBaseURL: string; copilotReady: boolean; serverCwd: string }
>({
  serverCwd: ["/e2e", { option: true, scope: "worker" }],
  copilotReady: [false, { option: true, scope: "worker" }],
  noteEditorMode: ["markdown", { option: true }],
  page: async ({ page, noteEditorMode }, use) => {
    if (noteEditorMode !== null) {
      // テストの途中で切り替えたら、その選択を残す
      await page.addInitScript((mode) => {
        if (localStorage.getItem("monet.noteEditorMode") === null) {
          localStorage.setItem("monet.noteEditorMode", mode);
        }
      }, noteEditorMode);
    }
    await use(page);
  },
  e2eBaseURL: [
    async ({ copilotReady, serverCwd }, use, workerInfo) => {
      const port = WORKER_PORT_BASE + workerInfo.parallelIndex;
      const server = await startServer(port, copilotReady, serverCwd);
      await use(`http://127.0.0.1:${port}`);
      server.kill();
    },
    { scope: "worker", timeout: STARTUP_TIMEOUT_MS },
  ],
  baseURL: async ({ e2eBaseURL }, use) => {
    await use(e2eBaseURL);
  },
});
