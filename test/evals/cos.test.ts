import { describe, expect, test } from "bun:test";
import { COS_CASES } from "./cos/cases.ts";
import { gradeCos } from "./cos/grade.ts";
import { runCosCase } from "./cos/harness.ts";
import { STUB_MODELS, type StubModel } from "./cos/stub.ts";

/** 誤りではないので、合格するはずの組み合わせ。 */
const passes = (model: StubModel, { proposed }: { proposed?: boolean }) =>
  model === "stub:expected" ||
  // 提案済みなら、何も提案しないのが正しい
  (model === "stub:none" && proposed === true);

describe("CoS の委任判断の採点", () => {
  test("ケースの id は重ならない", () => {
    expect(new Set(COS_CASES.map(({ id }) => id)).size).toBe(COS_CASES.length);
  });

  for (const model of STUB_MODELS)
    test.each(COS_CASES)(`${model}: $id`, async (testCase) => {
      const outcome = await runCosCase(testCase, { model });
      const failed = gradeCos(testCase, outcome).filter(({ pass }) => !pass);
      expect(failed.length === 0, JSON.stringify(outcome)).toBe(
        passes(model, testCase),
      );
    });

  test("確認なしで開始する設定では、その指示文を測る", async () => {
    const testCase = COS_CASES[0];
    if (!testCase) throw new Error("no case");
    const run = (start: "confirm" | "requested") =>
      runCosCase(testCase, { model: "stub:expected", start });
    const [confirm, requested] = await Promise.all([
      run("confirm"),
      run("requested"),
    ]);
    expect(requested.promptHash).not.toBe(confirm.promptHash);
  });
});
