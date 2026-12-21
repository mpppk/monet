import { useEffect, useMemo, useState } from "react";
import { agreement, reviewRows, type Trial } from "../lib/evaluation-review.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { Batch } from "./evaluation-history.tsx";
import { Button } from "./ui/button.tsx";

type Api = ApiClient["evaluationCases"];
const stamp = (b: Batch) =>
  `${b.createdAt.toLocaleString()} ・ ${b.id.slice(0, 6)}`;
const verdict = (v: boolean | null | undefined) =>
  v == null ? "未採点" : v ? "合格" : "不合格";

export function ReviewQueue({
  api,
  environmentId,
  batches,
  setId,
  items,
  open,
  openResult,
  openSet,
  selected,
}: {
  api: Api;
  setId: string;
  environmentId: string | null;
  batches: Batch[];
  items: { id: string; name: string }[];
  open: (caseId: string, batchId: string, trialId: string) => void;
  openResult: (b: Batch) => void;
  openSet: (id: string) => void;
  selected: string | undefined;
}) {
  const [trials, setTrials] = useState<Trial[]>();
  const [error, setError] = useState(false);
  const [batchId, setBatchId] = useState("");
  const [state, setState] = useState("未確認");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!batches.length) {
      setTrials([]);
      return;
    }
    let active = true;
    void api.reviews({ environmentId }).then(
      (rows) => {
        if (active) {
          setTrials(rows);
          setError(false);
        }
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, environmentId, batches]);
  const rows = useMemo(
    () => reviewRows(batches, trials ?? []),
    [batches, trials],
  );
  const scoped = rows.filter(
    (t) =>
      (!setId || t.batch.setId === setId) &&
      (!batchId || t.batchId === batchId),
  );
  const stats = agreement(scoped);
  const names = new Map(items.map((i) => [i.id, i.name]));
  const filtered = scoped.filter(
    (t) =>
      (!reason || t.reasons.includes(reason)) &&
      (!state || Boolean(t.review?.reviewed) === (state === "確認済み")),
  );
  const current = rows.find((t) => t.id === selected);
  return (
    <div className="grid gap-3 text-sm">
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="実行"
          className="max-w-full rounded border p-2 bg-background"
          value={batchId}
          onChange={(e) => setBatchId(e.target.value)}
        >
          <option value="">すべての実行</option>
          {batches
            .filter((b) => !setId || b.setId === setId)
            .map((b) => (
              <option value={b.id} key={b.id}>
                {stamp(b)}
              </option>
            ))}
        </select>
        <select
          aria-label="確認理由"
          className="rounded border p-2 bg-background"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        >
          <option value="">すべての理由</option>
          {Array.from(new Set(rows.flatMap((t) => t.reasons))).map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <select
          aria-label="レビュー状態"
          className="rounded border p-2 bg-background"
          value={state}
          onChange={(e) => setState(e.target.value)}
        >
          <option value="">すべての状態</option>
          <option>未確認</option>
          <option>確認済み</option>
        </select>
      </div>
      <p>
        選択した実行の採点一致率 {stats.rate == null ? "—" : `${stats.rate}%`}{" "}
        ・ 対象 {stats.count} 件 ・ 不一致 {stats.different} 件
      </p>
      {error && <p role="alert">レビューを取得できませんでした。</p>}
      {current && (
        <div className="rounded-lg border p-3">
          <div className="flex flex-wrap items-center gap-2 mb-2">
            <strong>
              {names.get(current.caseId)} ・ 試行 {current.position + 1}
            </strong>
            <Button
              variant="outline"
              size="sm"
              onClick={() => openResult(current.batch)}
            >
              元の実行結果
            </Button>
            {current.batch.setId && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => openSet(current.batch.setId ?? "")}
              >
                元のセット
              </Button>
            )}
          </div>
          <ReviewForm
            key={current.id}
            api={api}
            trial={current}
            saved={(review) =>
              setTrials((old) =>
                old?.map((t) => (t.id === current.id ? { ...t, review } : t)),
              )
            }
          />
        </div>
      )}
      {!trials && !error && <p>読み込み中…</p>}
      {trials && !filtered.length && <p>該当する試行はありません。</p>}
      <ul className="divide-y">
        {filtered.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              className="grid w-full grid-cols-[minmax(0,1fr)_auto] gap-x-3 rounded px-2 py-2 text-left hover:bg-muted aria-pressed:bg-accent"
              aria-pressed={t.id === selected}
              onClick={() => open(t.caseId, t.batchId, t.id)}
            >
              <span className="truncate font-medium">
                {names.get(t.caseId)} ・ 試行 {t.position + 1} ・ {t.model}
              </span>
              <span>
                AI {verdict(t.passed)} ・{" "}
                {t.review?.reviewed ? "確認済み" : "未確認"}
              </span>
              <span className="truncate text-xs text-muted-foreground">
                {t.batch.settings.setName ?? "全ケース・個別"} ・{" "}
                {stamp(t.batch)}
              </span>
              <span className="text-xs">{t.reasons.join(" ・ ")}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ReviewForm({
  trial,
  api,
  saved,
}: {
  trial: Trial;
  api: Api;
  saved: (r: NonNullable<Trial["review"]>) => void;
}) {
  const [passed, setPassed] = useState<boolean | null>(
    trial.review?.passed ?? null,
  );
  const [comment, setComment] = useState(trial.review?.comment ?? "");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const save = async (reviewed: boolean) => {
    setSaving(true);
    setMessage("");
    try {
      const result = await api.saveReview({
        attemptId: trial.id,
        passed,
        comment,
        reviewed,
      });
      if (result) {
        saved(result);
        setMessage(
          reviewed ? "確認済みにしました。" : "未確認で保存しました。",
        );
      } else setMessage("保存できませんでした。");
    } catch {
      setMessage("レビューを保存できませんでした。");
    } finally {
      setSaving(false);
    }
  };
  return (
    <fieldset disabled={saving} className="grid gap-2">
      <legend className="mb-2">AI {verdict(trial.passed)} ・ 本人の採点</legend>
      <div className="flex gap-3">
        {[true, false, null].map((v) => (
          <label key={verdict(v)} className="flex gap-1">
            <input
              type="radio"
              name="human"
              checked={passed === v}
              onChange={() => {
                setPassed(v);
                setMessage("");
              }}
            />
            {verdict(v)}
          </label>
        ))}
      </div>
      <textarea
        aria-label="レビューコメント"
        className="rounded border p-2"
        placeholder="判定の理由や改善案"
        maxLength={4000}
        value={comment}
        onChange={(e) => {
          setComment(e.target.value);
          setMessage("");
        }}
      />
      <div className="flex gap-2 flex-wrap">
        <Button size="sm" onClick={() => void save(true)}>
          確認済みにする
        </Button>
        <Button size="sm" variant="outline" onClick={() => void save(false)}>
          未確認で保存
        </Button>
      </div>
      {message && <p role="status">{message}</p>}
    </fieldset>
  );
}
