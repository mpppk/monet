/**
 * 実機の claude で、CoS が依頼の目的に合うタスクと会話を選ぶことを確かめる。CI では実行しない。
 *
 *   bun run test:live
 *   MONET_LIVE_COS_MODEL=opus MONET_LIVE=1 bun test test/live/cos-destination.test.ts
 *
 * ケースと実行の処理は promptfoo（bun run eval:cos）と共用する。繰り返しや変更の前後の比較は promptfoo で行う。
 * 前提: `claude` がインストールされてログイン済みであること。サブスクの利用枠を少し消費する。
 */
import { describe, expect, test } from "bun:test";
import { COS_CASES } from "../evals/cos/cases.ts";
import { gradeCos } from "../evals/cos/grade.ts";
import { runCosCase } from "../evals/cos/harness.ts";

const LIVE = process.env.MONET_LIVE === "1";
const MODEL = process.env.MONET_LIVE_COS_MODEL ?? "sonnet";
const TIMEOUT = 240_000;

describe.skipIf(!LIVE)("live: CoS の委任先", () => {
  test.concurrent.each(COS_CASES)(
    "$name",
    async (testCase) => {
      const outcome = await runCosCase(testCase, { model: MODEL });
      const failed = gradeCos(testCase, outcome).filter(({ pass }) => !pass);
      // 外れたときに、CoS の説明から理由を追えるようにする
      expect(failed, outcome.answer).toEqual([]);
    },
    TIMEOUT,
  );
});
