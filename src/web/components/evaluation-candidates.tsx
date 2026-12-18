import { useEffect, useState } from "react";
import type { EvaluationCandidate, EvaluationPlan } from "../../db/schema.ts";
import {
  candidateLabel,
  candidateResults,
} from "../lib/evaluation-candidates.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { AGENT_NAMES } from "./agent-picker.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

const field = "rounded-md border min-w-0 bg-background px-2 py-1.5";
export function PlanEditor({
  value,
  change,
}: {
  value: EvaluationPlan;
  change: (plan: EvaluationPlan) => void;
}) {
  const update = (index: number, patch: Partial<EvaluationCandidate>) =>
    change({
      ...value,
      candidates: value.candidates.map((c, i) =>
        i === index ? { ...c, ...patch } : c,
      ),
    });
  return (
    <fieldset className="grid gap-3">
      <legend className="mb-2 flex items-center gap-1">
        回答モデルの候補{" "}
        <HelpTooltip label="回答モデルの候補">
          候補が空の場合は保存時の AI とモデルで回答します。候補を追加すると各
          AI に同じ評価内容を送信します。
        </HelpTooltip>
      </legend>
      {value.candidates.map((c, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: 入力中も固定した行で編集する
        <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-1">
          <select
            aria-label={`回答 AI ${i + 1}`}
            className={field}
            value={c.agent}
            onChange={(e) =>
              update(i, {
                agent: e.target.value as EvaluationCandidate["agent"],
                model: "",
              })
            }
          >
            {(["claude-code", "codex", "copilot"] as const).map((a) => (
              <option key={a} value={a}>
                {AGENT_NAMES[a]}
              </option>
            ))}
          </select>
          <input
            aria-label={`回答モデル ${i + 1}`}
            className={field}
            value={c.model}
            placeholder="モデル名"
            maxLength={200}
            required
            onChange={(e) => update(i, { model: e.target.value })}
          />
          <select
            aria-label={`推論の強さ ${i + 1}`}
            value={c.effort}
            className={field}
            onChange={(e) =>
              update(i, {
                effort: e.target.value as EvaluationCandidate["effort"],
              })
            }
          >
            {["default", "low", "medium", "high", "xhigh"].map((e) => (
              <option key={e} value={e}>
                {e === "default" ? "既定" : e}
              </option>
            ))}
          </select>
          <Button
            type="button"
            variant="ghost"
            onClick={() =>
              change({
                ...value,
                candidates: value.candidates.filter((_, j) => i !== j),
              })
            }
          >
            外す
          </Button>
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        disabled={value.candidates.length >= 12}
        onClick={() =>
          change({
            ...value,
            candidates: [
              ...value.candidates,
              { agent: "claude-code", model: "", effort: "default" },
            ],
          })
        }
      >
        候補を追加
      </Button>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1">
          合格条件
          <select
            className={field}
            value={value.minRate === null ? "all" : "rate"}
            onChange={(e) =>
              change({
                ...value,
                minRate: e.target.value === "all" ? null : 90,
              })
            }
          >
            <option value="all">全ケース全回合格</option>
            <option value="rate">合格率の下限</option>
          </select>
        </label>
        {value.minRate !== null && (
          <label className="grid gap-1">
            下限（%）
            <input
              className={field}
              type="number"
              min={0}
              max={100}
              step="any"
              value={value.minRate}
              onChange={(e) =>
                change({ ...value, minRate: Number(e.target.value) })
              }
            />
          </label>
        )}
        <label className="grid gap-1">
          同時実行数
          <input
            type="number"
            min={1}
            max={10}
            required
            className={field}
            value={value.concurrency || ""}
            onChange={(e) =>
              change({ ...value, concurrency: Number(e.target.value) })
            }
          />
        </label>
      </div>
    </fieldset>
  );
}

type Api = ApiClient["evaluationBatches"];
export function CandidateTable({
  api,
  id,
  items,
}: {
  api: Api;
  id: string;
  items: { id: string; name: string }[];
}) {
  const [data, setData] = useState<Awaited<ReturnType<Api["get"]>>>();
  const [error, setError] = useState(false);
  useEffect(() => {
    let active = true;
    void api.get({ id }).then(
      (r) => {
        if (active) setData(r);
      },
      () => {
        if (active) setError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, id]);
  if (error) return <p role="alert">候補の結果を取得できませんでした。</p>;
  const plan = data?.settings.plan;
  if (!data || !plan?.candidates.length) return <p>集計中…</p>;
  const repeat = data.settings.requested / plan.candidates.length;
  const rows = candidateResults(
    data.runs,
    plan.candidates,
    repeat,
    plan.minRate,
  );
  return (
    <section aria-label="候補の比較" className="grid min-w-0 gap-2 text-xs">
      <h3 className="font-medium text-sm flex items-center gap-1">
        候補の比較{" "}
        <HelpTooltip label="最安候補">
          全試行の回答費用を取得でき、合格条件を満たす候補のうち最も安いものに印を付けます。採点費用は含みません。
        </HelpTooltip>
      </h3>
      <p>
        {plan.minRate === null
          ? "全ケース全回合格"
          : `合格率 ${plan.minRate}% 以上`}{" "}
        ・ 各 {repeat} 回 ・ 同時実行 {plan.concurrency}
      </p>
      <div className="overflow-auto">
        <table className="text-left w-full [&_td]:p-1 [&_th]:p-1 [&_tr]:border-b">
          <thead>
            <tr>
              <th>候補</th>
              <th>合格率</th>
              <th>pass^k</th>
              <th>平均時間</th>
              <th>回答費用</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={candidateLabel(r.candidate)}
                className={r.best ? "bg-emerald-500/10" : ""}
              >
                <th className="break-all">
                  {i + 1}. {candidateLabel(r.candidate)}
                  {r.best && (
                    <span className="block text-emerald-700 dark:text-emerald-300">
                      ★ 最安
                    </span>
                  )}
                </th>
                <td>{Math.round(100 * r.rate)}%</td>
                <td>{Math.round(100 * r.passK)}%</td>
                <td>{r.average == null ? "—" : r.average + " ms"}</td>
                <td>
                  {r.cost != null
                    ? "$" + Number(r.cost.toPrecision(6))
                    : r.tokens == null
                      ? "未取得"
                      : r.tokens + " tokens"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="overflow-auto">
        <table className="w-full text-left [&_td]:p-1 [&_th]:p-1 [&_tr]:border-b">
          <thead>
            <tr>
              <th>ケース</th>
              {rows.map((r, i) => (
                <th
                  title={candidateLabel(r.candidate)}
                  key={candidateLabel(r.candidate)}
                >
                  候補 {i + 1}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.runs.map((run, i) => (
              <tr key={run.id}>
                <th>{items.find((it) => it.id === run.caseId)?.name}</th>
                {rows.map((r) => (
                  <td key={candidateLabel(r.candidate)}>
                    {r.cells[i]?.passed}/{repeat}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
