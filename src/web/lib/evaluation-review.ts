import type { Batch } from "../components/evaluation-history.tsx";
import { compareResults } from "./evaluation-comparison.ts";
import type { ApiClient } from "./orpc.ts";

export type Trial = Awaited<
  ReturnType<ApiClient["evaluationCases"]["reviews"]>
>[number];

export function reviewRows(batches: Batch[], trials: Trial[]) {
  const prior = new Map<string, Batch>();
  const indexed = new Map<
    string,
    { batch: Batch; regressions: Set<string>; mixed: Set<string> }
  >();
  // 一覧は新しい順。比較画面と同じく、同じセットの直前の完了済み実行を基準にする。
  for (const batch of [...batches].reverse()) {
    const base = batch.setId ? prior.get(batch.setId) : undefined;
    const regressions = new Set<string>();
    if (base)
      for (const row of compareResults(base.results, batch.results).rows) {
        if (row.label === "悪化") regressions.add(row.current.caseId);
      }
    const mixed = new Set(
      batch.results
        .filter((r) => r.passed > 0 && r.passed < r.total - r.errors)
        .map((r) => r.caseId),
    );
    indexed.set(batch.id, { batch, regressions, mixed });
    if (batch.setId && batch.status === "done") prior.set(batch.setId, batch);
  }
  return trials.flatMap((t) => {
    const group = indexed.get(t.batchId);
    if (!group) return [];
    const reasons: string[] = [];
    if (t.error) reasons.push("エラー");
    if (t.passed === false) reasons.push("不合格");
    if (group.regressions.has(t.caseId)) reasons.push("悪化");
    if (group.mixed.has(t.caseId)) reasons.push("試行間の不一致");
    if (t.review?.flagged) reasons.push("手動登録");
    if (
      t.review?.passed != null &&
      t.passed != null &&
      t.review.passed !== t.passed
    )
      reasons.push("採点の不一致");
    if (!reasons.length && !t.review) return [];
    return [{ ...t, batch: group.batch, reasons }];
  });
}
export function agreement(trials: Pick<Trial, "passed" | "review">[]) {
  let count = 0,
    different = 0;
  for (const t of trials) {
    if (t.passed == null || t.review?.passed == null) continue;
    count++;
    if (t.passed !== t.review.passed) different++;
  }
  return {
    count,
    different,
    rate: count ? Math.round((100 * (count - different)) / count) : null,
  };
}
