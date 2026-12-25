import { useContext, useState } from "react";
import type { Evaluator } from "../../chat/evaluator-config.ts";
import type { EvaluationJudge, EvaluationPlan } from "../../db/schema.ts";
import { AgentsContext } from "../lib/agents.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { AGENT_NAMES, modelsOfAgent } from "./agent-picker.tsx";
import { PlanEditor } from "./evaluation-candidates.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export type EvaluationSet = Awaited<
  ReturnType<ApiClient["evaluationSets"]["list"]>
>[number];
export type SetAction = "create" | "edit" | "delete" | "add" | "remove";
const titles = {
  create: "評価セットを作成",
  edit: "評価セットを編集",
  delete: "評価セットを削除",
  add: "セットに追加",
  remove: "セットから外す",
};
const field = "w-full min-w-0 rounded-md border bg-background px-3 py-2";
export function EvaluationSetEditor({
  api,
  directories,
  action,
  evaluators,
  current,
  environmentId,
  items,
  onClose,
  onSaved,
}: {
  api: ApiClient["evaluationSets"];
  directories: readonly string[];
  action: SetAction;
  evaluators: Evaluator[];
  current: EvaluationSet | undefined;
  environmentId: string | null;
  items: readonly { id: string; name: string; expected: string }[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const initial = action === "create" ? undefined : current;
  const agents = useContext(AgentsContext);
  const [judgeAgent, setAgent] = useState<EvaluationJudge["judgeAgent"]>(
    initial?.judgeAgent ?? "claude-code",
  );
  const [judgeModel, setModel] = useState(initial?.judgeModel ?? "haiku");
  const [name, setName] = useState(initial?.name ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [repeat, setRepeat] = useState(String(initial?.defaultRepeat ?? 3));
  const [plan, setPlan] = useState<EvaluationPlan>(
    initial?.plan ?? { candidates: [], minRate: null, concurrency: 1 },
  );
  const [selected, setSelected] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const choosing = action === "add" || action === "remove";
  const options = items.filter(
    (item) => current?.caseIds.includes(item.id) === (action === "remove"),
  );
  const models =
    judgeAgent === "claude-code"
      ? ["haiku", "sonnet", "opus"]
      : modelsOfAgent(agents, judgeAgent, []).map((m) => m.value);
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      const settings = {
        name,
        description,
        judgeAgent,
        judgeModel,
        defaultRepeat: Number(repeat),
        plan,
      };
      if (action === "create")
        onSaved((await api.create({ environmentId, settings })).id);
      else if (current) {
        const id = current.id;
        if (action === "delete") await api.delete({ id });
        else if (action === "edit") await api.update({ id, settings });
        else if (action === "add")
          await api.addCases({ id, caseIds: selected });
        else await api.removeCases({ id, caseIds: selected });
        onSaved(action === "delete" ? "" : id);
      }
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "評価セットを変更できませんでした。",
      );
      setPending(false);
    }
  };
  return (
    <Dialog
      open
      title={titles[action]}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <form
        className="grid gap-4 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {action === "delete" ? (
          <p className="break-words">
            「{current?.name}」を削除します。評価ケースと実行履歴は残ります。
          </p>
        ) : choosing ? (
          <fieldset className="grid gap-2">
            <legend className="mb-2 font-medium">
              {current?.name}（{selected.length} 件選択）
            </legend>
            {options.map((item) => (
              <label
                key={item.id}
                className="flex items-start gap-3 rounded-md border p-3 has-checked:bg-accent"
              >
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selected.includes(item.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked
                        ? [...selected, item.id]
                        : selected.filter((id) => id !== item.id),
                    )
                  }
                />
                <span className="break-words min-w-0">
                  {item.name}
                  <span className="block text-muted-foreground line-clamp-2">
                    {item.expected}
                  </span>
                </span>
              </label>
            ))}
          </fieldset>
        ) : (
          <>
            <label className="grid gap-1">
              セット名
              <input
                className={field}
                required
                maxLength={200}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="grid gap-1">
              説明
              <textarea
                className={field}
                rows={2}
                maxLength={5000}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={plan.collection?.enabled ?? false}
                onChange={(e) =>
                  setPlan({
                    ...plan,
                    collection: {
                      enabled: e.target.checked,
                      condition: plan.collection?.condition ?? "",
                    },
                  })
                }
              />
              評価ケース候補の自動収集
            </label>
            {plan.collection?.enabled && (
              <label className="grid gap-1">
                収集条件
                <textarea
                  className={field}
                  maxLength={1000}
                  placeholder="例　根拠が不足し、ユーザーが判断を訂正した場合"
                  value={plan.collection.condition}
                  onChange={(e) =>
                    setPlan({
                      ...plan,
                      collection: { enabled: true, condition: e.target.value },
                    })
                  }
                />
                <span className="text-xs text-muted-foreground">
                  この環境の直近の会話と既存ケースの基準を推奨アクション用 AI
                  に送信します。登録には承認が必要です。
                </span>
              </label>
            )}
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1">
                採点する AI
                <select
                  className={field}
                  value={judgeAgent}
                  onChange={(e) => {
                    const agent = e.target
                      .value as EvaluationJudge["judgeAgent"];
                    setAgent(agent);
                    setModel(
                      agent === "claude-code"
                        ? "haiku"
                        : (modelsOfAgent(agents, agent, [])[0]?.value ?? ""),
                    );
                  }}
                >
                  {(["claude-code", "codex", "copilot"] as const).map((id) => (
                    <option value={id} key={id}>
                      {AGENT_NAMES[id]}
                    </option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1">
                採点モデル
                <input
                  className={field}
                  list="judge-model-options"
                  value={judgeModel}
                  onChange={(e) => setModel(e.target.value)}
                  required
                  maxLength={200}
                />
                <datalist id="judge-model-options">
                  {models.map((m) => (
                    <option key={m} value={m} />
                  ))}
                </datalist>
              </label>
            </div>
            <label className="grid gap-1">
              ケースごとの回数
              <input
                className={field}
                type="number"
                min={1}
                max={10}
                required
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              />
            </label>
            {evaluators.length > 0 && (
              <fieldset className="grid gap-2">
                <legend className="flex items-center gap-1">
                  共通評価器
                  <HelpTooltip label="共通評価器">
                    ケースの条件に加えて、選択した有効な評価器がすべて合格した場合に試行が合格します。AI
                    の評価器はセットの採点モデルを使用します。
                  </HelpTooltip>
                </legend>
                {evaluators.map((e) => (
                  <label key={e.id} className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      checked={plan.evaluatorIds?.includes(e.id) ?? false}
                      onChange={(event) => {
                        const ids = plan.evaluatorIds ?? [];
                        setPlan({
                          ...plan,
                          evaluatorIds: event.target.checked
                            ? [...ids, e.id]
                            : ids.filter((id) => id !== e.id),
                        });
                      }}
                    />
                    {e.config.name} v{e.version}
                    {!e.config.enabled && "（無効）"}
                  </label>
                ))}
              </fieldset>
            )}
            <label className="grid gap-1">
              評価で使うディレクトリ
              <select
                className={field}
                value={plan.cwd ?? ""}
                onChange={(event) =>
                  setPlan({ ...plan, cwd: event.target.value || undefined })
                }
              >
                <option value="">ケースごとの設定を使う</option>
                {plan.cwd && !directories.includes(plan.cwd) && (
                  <option disabled value={plan.cwd}>
                    未登録（{plan.cwd}）
                  </option>
                )}
                {directories.map((path) => (
                  <option key={path} value={path}>
                    {path}
                  </option>
                ))}
              </select>
            </label>
            <PlanEditor value={plan} change={setPlan} />
          </>
        )}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={onClose}
          >
            キャンセル
          </Button>
          <Button
            type="submit"
            variant={action === "delete" ? "destructive" : "default"}
            disabled={pending || (choosing && selected.length === 0)}
          >
            {action === "edit" ? "保存" : titles[action]}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
