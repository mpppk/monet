import { expect, test } from "bun:test";
import type { Batch } from "../../src/web/components/evaluation-history.tsx";
import {
  agreement,
  reviewRows,
  type Trial,
} from "../../src/web/lib/evaluation-review.ts";

const batch = (id: string, setId: string, passed: number): Batch => ({
  id,
  setId,
  status: "done",
  createdAt: new Date(),
  finishedAt: null,
  environmentId: null,
  version: {},
  caseRevisions: [],
  settings: { judgeAgent: "claude-code", judgeModel: "haiku", requested: 2 },
  results: [
    {
      caseId: "c",
      batchId: id,
      status: "done",
      total: 2,
      passed,
      requested: 2,
      errors: 0,
    },
  ],
});
const trial: Trial = {
  id: "t",
  batchId: "b",
  caseId: "c",
  position: 0,
  model: "haiku",
  review: null,
  passed: false,
  error: false,
};
const review = {
  attemptId: "t",
  passed: true,
  comment: "根拠あり",
  reviewed: true,
  flagged: true,
  updatedAt: new Date(),
};

test("同じセットの直前の実行で悪化を判断し、理由が複数でも試行を重複させない", () => {
  const rows = reviewRows(
    [batch("b", "s", 1), batch("other", "x", 0), batch("a", "s", 2)],
    [{ ...trial, review }],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.reasons).toEqual([
    "不合格",
    "悪化",
    "試行間の不一致",
    "手動登録",
    "採点の不一致",
  ]);
});

test("エラーを試行間の不一致に含めず、両者の採点がある場合だけ比較する", () => {
  const b = batch("b", "s", 1);
  b.results = b.results.map((r) => ({ ...r, errors: 1 }));
  const rows = reviewRows(
    [b],
    [
      { ...trial, error: true, passed: null, review },
      { ...trial, id: "ok", passed: true },
    ],
  );
  expect(rows).toHaveLength(1);
  expect(rows[0]?.reasons).toEqual(["エラー", "手動登録"]);
  expect(agreement(rows)).toEqual({ count: 0, different: 0, rate: null });
  expect(
    agreement([
      { passed: true, review },
      { passed: false, review },
      { passed: true, review: null },
    ]),
  ).toEqual({ count: 2, different: 1, rate: 50 });
});
