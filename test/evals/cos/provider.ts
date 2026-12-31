/**
 * promptfoo の custom provider。製品のコードは Bun でしか動かないので、ケースごとに bun を起動する。
 * https://www.promptfoo.dev/docs/providers/custom-api/
 */
import { execFile } from "node:child_process";
import path from "node:path";
import type { CosRun } from "./harness.ts";

const TIMEOUT = 240_000;

export default class CosProvider {
  /** 結果に出る名前。options には label が渡らないので、config で受け取る。 */
  readonly label: string;
  private readonly config: CosRun;
  constructor({ config }: { config: CosRun & { label: string } }) {
    const { label, ...run } = config;
    this.label = label;
    this.config = run;
  }

  id() {
    return this.label;
  }

  callApi(_prompt: string, context: { vars: Record<string, unknown> }) {
    const {
      // 起動側（scripts/eval-cos.ts）が promptfoo の通信を塞ぐために付けた設定を、claude には渡さない
      HTTP_PROXY: _http,
      HTTPS_PROXY: _https,
      ALL_PROXY: _all,
      NO_PROXY: _no,
      MONET_EVAL_PROXY_ENV,
      ...env
    } = process.env;
    return new Promise<{ output?: unknown; error?: string; metadata?: object }>(
      (resolve) => {
        execFile(
          process.env.MONET_EVAL_BUN ?? "bun",
          [
            path.join(import.meta.dirname, "run-case.ts"),
            JSON.stringify({ testCase: context.vars.case, run: this.config }),
          ],
          {
            env: { ...env, ...JSON.parse(MONET_EVAL_PROXY_ENV ?? "{}") },
            timeout: TIMEOUT,
            maxBuffer: 16 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error)
              return resolve({
                error: error.killed
                  ? `${TIMEOUT / 1000} 秒で終わらなかったため中断しました`
                  : stderr.trim() || error.message,
              });
            const output = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
            resolve({ output, metadata: { promptHash: output.promptHash } });
          },
        );
      },
    );
  }
}
