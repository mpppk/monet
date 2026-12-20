import { useState } from "react";
import {
  type Evaluator,
  type EvaluatorConfig,
  type EvaluatorGrade,
  evaluatorConfig,
} from "../../chat/evaluator-config.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { EvaluationSet } from "./evaluation-set-editor.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type Api = ApiClient["evaluationCases"];
const kinds = {
  judge: "AI による採点",
  contains: "文字列を含む",
  json: "JSON の必須キー",
  tools: "ツールの呼び出しと成功",
};
const prompts = {
  judge: "共通の採点指示",
  contains: "回答に必要な文字列",
  json: "必須キー（1行に1つ）",
  tools: "必須ツールと入力（JSON 配列）",
};
const field = "w-full rounded-md border bg-background p-2 text-sm";
function formatRule(rule: EvaluatorConfig["rule"]) {
  switch (rule.kind) {
    case "judge":
      return rule.instruction;
    case "contains":
      return rule.text;
    case "json":
      return rule.keys.join("\n");
    case "tools":
      return JSON.stringify(rule.requirements, null, 2);
  }
}
export function Evaluators({
  api,
  environmentId,
  values,
  sets,
  change,
  initialId,
}: {
  api: Api;
  environmentId: string | null;
  values: Evaluator[];
  sets: EvaluationSet[];
  change: (values: Evaluator[]) => void;
  initialId: string;
}) {
  const [id, setId] = useState<string | undefined>(initialId || undefined);
  const item = values.find((e) => e.id === id);
  return (
    <div className="grid gap-3">
      <div className="flex justify-end">
        <Button onClick={() => setId("")}>評価器を作成</Button>
      </div>
      {!values.length && (
        <p className="text-sm text-muted-foreground">
          評価器はまだありません。
        </p>
      )}
      {values.map((e) => (
        <button
          type="button"
          key={e.id}
          className="grid gap-1 rounded-lg border p-3 text-left text-sm hover:bg-muted"
          onClick={() => setId(e.id)}
        >
          <span className="flex flex-wrap items-center gap-2">
            <strong className="break-all">{e.config.name}</strong> v{e.version}{" "}
            ・ {kinds[e.config.rule.kind]}
            {!e.config.enabled && " ・ 無効"}
          </span>
          {e.config.description && (
            <span className="line-clamp-2 break-all">
              {e.config.description}
            </span>
          )}
          <span className="text-xs text-muted-foreground">
            設定先　
            {sets
              .filter((s) => s.plan.evaluatorIds?.includes(e.id))
              .map((s) => s.name)
              .join("、") || "なし"}
          </span>
        </button>
      ))}
      {(item || id === "") && (
        <Editor
          item={item}
          close={() => setId(undefined)}
          save={async (config) => {
            const next = await api.saveEvaluator({
              environmentId,
              config,
              ...(item
                ? { existing: { id: item.id, version: item.version } }
                : {}),
            });
            change(
              item
                ? values.map((e) => (e.id === item.id ? next : e))
                : [...values, next],
            );
            setId(undefined);
          }}
        />
      )}
    </div>
  );
}
function Editor({
  item,
  save,
  close,
}: {
  item: Evaluator | undefined;
  save: (config: EvaluatorConfig) => Promise<void>;
  close: () => void;
}) {
  const [name, setName] = useState(item?.config.name ?? "");
  const [description, setDescription] = useState(
    item?.config.description ?? "",
  );
  const [enabled, setEnabled] = useState(item?.config.enabled ?? true);
  const [kind, setKind] = useState<keyof typeof kinds>(
    item?.config.rule.kind ?? "contains",
  );
  const [value, setValue] = useState(item ? formatRule(item.config.rule) : "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit() {
    let rule: unknown;
    switch (kind) {
      case "judge":
        rule = { kind, instruction: value };
        break;
      case "contains":
        rule = { kind, text: value };
        break;
      case "json":
        rule = {
          kind,
          keys: value
            .split("\n")
            .map((v) => v.trim())
            .filter(Boolean),
        };
        break;
      case "tools":
        try {
          rule = { kind, requirements: JSON.parse(value) };
        } catch {
          setError("ツールの条件を JSON 配列で入力してください。");
          return;
        }
        break;
    }
    const result = evaluatorConfig.safeParse({
      name,
      description,
      enabled,
      rule,
    });
    if (!result.success) {
      setError("名前と判定条件を確認してください。");
      return;
    }
    setBusy(true);
    try {
      await save(result.data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存できませんでした。");
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      title={item ? `評価器を編集（v${item.version}）` : "評価器を作成"}
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <label>
        評価器名
        <input
          className={field}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={200}
        />
      </label>
      <label>
        説明
        <input
          className={field}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          maxLength={2000}
        />
      </label>
      <label>
        判定方式
        <select
          className={field}
          value={kind}
          onChange={(e) => {
            setKind(e.target.value as keyof typeof kinds);
            setValue("");
          }}
        >
          {Object.entries(kinds).map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1">
        <span className="flex items-center gap-1">
          {prompts[kind]}
          {kind === "tools" && (
            <HelpTooltip label="ツールの照合条件">
              各条件に match を指定できます。省略または exact は入力 JSON
              の完全一致、name は名前だけ（input 省略可）、fields は matchFields
              に挙げた項目だけの一致で判定します。
            </HelpTooltip>
          )}
        </span>
        <textarea
          className={field}
          rows={4}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={
            kind === "tools"
              ? '[{"name":"WebSearch","match":"name"}]'
              : undefined
          }
        />
      </label>
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => setEnabled(e.target.checked)}
        />
        有効
      </label>
      {error && <p role="alert">{error}</p>}
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={close}>
          キャンセル
        </Button>
        <Button onClick={() => void submit()} disabled={busy}>
          保存
        </Button>
      </DialogFooter>
    </Dialog>
  );
}

export function TrialGrades({
  api,
  caseId,
  attemptId,
  grades,
  evaluators,
  edit,
}: {
  api: Api;
  caseId: string;
  attemptId: string;
  grades: EvaluatorGrade[];
  evaluators: Evaluator[];
  edit: (id: string) => void;
}) {
  const [updated, setUpdated] = useState<EvaluatorGrade[]>();
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const active = evaluators.filter((e) => e.config.enabled);
  const history = updated ?? grades;
  if (!history.length && !active.length) return null;
  return (
    <section className="my-3 grid gap-2 border-y py-2">
      <h4 className="flex items-center gap-1 font-medium">
        評価器の判定
        <HelpTooltip label="評価器の判定">
          実行時はケースの条件と有効な共通評価器すべての合格が必要です。再採点では保存済み回答を使い、元の合否を変更しません。AI
          評価器は実行時の採点モデルを呼び出します。
        </HelpTooltip>
      </h4>
      {history.map((g) => (
        <div
          key={`${g.evaluator.id}-${g.at}`}
          className="grid gap-1 rounded bg-muted p-2"
        >
          <button
            type="button"
            className="text-left underline"
            onClick={() => edit(g.evaluator.id)}
          >
            {g.evaluator.config.name} v{g.evaluator.version}
          </button>
          <p>
            {g.rescored ? "再採点" : "実行時"} ・ {g.passed ? "合格" : "不合格"}
            　{g.reason}
          </p>
          <details>
            <summary className="cursor-pointer">判定条件</summary>
            {g.judge && (
              <p>
                {g.judge.agent} / {g.judge.model}
              </p>
            )}
            <p>{kinds[g.evaluator.config.rule.kind]}</p>
            <pre className="whitespace-pre-wrap break-all">
              {formatRule(g.evaluator.config.rule)}
            </pre>
          </details>
        </div>
      ))}
      {active.length > 0 && (
        <div className="flex gap-1">
          <select
            className={field}
            aria-label="再採点する評価器"
            value={selected}
            disabled={busy}
            onChange={(e) => setSelected(e.target.value)}
          >
            <option value="">評価器を選択</option>
            {active.map((e) => (
              <option key={e.id} value={e.id}>
                {e.config.name} v{e.version}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            disabled={busy || !selected}
            onClick={async () => {
              setBusy(true);
              setError(false);
              try {
                setUpdated(
                  await api.rescore({
                    caseId,
                    attemptId,
                    evaluatorId: selected,
                  }),
                );
              } catch {
                setError(true);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? "採点中…" : "再採点"}
          </Button>
        </div>
      )}
      {error && <p role="alert">再採点できませんでした。</p>}
    </section>
  );
}
