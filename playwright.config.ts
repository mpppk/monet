import { defineConfig, devices } from "@playwright/test";

/** トークンを要求しないモード（CC_MANABU_NO_AUTH=1 相当）のサーバ。test/e2e/no-auth.e2e.ts で使う。 */
export const NO_AUTH_PORT = 45201;

/**
 * E2E テスト（test/e2e/*.e2e.ts）。モックの Claude（test/e2e/scripted-query.ts）で本物の UI を動かす。
 *
 *   bun run test:e2e
 *
 * サーバ（インメモリ DB）はワーカーごとに test/e2e/fixtures.ts が起動するので、テストを並列に流せる。
 */
export default defineConfig({
  testDir: "./test/e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: true,
  // GitHub Actions の標準ランナー（4 vCPU）に合わせる。ローカルは Playwright の既定（コア数の半分）
  workers: process.env.CI ? 4 : undefined,
  retries: 0,
  reporter: process.env.CI ? "github" : "list",
  timeout: 30_000,
  use: {
    ...devices["Desktop Chrome"],
    trace: "off",
  },
  webServer: [
    {
      command: "bun test/e2e/server.ts",
      url: `http://127.0.0.1:${NO_AUTH_PORT}/`,
      env: {
        E2E_PORT: String(NO_AUTH_PORT),
        E2E_NO_AUTH: "1",
        NODE_ENV: "production",
      },
      reuseExistingServer: false,
      timeout: 30_000,
    },
  ],
});
