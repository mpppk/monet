import { useCallback, useEffect, useState } from "react";
import {
  batchDirectories,
  compareResults,
  comparisonWarnings,
  type Outcome,
  outcomes,
} from "../lib/evaluation-comparison.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { Batch } from "./evaluation-history.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

type Api = ApiClient["evaluationBatches"];
type Detail = Awaited<ReturnType<Api["get"]>>;
type Props = {
  api: Api;
  current: Batch;
  batches: Batch[];
  items: { id: string; name: string }[];
};
const stamp = (b: Batch) =>
  b.createdAt.toLocaleString() +
  " ・ " +
  (b.settings.setName ?? "全ケース・個別") +
  " ・ " +
  b.id.slice(0, 6);

export function EvaluationComparison({ api, current, batches, items }: Props) {
  const [baseId, setBase] = useState("");
  const [filter, setFilter] = useState<Outcome>();
  const [active, setActive] = useState<string>();
  const choices = batches.filter(
    (b) => b.id !== current.id && b.status !== "running",
  );
  const base =
    choices.find((b) => b.id === baseId) ??
    batches
      .slice(batches.indexOf(current) + 1)
      .find(
        (b) =>
          b.setId === current.setId && b.setId !== null && b.status === "done",
      );
  if (!choices.length || current.status === "running") return null;
  const result = base && compareResults(base.results, current.results);
  const rows = result?.rows.filter((r) => !filter || r.label === filter) ?? [];
  const names = new Map(items.map((i) => [i.id, i.name]));
  return (
    <section
      className="grid gap-2 rounded-md border p-3 text-sm"
      aria-label="実行の比較"
    >
      <h3 className="flex justify-between gap-2 font-medium">
        実行の比較 <span>{result?.verdict}</span>
      </h3>
      <label className="grid gap-1 min-w-0">
        基準の実行
        <select
          className="min-w-0 w-full rounded border bg-background p-1 text-xs"
          value={base?.id ?? ""}
          onChange={(e) => {
            setBase(e.target.value);
            setFilter(undefined);
          }}
        >
          {!base && <option value="">比較する実行を選択</option>}
          {choices.map((b) => (
            <option key={b.id} value={b.id}>
              {stamp(b)}
            </option>
          ))}
        </select>
      </label>
      {base && result && (
        <>
          <div className="break-all text-xs text-muted-foreground">
            <p>基準のディレクトリ　{batchDirectories(base)}</p>
            <p>今回のディレクトリ　{batchDirectories(current)}</p>
          </div>
          {comparisonWarnings(base, current).map((w) => (
            <p key={w} className="text-xs text-amber-700 dark:text-amber-400">
              {w}
            </p>
          ))}
          <div className="flex flex-wrap gap-1">
            {outcomes.map((label) => (
              <Button
                size="sm"
                variant={filter === label ? "default" : "outline"}
                key={label}
                aria-pressed={filter === label}
                onClick={() => setFilter(filter === label ? undefined : label)}
              >
                {label} {result.rows.filter((r) => r.label === label).length}
              </Button>
            ))}
          </div>
          {rows.length === 0 && <p>該当するケースはありません。</p>}
          {rows.map(({ base: old, current: r, label }) => (
            <button
              type="button"
              className="flex items-center justify-between text-left gap-2 rounded-md hover:bg-muted p-1"
              key={r.caseId}
              onClick={() => setActive(r.caseId)}
            >
              <span
                className={
                  label === "悪化"
                    ? "text-destructive font-medium"
                    : "text-muted-foreground"
                }
              >
                {label}
              </span>
              <span className="flex-1 break-all">{names.get(r.caseId)}</span>
              <span className="text-xs tabular-nums">
                {old ? `${old.passed}/${old.requested}` : "—"} → {r.passed}/
                {r.requested}
              </span>
            </button>
          ))}
          {active && (
            <CompareDialog
              api={api}
              base={base}
              current={current}
              ids={rows.map((r) => r.current.caseId)}
              names={names}
              active={active}
              select={setActive}
            />
          )}
        </>
      )}
    </section>
  );
}

function CompareDialog({
  api,
  base,
  current,
  ids,
  names,
  active,
  select,
}: {
  api: Api;
  base: Batch;
  current: Batch;
  ids: string[];
  names: Map<string, string>;
  active: string;
  select: (id?: string) => void;
}) {
  const [details, setDetails] = useState<Detail[]>();
  const [error, setError] = useState(false);
  const [tools, setTools] = useState(false);
  const [position, setPosition] = useState(0);
  const index = ids.indexOf(active);
  const move = useCallback(
    (step: number) => {
      const id = ids[index + step];
      if (id) {
        select(id);
        setPosition(0);
      }
    },
    [ids, index, select],
  );
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (e.key === "j" || e.key === "k") {
        e.preventDefault();
        move(e.key === "j" ? 1 : -1);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [move]);
  useEffect(() => {
    let live = true;
    void Promise.all([
      api.get({ id: base.id }),
      api.get({ id: current.id }),
    ]).then(
      (data) => {
        if (live) setDetails(data);
      },
      () => {
        if (live) setError(true);
      },
    );
    return () => {
      live = false;
    };
  }, [api, base.id, current.id]);
  return (
    <Dialog
      open
      title={names.get(active) ?? "比較"}
      className="max-w-5xl"
      onOpenChange={(open) => {
        if (!open) select();
      }}
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap gap-2 items-center text-sm">
          <Button
            variant="outline"
            disabled={index <= 0}
            onClick={() => move(-1)}
          >
            前へ (k)
          </Button>
          {index + 1} / {ids.length}
          <Button
            variant="outline"
            disabled={index >= ids.length - 1}
            onClick={() => move(1)}
          >
            次へ (j)
          </Button>
          <Button
            variant={tools ? "outline" : "default"}
            onClick={() => setTools(false)}
          >
            回答
          </Button>
          <Button
            variant={tools ? "default" : "outline"}
            onClick={() => setTools(true)}
          >
            ツール呼び出し
          </Button>
          <label>
            試行{" "}
            <select
              className="rounded border bg-background p-2"
              value={position}
              onChange={(e) => {
                setPosition(Number(e.target.value));
              }}
            >
              {Array.from(
                {
                  length: Math.max(
                    base.settings.requested,
                    current.settings.requested,
                  ),
                },
                (_, i) => i,
              ).map((n) => (
                <option value={n} key={n}>
                  {n + 1} 回目
                </option>
              ))}
            </select>
          </label>
          <Button className="ml-auto" variant="ghost" onClick={() => select()}>
            閉じる
          </Button>
        </div>
        {error ? (
          <p role="alert">実行の詳細を読み込めませんでした。</p>
        ) : !details ? (
          <p>読み込み中…</p>
        ) : (
          <div className="grid grid-cols-2 gap-3">
            {details.map((b, i) => {
              const run = b.runs.find((r) => r.caseId === active);
              const trial = run?.trials[position];
              return (
                <section
                  key={b.id}
                  className="rounded-md border p-4 space-y-3 min-w-0 text-sm"
                >
                  <h3 className="font-medium">
                    {i === 0 ? "基準" : "今回"} ・{" "}
                    {b.createdAt.toLocaleString()}
                  </h3>
                  {trial ? (
                    <>
                      <p className="text-muted-foreground break-all">
                        {trial.attempt.agent} / {trial.attempt.model} ・{" "}
                        {trial.attempt.error ??
                          (trial.score?.passed ? "合格" : "不合格")}
                      </p>
                      <pre className="whitespace-pre-wrap break-all rounded bg-muted p-3">
                        {tools
                          ? JSON.stringify(trial.attempt.toolCalls, null, 2)
                          : trial.attempt.answer}
                      </pre>
                      <p className="break-words">{trial.score?.reason}</p>
                    </>
                  ) : (
                    <p>対応する試行がありません。</p>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </Dialog>
  );
}
