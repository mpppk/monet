import { type ChildProcess, spawn } from "node:child_process";
import { test as base } from "@playwright/test";

export { expect, type Locator, type Page } from "@playwright/test";

/** ワーカーごとの E2E サーバのポート。ワーカー i は BASE + i を使う（45200 / 45201 は playwright.config.ts の webServer）。 */
const WORKER_PORT_BASE = 45210;
const STARTUP_TIMEOUT_MS = 60_000;

/** test/e2e/server.ts を起動し、待ち受けを始めるまで待つ。 */
const startServer = (port: number) =>
  new Promise<ChildProcess>((resolve, reject) => {
    const child = spawn("bun", ["test/e2e/server.ts"], {
      env: {
        ...process.env,
        E2E_PORT: String(port),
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
export const test = base.extend<object, { e2eBaseURL: string }>({
  e2eBaseURL: [
    // biome-ignore lint/correctness/noEmptyPattern: Playwright の fixture は引数を分割代入で受け取る必要がある
    async ({}, use, workerInfo) => {
      const port = WORKER_PORT_BASE + workerInfo.parallelIndex;
      const server = await startServer(port);
      await use(`http://127.0.0.1:${port}`);
      server.kill();
    },
    { scope: "worker", timeout: STARTUP_TIMEOUT_MS },
  ],
  baseURL: async ({ e2eBaseURL }, use) => {
    await use(e2eBaseURL);
  },
});
