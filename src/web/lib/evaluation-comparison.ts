import type { Batch } from "../components/evaluation-history.tsx";

export const outcomes = ["悪化", "エラー", "新規", "改善", "変化なし"] as const;
export type Outcome = (typeof outcomes)[number];
type Result = Pick<
  Batch["results"][number],
  "caseId" | "passed" | "requested" | "errors" | "status"
>;
const invalid = (result: Result) =>
  result.status !== "done" || result.errors > 0;

export function compareResults(before: Result[], after: Result[]) {
  const previous = new Map(before.map((r) => [r.caseId, r]));
  const rows = after
    .map((current) => {
      const base = previous.get(current.caseId);
      const label: Outcome =
        invalid(current) || (base && invalid(base))
          ? "エラー"
          : !base
            ? "新規"
            : current.passed * base.requested < base.passed * current.requested
              ? "悪化"
              : current.passed * base.requested >
                  base.passed * current.requested
                ? "改善"
                : "変化なし";
      return { base, current, label };
    })
    .sort((a, b) => outcomes.indexOf(a.label) - outcomes.indexOf(b.label));
  const has = (value: Outcome) => rows.some((r) => r.label === value);
  const verdict = has("悪化")
    ? has("改善")
      ? "トレードオフ"
      : "悪化"
    : has("改善")
      ? "改善"
      : "変化なし";
  return { rows, verdict };
}

export const batchDirectories = (batch: Batch) =>
  [...new Set(batch.caseRevisions.map((r) => r.cwd).filter(Boolean))].join(
    "、",
  ) || "記録なし";

export function comparisonWarnings(a: Batch, b: Batch) {
  const warnings = new Set<string>();
  if (
    a.settings.judgeAgent !== b.settings.judgeAgent ||
    a.settings.judgeModel !== b.settings.judgeModel
  )
    warnings.add("採点の AI またはモデルが違います。");
  const lhs = a.settings.plan?.candidates ?? [],
    rhs = b.settings.plan?.candidates ?? [];
  if (JSON.stringify(lhs) !== JSON.stringify(rhs))
    warnings.add("回答の AI またはモデルが違います。");
  const previous = new Map(a.caseRevisions.map((r) => [r.id, r]));
  for (const r of b.caseRevisions) {
    const old = previous.get(r.id);
    if (!old) {
      warnings.add("追加されたケースがあります。");
      continue;
    }
    previous.delete(r.id);
    if (old.cwd && r.cwd && old.cwd !== r.cwd)
      warnings.add("評価で使ったディレクトリが違います。");
    if (old.expectedHash !== r.expectedHash)
      warnings.add("期待が変更されています。");
    if (
      !lhs.length &&
      !rhs.length &&
      (old.agent !== r.agent || old.model !== r.model)
    )
      warnings.add("回答の AI またはモデルが違います。");
  }
  if (previous.size) warnings.add("今回含まれないケースがあります。");
  if (a.results.some(invalid) || b.results.some(invalid))
    warnings.add("エラーまたは中断があります。");
  return [...warnings];
}
