import { useState } from "react";
import { candidateLabel } from "../lib/evaluation-candidates.ts";
import { batchDirectories } from "../lib/evaluation-comparison.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { CandidateTable } from "./evaluation-candidates.tsx";
import { EvaluationComparison } from "./evaluation-comparison.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export type Batch = Awaited<
  ReturnType<ApiClient["evaluationBatches"]["list"]>
>[number];
export const failedBatch = (batch: Batch) =>
  batch.results.some((r) => r.status !== "running" && r.passed < r.requested);
const rate = (n: number, total: number) =>
  total ? `${Math.round((100 * n) / total)}%` : "—";
function version(batch: Batch) {
  const versions = Object.values(batch.version).map((v) =>
    v
      ? `${v.commit?.slice(0, 8) ?? "不明"}・差分${v.changes.length ? "あり" : v.incomplete ? "不明" : "なし"}${v.definition ? `・評価定義 ${v.definition.hash.slice(0, 8)} / ${v.definition.commit?.slice(0, 8) ?? "Git 管理外"}${v.definition.changes.length ? "（差分あり）" : ""}` : ""}`
      : "版不明",
  );
  return [...new Set(versions)].join("、") || "版不明";
}
export function EvaluationHistory({
  batches,
  initialBatch,
  sets,
  openSet,
  api,
  items,
  open,
}: {
  sets: { id: string; name: string }[];
  openSet: (id: string) => void;
  batches: Batch[];
  initialBatch: string;
  api: ApiClient["evaluationBatches"];
  items: { id: string; name: string }[];
  open: (caseId: string, batchId: string) => void;
}) {
  const [selected, select] = useState<string>(initialBatch);
  const current = batches.find((b) => b.id === selected);
  const sourceSet = sets.find((s) => s.id === current?.setId);
  return (
    <section className="grid gap-2 border-t pt-3 text-sm">
      <h2 className="flex items-center gap-1 font-medium">
        実行履歴{" "}
        <span className="ml-auto text-xs text-muted-foreground">
          合格率 / pass^k
        </span>
        <HelpTooltip label="pass^k">
          合格率は試行のうち合格した割合です。pass^k
          は指定回数すべてで合格したケースの割合です。
        </HelpTooltip>
      </h2>
      {!batches.length && (
        <p className="text-muted-foreground">まだ実行していません。</p>
      )}
      <div className="max-h-72 overflow-auto space-y-1">
        {batches.map((b) => {
          const done = b.results.filter((r) => r.status !== "running").length;
          const passed = b.results.reduce((sum, r) => sum + r.passed, 0);
          const total = b.results.reduce((sum, r) => sum + r.total, 0);
          const all = b.results.filter((r) => r.passed === r.requested).length;
          const models = b.settings.plan?.candidates.length
            ? b.settings.plan.candidates.map(candidateLabel).join("、")
            : [
                ...new Set(
                  b.caseRevisions.map((r) => r.agent + " / " + r.model),
                ),
              ].join("、");
          return (
            <button
              type="button"
              key={b.id}
              aria-pressed={selected === b.id}
              className="grid gap-1 w-full text-left rounded-md border p-2 hover:bg-muted aria-pressed:bg-accent"
              onClick={() => select(b.id)}
            >
              <span className="flex flex-wrap justify-between gap-1 font-medium">
                <span>
                  {sets.find((s) => s.id === b.setId)?.name ??
                    (b.setId ? "削除済みのセット" : "すべてのケース")}
                </span>
                <time>{b.createdAt.toLocaleString()}</time>
                <span>
                  {rate(passed, total)} / {rate(all, b.results.length)}
                </span>
              </span>
              <span className="flex flex-wrap justify-between text-xs">
                <span>{version(b)}</span>
                <span className="break-all">
                  ディレクトリ　{batchDirectories(b)}
                </span>
                <span>
                  {b.status === "running"
                    ? "実行中 " + done + " / "
                    : b.status === "interrupted"
                      ? "中断 "
                      : failedBatch(b)
                        ? "不合格あり "
                        : "完了 "}
                  {b.results.length} 件 × {b.settings.requested} 回
                </span>
              </span>
              <span className="text-xs text-muted-foreground break-all">
                回答 {models} ・ 採点 {b.settings.judgeAgent} /{" "}
                {b.settings.judgeModel}
              </span>
            </button>
          );
        })}
      </div>
      {sourceSet && (
        <button
          type="button"
          className="text-left underline"
          onClick={() => openSet(sourceSet.id)}
        >
          評価セット「{sourceSet.name}」を開く
        </button>
      )}
      {current?.settings.plan?.candidates.length &&
      current.status !== "running" ? (
        <CandidateTable
          key={`plan-${current.id}`}
          id={current.id}
          api={api}
          items={items}
        />
      ) : null}
      {current && (
        <EvaluationComparison
          key={`comparison-${current.id}`}
          api={api}
          batches={batches}
          items={items}
          current={current}
        />
      )}
      {current && (
        <div className="grid gap-1">
          <h3 className="font-medium">
            実行結果 ・ {current.createdAt.toLocaleString()}
          </h3>
          {current.results.map((r) => (
            <button
              key={r.caseId}
              type="button"
              onClick={() => open(r.caseId, current.id)}
              className="flex justify-between gap-2 rounded border px-2 py-1 text-left hover:bg-muted"
            >
              <span className="break-all">
                {items.find((item) => item.id === r.caseId)?.name ?? "削除済み"}
              </span>
              <span
                className={
                  r.passed === r.requested
                    ? "shrink-0 text-emerald-700"
                    : "shrink-0 text-amber-700"
                }
              >
                {r.status === "running"
                  ? "実行中"
                  : r.status === "interrupted"
                    ? "中断"
                    : r.passed === r.requested
                      ? "合格"
                      : "不合格"}{" "}
                {r.passed}/{r.requested}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
