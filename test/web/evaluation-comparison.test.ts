import { expect, test } from "bun:test";
import type { Batch } from "../../src/web/components/evaluation-history.tsx";
import {
  compareResults,
  comparisonWarnings,
} from "../../src/web/lib/evaluation-comparison.ts";

const row = (caseId: string, passed: number, requested = 3, errors = 0) => ({
  caseId,
  passed,
  requested,
  errors,
  status: "done" as const,
});
test("試行の割合を比較して悪化・エラー・新規・改善・変化なしの順で返す", () => {
  const a = [row("A", 3), row("B", 1), row("C", 2), row("D", 0, 3, 1)];
  const b = [
    row("C", 4, 6),
    row("B", 2),
    row("E", 3),
    row("D", 3),
    row("A", 2),
  ];
  const result = compareResults(a, b);
  expect(result.rows.map((r) => [r.current.caseId, r.label])).toEqual([
    ["A", "悪化"],
    ["D", "エラー"],
    ["E", "新規"],
    ["B", "改善"],
    ["C", "変化なし"],
  ]);
  expect(result.verdict).toBe("トレードオフ");
  expect(compareResults(a, [row("A", 2)]).verdict).toBe("悪化");
  expect(compareResults(a, [row("B", 1, 2)]).verdict).toBe("改善");
  expect(compareResults(a, [row("A", 1, 1)]).verdict).toBe("変化なし");
  expect(compareResults(a, [row("A", 0, 1, 1)]).rows[0]?.label).toBe("エラー");
});
test("期待・モデル・対象ケースが変わったときは警告する", () => {
  const batch = (model: string): Batch => ({
    id: model,
    version: {},
    setId: "set",
    environmentId: null,
    status: "done",
    finishedAt: new Date(),
    createdAt: new Date(),
    settings: { judgeAgent: "claude-code", judgeModel: model, requested: 1 },
    caseRevisions: ["same", model].map((id) => ({
      id,
      expectedHash: model,
      agent: "claude-code",
      model,
    })),
    results: [],
  });
  expect(comparisonWarnings(batch("a"), batch("a"))).toEqual([]);
  expect(comparisonWarnings(batch("a"), batch("b"))).toHaveLength(5);
});
