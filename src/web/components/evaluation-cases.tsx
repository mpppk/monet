import { FlaskConical, PanelLeft, Plus, Trash2 } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { supportsEvaluationReplay } from "../../chat/evaluation-agents.ts";
import {
  customEvaluationInput,
  normalizeToolMatch,
  type ToolMatchMode,
  type ToolRequirement,
  toolRequirements,
} from "../../chat/evaluation-input.ts";
import type { EvaluationReplacement } from "../../chat/evaluation-redaction.ts";
import type { Evaluator } from "../../chat/evaluator-config.ts";
import type { EnvironmentDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForChat } from "../lib/route.ts";
import { AGENT_NAMES } from "./agent-picker.tsx";
import {
  EvaluationBundleExport,
  EvaluationBundleImport,
} from "./evaluation-bundle-transfer.tsx";
import {
  type Batch,
  EvaluationHistory,
  failedBatch,
} from "./evaluation-history.tsx";
import { ReviewQueue } from "./evaluation-review.tsx";
import { EvaluationRunDetails } from "./evaluation-run-details.tsx";
import {
  type EvaluationSet,
  EvaluationSetEditor,
  type SetAction,
} from "./evaluation-set-editor.tsx";
import { EvaluationSourcePicker } from "./evaluation-source-picker.tsx";
import { Evaluators } from "./evaluators.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type EvaluationApi = ApiClient["evaluationCases"];
type EditorInput = Parameters<EvaluationApi["preview"]>[0];
type EvaluationCase = Awaited<ReturnType<EvaluationApi["list"]>>[number];

const MATCH_MODE_LABELS: Record<ToolMatchMode, string> = {
  exact: "完全一致",
  name: "名前だけ",
  fields: "一部の項目だけ",
};

const parseFieldsText = (raw: string) =>
  raw
    .split(/[,\n、]/)
    .map((s) => s.trim())
    .filter(Boolean);

const errorMessage = (error: unknown) =>
  error instanceof Error ? error.message : "評価ケースを操作できませんでした。";

export const EvaluationCaseEditor = ({
  api,
  source,
  proposal,
  initialName = "",
  initialExpected = "",
  initialTools = [],
  onClose,
  onSaved,
}: {
  api: EvaluationApi;
  source: EditorInput["source"];
  proposal?: {
    sets: EvaluationSet[];
    ids: string[];
    setIds: (ids: string[]) => void;
  };
  initialName?: string;
  initialExpected?: string;
  initialTools?: ToolRequirement[];
  onClose: () => void;
  onSaved: () => void;
}) => {
  const fieldId = useId();
  const field = "min-w-0 w-full rounded-md border bg-background px-3 py-2";
  const [question, setQuestion] = useState(
    source.kind === "text" ? source.question : "",
  );
  const [prior, setPrior] = useState("");
  const [toolsText, setToolsText] = useState("");
  const [omitAnswer, setOmitAnswer] = useState(false);
  const [override, setOverride] = useState(source.kind === "text");
  const [agent, setAgent] = useState<"claude-code" | "copilot" | "codex">(
    "claude-code",
  );
  const [model, setModel] = useState("haiku");
  const [name, setName] = useState(initialName);
  const [expected, setExpected] = useState(initialExpected);
  const [requirements, setRequirements] = useState(() =>
    initialTools.map(({ name, input, match, matchFields }) => ({
      id: crypto.randomUUID(),
      name,
      json: input === undefined ? "" : JSON.stringify(input),
      match: (match ?? "exact") as ToolMatchMode,
      fieldsText: matchFields?.join(", ") ?? "",
    })),
  );
  const [preview, setPreview] =
    useState<Awaited<ReturnType<EvaluationApi["preview"]>>>();
  const [scope, setScope] =
    useState<Awaited<ReturnType<EvaluationApi["scope"]>>>();
  const [selection, setSelection] = useState<{
    turns: number[];
    tools: number[];
    answerTools: number[];
  }>({ turns: [], tools: [], answerTools: [] });
  const [toolMatchState, setToolMatchState] = useState<
    Record<string, { match: ToolMatchMode; fieldsText: string }>
  >({});
  const updateToolMatch = (
    key: string,
    change: Partial<{ match: ToolMatchMode; fieldsText: string }>,
  ) => {
    setError(undefined);
    setToolMatchState((old) => ({
      ...old,
      [key]: {
        match: old[key]?.match ?? "exact",
        fieldsText: old[key]?.fieldsText ?? "",
        ...change,
      },
    }));
  };
  const toggle = (key: keyof typeof selection, value: number) => {
    setError(undefined);
    setSelection((old) => ({
      ...old,
      [key]: old[key].includes(value)
        ? old[key].filter((n) => n !== value)
        : [...old[key], value],
    }));
  };
  const fingerprint = preview?.fingerprint;

  const [rows, setRows] = useState<(EvaluationReplacement & { key: string })[]>(
    [],
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const reviewing = fingerprint !== undefined;
  const updateRow = (key: string, change: Partial<EvaluationReplacement>) => {
    setRows((current) =>
      current.map((row) => (row.key === key ? { ...row, ...change } : row)),
    );
  };

  const [initialRequest] = useState(() => ({ api, source }));
  useEffect(() => {
    const { api, source } = initialRequest;
    let active = true;
    if (source.kind === "text") {
      setScope({ historyOptions: [], answerOptions: [] });
      return;
    }
    api.scope({ source }).then(
      (result) => {
        if (!active) return;
        const existing = source.kind === "case";
        setScope(result);
        setSelection({
          turns: existing ? result.historyOptions.map((t) => t.number) : [],
          tools: existing
            ? result.historyOptions.flatMap((t) =>
                t.tools.map((tool) => tool.number),
              )
            : [],
          answerTools: result.answerOptions.map((tool) => tool.number),
        });
        const initialMatches: Record<
          string,
          { match: ToolMatchMode; fieldsText: string }
        > = {};
        for (const turn of result.historyOptions) {
          for (const tool of turn.tools) {
            initialMatches[`history:${tool.number}`] = {
              match: tool.match,
              fieldsText: tool.matchFields.join(", "),
            };
          }
        }
        for (const tool of result.answerOptions) {
          initialMatches[`answer:${tool.number}`] = {
            match: tool.match,
            fieldsText: tool.matchFields.join(", "),
          };
        }
        setToolMatchState(initialMatches);
      },
      (cause) => {
        if (active) setError(errorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [initialRequest]);
  const replacements = rows.map(({ original, dummy }) => ({ original, dummy }));
  const changed =
    reviewing &&
    JSON.stringify(replacements) !== JSON.stringify(preview?.replacements);
  const submit = async () => {
    if (pending) return;
    setPending(true);
    setError(undefined);
    try {
      let tools: unknown;
      if (toolsText.trim()) {
        try {
          tools = JSON.parse(toolsText);
        } catch {
          setError("ツールの記録を JSON 配列で入力してください。");
          return;
        }
      }
      const custom = customEvaluationInput.safeParse({
        history: prior.trim()
          ? prior
              .trim()
              .split("\n")
              .filter((s) => s.trim())
              .map((text, i) => ({ role: i % 2 ? "assistant" : "user", text }))
          : undefined,
        tools,
        omitAnswer,
        conditions: override ? { agent, model } : undefined,
      });
      if (!custom.success) {
        setError(
          "回答モデルとツールの記録（toolName・input・output・match）を確認してください。",
        );
        return;
      }
      let requiredTools: ToolRequirement[];
      try {
        requiredTools = toolRequirements.parse(
          requirements.map(({ name, json, match, fieldsText }) => {
            const matchFields = parseFieldsText(fieldsText);
            return {
              name,
              ...(match === "name" ? {} : { input: JSON.parse(json) }),
              ...normalizeToolMatch(match, matchFields),
            };
          }),
        );
      } catch {
        setError(
          "必須条件のツール名・照合方式・入力（JSON）・照合項目を確認してください。",
        );
        return;
      }
      const toolMatches: {
        scope: "history" | "answer";
        number: number;
        match: ToolMatchMode;
        matchFields?: string[];
      }[] = [];
      for (const number of selection.tools) {
        const entry = toolMatchState[`history:${number}`];
        if (!entry) continue;
        const fields = parseFieldsText(entry.fieldsText);
        if (entry.match === "fields" && !fields.length) {
          setError(
            "一部の項目だけで照合するツールは、項目名を 1 つ以上入力してください。",
          );
          return;
        }
        toolMatches.push({
          scope: "history",
          number,
          match: entry.match,
          ...(entry.match === "fields" ? { matchFields: fields } : {}),
        });
      }
      for (const number of selection.answerTools) {
        const entry = toolMatchState[`answer:${number}`];
        if (!entry) continue;
        const fields = parseFieldsText(entry.fieldsText);
        if (entry.match === "fields" && !fields.length) {
          setError(
            "一部の項目だけで照合するツールは、項目名を 1 つ以上入力してください。",
          );
          return;
        }
        toolMatches.push({
          scope: "answer",
          number,
          match: entry.match,
          ...(entry.match === "fields" ? { matchFields: fields } : {}),
        });
      }
      const selectionWithMatches = {
        ...selection,
        ...(toolMatches.length ? { toolMatches } : {}),
      };
      const request = {
        requiredTools,
        source: source.kind === "text" ? { ...source, question } : source,
        ...(source.kind === "case" ? {} : { custom: custom.data }),
      };
      if (fingerprint === undefined || changed) {
        const preview = await api.preview({
          ...request,
          name,
          expected,
          selection: selectionWithMatches,
          ...(changed ? { replacements } : {}),
        });
        setRows(
          preview.replacements.map((row) => ({
            ...row,
            key: crypto.randomUUID(),
          })),
        );
        setPreview(preview);
      } else {
        await api.save({
          ...(proposal ? { proposalSets: proposal.ids } : {}),
          ...request,
          name,
          expected,
          fingerprint,
          selection: selectionWithMatches,
          replacements,
        });
        onSaved();
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setPending(false);
    }
  };

  return (
    <Dialog
      open
      title={source.kind !== "case" ? "評価ケースに保存" : "評価ケースを編集"}
      className="max-w-2xl"
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <form
        className="grid gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <fieldset className="grid gap-4 min-w-0" disabled={pending}>
          {proposal && (
            <fieldset className="grid gap-1">
              <legend>登録先セット</legend>
              {proposal.sets.map((set) => (
                <label key={set.id} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={proposal.ids.includes(set.id)}
                    onChange={(e) =>
                      proposal.setIds(
                        e.target.checked
                          ? [...proposal.ids, set.id]
                          : proposal.ids.filter((id) => id !== set.id),
                      )
                    }
                  />
                  {set.name}
                </label>
              ))}
            </fieldset>
          )}
          <label htmlFor={fieldId} className="grid gap-1.5 text-sm">
            名前
            <input
              id={fieldId}
              className="rounded-md border bg-background px-3 py-2"
              required
              maxLength={200}
              value={name}
              readOnly={reviewing}
              onChange={(event) => setName(event.target.value)}
            />
          </label>
          {source.kind === "text" && (
            <label className="grid gap-1 text-sm">
              質問
              <textarea
                required
                className={field}
                value={question}
                readOnly={reviewing}
                onChange={(e) => setQuestion(e.target.value)}
              />
            </label>
          )}
          <div className="grid gap-1.5 text-sm">
            <div className="flex items-center gap-1">
              <label htmlFor={fieldId + "-expected"}>合格基準</label>
              <HelpTooltip label="回答の採点">
                LLM
                が再実行した回答をこの基準で採点します。必須条件がある場合は、すべて満たしたときだけ合格になります。
              </HelpTooltip>
            </div>
            <textarea
              id={fieldId + "-expected"}
              className="min-h-20 rounded-md border bg-background px-3 py-2"
              required
              maxLength={20_000}
              value={expected}
              readOnly={reviewing}
              onChange={(event) => setExpected(event.target.value)}
            />
          </div>
          <div className="grid gap-2 text-sm">
            <div className="flex items-center gap-1">
              ツールの必須条件
              <HelpTooltip label="ツールの必須条件">
                試行中に条件を満たす成功した呼び出しが必要です。「完全一致」はツール名と入力
                JSON
                の全体、「名前だけ」はツール名のみ、「一部の項目だけ」は指定した項目（カンマ区切り）の一致で判定します。元の記録は試行中に呼び出された場合だけ照合します。
              </HelpTooltip>
              {!reviewing && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="ml-auto"
                  disabled={requirements.length >= 50}
                  onClick={() =>
                    setRequirements((old) => [
                      ...old,
                      {
                        id: crypto.randomUUID(),
                        name: "",
                        json: "",
                        match: "exact" as ToolMatchMode,
                        fieldsText: "",
                      },
                    ])
                  }
                >
                  条件を追加
                </Button>
              )}
            </div>
            {requirements.map(({ id, name, json, match, fieldsText }, i) => (
              <div key={id} className="grid gap-1.5">
                <div className="flex gap-2 items-center">
                  <input
                    className={field + " flex-1"}
                    placeholder="read_file"
                    aria-label={`ツール名 ${i + 1}`}
                    required
                    maxLength={200}
                    readOnly={reviewing}
                    value={name}
                    onChange={(e) =>
                      setRequirements(
                        requirements.map((r) =>
                          r.id === id ? { ...r, name: e.target.value } : r,
                        ),
                      )
                    }
                  />
                  <select
                    className="rounded-md border bg-background px-2 py-2 text-sm"
                    aria-label={`照合方式 ${i + 1}`}
                    disabled={reviewing}
                    value={match}
                    onChange={(e) =>
                      setRequirements(
                        requirements.map((r) =>
                          r.id === id
                            ? { ...r, match: e.target.value as ToolMatchMode }
                            : r,
                        ),
                      )
                    }
                  >
                    {(Object.keys(MATCH_MODE_LABELS) as ToolMatchMode[]).map(
                      (mode) => (
                        <option key={mode} value={mode}>
                          {MATCH_MODE_LABELS[mode]}
                        </option>
                      ),
                    )}
                  </select>
                  {match !== "name" && (
                    <input
                      className={field + " flex-[2] font-mono"}
                      placeholder='{"path":"AGENTS.md"}'
                      aria-label={`入力 JSON ${i + 1}`}
                      required
                      readOnly={reviewing}
                      value={json}
                      onChange={(e) =>
                        setRequirements(
                          requirements.map((r) =>
                            r.id === id ? { ...r, json: e.target.value } : r,
                          ),
                        )
                      }
                    />
                  )}
                  {!reviewing && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label={`条件 ${i + 1} を削除`}
                      onClick={() =>
                        setRequirements(requirements.filter((r) => r.id !== id))
                      }
                    >
                      <Trash2 size={16} />
                    </Button>
                  )}
                </div>
                {match === "fields" && (
                  <input
                    className={field + " font-mono text-xs"}
                    placeholder="照合する項目名をカンマ区切りで入力（例: path, query）"
                    aria-label={`照合項目 ${i + 1}`}
                    required
                    readOnly={reviewing}
                    value={fieldsText}
                    onChange={(e) =>
                      setRequirements(
                        requirements.map((r) =>
                          r.id === id
                            ? { ...r, fieldsText: e.target.value }
                            : r,
                        ),
                      )
                    }
                  />
                )}
              </div>
            ))}
          </div>
          {!reviewing && source.kind !== "case" && (
            <details
              className="rounded-md border p-3 text-sm"
              open={source.kind === "text"}
            >
              <summary className="cursor-pointer">回答の条件と手入力</summary>
              <div className="mt-3 grid gap-3">
                {source.kind === "answer" && (
                  <>
                    <label className="flex gap-2">
                      <input
                        type="checkbox"
                        checked={omitAnswer}
                        onChange={(e) => setOmitAnswer(e.target.checked)}
                      />
                      修正前の回答を含めない
                    </label>
                    <label className="flex gap-2">
                      <input
                        type="checkbox"
                        checked={override}
                        onChange={(e) => setOverride(e.target.checked)}
                      />
                      回答する AI とモデルを指定
                    </label>
                  </>
                )}
                {override && (
                  <div className="grid gap-2 grid-cols-2">
                    <label className="grid gap-1">
                      回答する AI
                      <select
                        className={field}
                        value={agent}
                        onChange={(e) => {
                          setAgent(e.target.value as typeof agent);
                          setModel(
                            e.target.value === "claude-code" ? "haiku" : "",
                          );
                        }}
                      >
                        {(["claude-code", "codex", "copilot"] as const).map(
                          (id) => (
                            <option key={id} value={id}>
                              {AGENT_NAMES[id]}
                            </option>
                          ),
                        )}
                      </select>
                    </label>
                    <label className="grid gap-1">
                      回答モデル
                      <input
                        className={field}
                        required
                        value={model}
                        onChange={(e) => setModel(e.target.value)}
                      />
                    </label>
                  </div>
                )}
                <label className="grid gap-1">
                  前の会話を手入力（任意）
                  <textarea
                    className={field}
                    value={prior}
                    onChange={(e) => setPrior(e.target.value)}
                    placeholder="質問と回答を交互に1行ずつ入力"
                  />
                </label>
                <label className="grid gap-1">
                  <span>
                    ツールの記録を手入力（任意）{" "}
                    <HelpTooltip label="ツールの記録">
                      入力した配列で元のツール記録を置き換えます。各項目で match
                      に exact（既定・完全一致）・name（名前だけ・input
                      省略可）・fields（一部の項目だけ・matchFields
                      を指定）を設定できます。複数一致する場合は「完全一致 ＞
                      一部の項目だけ ＞
                      名前だけ」の順（同順位は記録順）で返します。空配列にするとすべて除外します。
                    </HelpTooltip>
                  </span>
                  <textarea
                    className={field}
                    value={toolsText}
                    onChange={(e) => setToolsText(e.target.value)}
                    placeholder={
                      '[{"toolName":"WebSearch","match":"name","output":"検索結果"}]'
                    }
                  />
                </label>
                {(toolsText.trim() || prior.trim()) &&
                  source.kind === "answer" && (
                    <p>手入力した項目は元の記録を置き換えます。</p>
                  )}
              </div>
            </details>
          )}
          {!reviewing && scope && source.kind !== "text" && (
            <fieldset
              className="grid gap-2 text-sm rounded-md border p-3"
              disabled={pending}
            >
              <legend className="px-1 font-medium flex items-center gap-1">
                保存する範囲
                <HelpTooltip label="ツールの照合方式">
                  記録ごとに「完全一致」「名前だけ」「一部の項目だけ」を選べます。一致する記録が複数ある場合は「完全一致
                  ＞ 一部の項目だけ ＞
                  名前だけ」の優先順（同じ優先度では対象ターン・記録順）で返します。
                </HelpTooltip>
              </legend>
              <details
                open={
                  scope.historyOptions.length > 0 &&
                  scope.historyOptions.length < 5
                }
              >
                <summary className="cursor-pointer">
                  前の会話（{selection.turns.length} /{" "}
                  {scope.historyOptions.length} ターン）
                </summary>
                {scope.historyOptions.map((turn) => (
                  <div key={turn.number} className="mt-2">
                    <label className="flex items-start gap-2">
                      <input
                        type="checkbox"
                        checked={selection.turns.includes(turn.number)}
                        onChange={() => toggle("turns", turn.number)}
                      />
                      <span className="break-words min-w-0">
                        {turn.number}. {turn.text}
                      </span>
                    </label>
                    {selection.turns.includes(turn.number) &&
                      turn.tools.map((tool) => {
                        const key = `history:${tool.number}`;
                        const checked = selection.tools.includes(tool.number);
                        const state = toolMatchState[key] ?? {
                          match: tool.match,
                          fieldsText: tool.matchFields.join(", "),
                        };
                        return (
                          <div
                            key={tool.number}
                            className="ml-6 mt-1 grid gap-1"
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <label className="flex items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggle("tools", tool.number)}
                                />
                                {tool.number}. {tool.name}
                              </label>
                              {checked && (
                                <select
                                  className="rounded-md border bg-background px-2 py-0.5 text-xs"
                                  aria-label={`前の会話のツール ${tool.number} の照合方式`}
                                  value={state.match}
                                  onChange={(e) =>
                                    updateToolMatch(key, {
                                      match: e.target.value as ToolMatchMode,
                                    })
                                  }
                                >
                                  {(
                                    Object.keys(
                                      MATCH_MODE_LABELS,
                                    ) as ToolMatchMode[]
                                  ).map((mode) => (
                                    <option key={mode} value={mode}>
                                      {MATCH_MODE_LABELS[mode]}
                                    </option>
                                  ))}
                                </select>
                              )}
                            </div>
                            {checked && state.match === "fields" && (
                              <input
                                className="ml-5 rounded-md border bg-background px-2 py-1 font-mono text-xs"
                                aria-label={`前の会話のツール ${tool.number} の照合項目`}
                                placeholder={
                                  tool.inputKeys.length
                                    ? `項目名（例: ${tool.inputKeys.join(", ")}）`
                                    : "項目名をカンマ区切りで入力"
                                }
                                value={state.fieldsText}
                                onChange={(e) =>
                                  updateToolMatch(key, {
                                    fieldsText: e.target.value,
                                  })
                                }
                              />
                            )}
                          </div>
                        );
                      })}
                  </div>
                ))}
              </details>
              {scope.answerOptions.length > 0 && (
                <details open={scope.answerOptions.length < 5}>
                  <summary className="cursor-pointer">
                    対象の回答のツール結果（{selection.answerTools.length} /{" "}
                    {scope.answerOptions.length} 件）
                  </summary>
                  {scope.answerOptions.map((tool) => {
                    const key = `answer:${tool.number}`;
                    const checked = selection.answerTools.includes(tool.number);
                    const state = toolMatchState[key] ?? {
                      match: tool.match,
                      fieldsText: tool.matchFields.join(", "),
                    };
                    return (
                      <div key={tool.number} className="ml-3 mt-1 grid gap-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() =>
                                toggle("answerTools", tool.number)
                              }
                            />
                            {tool.number}. {tool.name}
                          </label>
                          {checked && (
                            <select
                              className="rounded-md border bg-background px-2 py-0.5 text-xs"
                              aria-label={`対象回答のツール ${tool.number} の照合方式`}
                              value={state.match}
                              onChange={(e) =>
                                updateToolMatch(key, {
                                  match: e.target.value as ToolMatchMode,
                                })
                              }
                            >
                              {(
                                Object.keys(
                                  MATCH_MODE_LABELS,
                                ) as ToolMatchMode[]
                              ).map((mode) => (
                                <option key={mode} value={mode}>
                                  {MATCH_MODE_LABELS[mode]}
                                </option>
                              ))}
                            </select>
                          )}
                        </div>
                        {checked && state.match === "fields" && (
                          <input
                            className="ml-5 rounded-md border bg-background px-2 py-1 font-mono text-xs"
                            aria-label={`対象回答のツール ${tool.number} の照合項目`}
                            placeholder={
                              tool.inputKeys.length
                                ? `項目名（例: ${tool.inputKeys.join(", ")}）`
                                : "項目名をカンマ区切りで入力"
                            }
                            value={state.fieldsText}
                            onChange={(e) =>
                              updateToolMatch(key, {
                                fieldsText: e.target.value,
                              })
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </details>
              )}
            </fieldset>
          )}
          {preview && !changed && (
            <div className="grid gap-2 text-sm">
              <p>
                置き換え前 {preview.characters.toLocaleString()} 文字 ・ 保存時{" "}
                {preview.savedCharacters.toLocaleString()} / 100,000 文字
              </p>
              {preview.truncated && (
                <p role="alert" className="text-destructive">
                  一部の範囲で候補の上限（200
                  件）に達しました。見落としがないか確認してください。
                </p>
              )}
              {preview.remaining.length > 0 ? (
                <div className="rounded-md border p-3 break-words">
                  <p>
                    置き換え後にも候補が残っています。保存すると以下の語が残ります。
                  </p>
                  {preview.remaining.map((row) => (
                    <Button
                      key={row.original}
                      type="button"
                      disabled={pending}
                      size="sm"
                      variant="outline"
                      className="m-1 h-auto whitespace-normal max-w-full"
                      onClick={() =>
                        setRows((old) => [
                          ...old,
                          { ...row, key: crypto.randomUUID() },
                        ])
                      }
                    >
                      ＋ {row.original}
                    </Button>
                  ))}
                </div>
              ) : (
                <p>置き換え後の再検査で追加の候補はありません。</p>
              )}
            </div>
          )}
          {reviewing && (
            <section aria-label="置き換え候補" className="grid gap-2">
              <p className="text-muted-foreground text-sm">
                会話・ツールの入出力・評価基準に含まれる情報を確認し、必要な語をダミーに置き換えて保存します。
              </p>
              {source.kind === "case" && (
                <p className="text-sm">過去の実行記録は変更されません。</p>
              )}
              {rows.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  置き換え候補はありません。
                </p>
              ) : (
                <table className="w-full table-fixed text-left text-sm">
                  <thead>
                    <tr>
                      <th scope="col">元の語</th>
                      <th scope="col">ダミー</th>
                      <th scope="col" className="w-10">
                        <span className="sr-only">操作</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(({ key, original, dummy }, index) => (
                      <tr key={key}>
                        <td className="py-1 pr-2">
                          <input
                            aria-label={`元の語 ${index + 1}`}
                            className="w-full rounded-md border bg-background px-2 py-1.5"
                            required
                            maxLength={4096}
                            value={original}
                            onChange={(event) =>
                              updateRow(key, { original: event.target.value })
                            }
                          />
                        </td>
                        <td className="py-1 pr-2">
                          <input
                            aria-label={`ダミー ${index + 1}`}
                            className="w-full rounded-md border bg-background px-2 py-1.5"
                            required
                            maxLength={4096}
                            value={dummy}
                            onChange={(event) =>
                              updateRow(key, { dummy: event.target.value })
                            }
                          />
                        </td>
                        <td>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label={`置き換え ${index + 1} を外す`}
                            onClick={() =>
                              setRows((current) =>
                                current.filter((row) => row.key !== key),
                              )
                            }
                          >
                            <Trash2 className="size-4" />
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="justify-self-start"
                onClick={() =>
                  setRows((current) => [
                    ...current,
                    { key: crypto.randomUUID(), original: "", dummy: "" },
                  ])
                }
              >
                <Plus className="size-4" /> 置き換えを追加
              </Button>
            </section>
          )}
        </fieldset>
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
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
          {reviewing && (
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => {
                setPreview(undefined);
                setError(undefined);
              }}
            >
              戻る
            </Button>
          )}
          <Button
            type="submit"
            disabled={
              proposal?.ids.length === 0 ||
              !scope ||
              pending ||
              name.trim() === "" ||
              expected.trim() === ""
            }
          >
            {changed
              ? "置き換え後を再確認"
              : reviewing
                ? pending
                  ? "保存中…"
                  : preview?.remaining.length || preview?.truncated
                    ? "残りを確認して保存"
                    : proposal
                      ? "承認して保存"
                      : "保存"
                : pending
                  ? "候補を確認中…"
                  : "置き換え候補を確認"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
};

export const EvaluationCaseList = ({
  onOpenSource,
  setsApi,
  api,
  environments,
  environmentId,
  setId,
  results,
  review,
  showProposals,
  initialBatch,
  evaluatorId,
  openEvaluators,
  sidebarOpen,
  toggleSidebar,
  onChange,
  batchesApi,
  onClose,
}: {
  api: EvaluationApi;
  onOpenSource: (chatId: string, answerId: string) => void;
  setsApi: ApiClient["evaluationSets"];
  environments: readonly EnvironmentDto[];
  environmentId: string | null;
  setId: string;
  results: boolean;
  review: boolean;
  showProposals: boolean;
  initialBatch: string;
  evaluatorId: string | undefined;
  openEvaluators: (environmentId: string | null, id?: string) => void;
  sidebarOpen: boolean;
  toggleSidebar: () => void;
  onChange: (
    env: string | null,
    set: string,
    results?: boolean,
    review?: boolean,
    initialBatch?: string,
  ) => void;
  batchesApi: ApiClient["evaluationBatches"];
  onClose: () => void;
}) => {
  const setSetId = (id: string) => onChange(environmentId, id);
  const [query, setQuery] = useState("");
  const [showAll, setShowAll] = useState(false);
  const [failFilter, setFailFilter] = useState(false);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [trialId, setTrialId] = useState<string>();
  const [batchId, setBatchId] = useState<string>();

  const [items, setItems] = useState<EvaluationCase[]>();
  const [target, setTarget] = useState<EvaluationCase>();
  const [deleting, setDeleting] = useState(false);
  const [creating, setCreating] = useState<"choose" | EditorInput["source"]>();
  const [editing, setEditing] = useState<EvaluationCase>();
  const [error, setError] = useState<string>();
  const [openedId, setOpenedId] = useState<string>();
  const opened = items?.find((item) => item.id === openedId);
  const [evaluators, setEvaluators] = useState<Evaluator[]>([]);
  const [sets, setSets] = useState<EvaluationSet[]>();
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const toggle = (visible: boolean) =>
    onChange(environmentId, setId, false, true, visible ? "proposals" : "");
  const [status, filter] = useState("pending");
  const [revision, refresh] = useState(0);
  const scoped = proposals.filter(
    (p) =>
      p.environmentId === environmentId &&
      (!setId || p.suggestion.setIds.includes(setId)),
  );
  const count = scoped.filter((p) => p.status === "pending").length;
  const filtered = scoped.filter((p) => p.status === status);

  const [action, setAction] = useState<SetAction>();
  const current = sets?.find((set) => set.id === setId);
  const visible = current
    ? items?.filter((item) => current.caseIds.includes(item.id))
    : items;
  const [batchCount, setBatchCount] = useState("3");
  const [batchStarting, setBatchStarting] = useState(false);
  const [batchOutcome, setBatchOutcome] = useState<string>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: 承認・却下後とレビューへの切り替え時に再取得する
  useEffect(() => {
    if (creating || editing !== undefined || action !== undefined) return;
    let active = true;
    setItems(undefined);
    setError(undefined);
    setSets(undefined);
    void Promise.all([
      api.list({ environmentId }),
      setsApi.list({ environmentId }),
      api.evaluators({ environmentId }),
      api.proposals({ environmentId }),
    ]).then(
      ([list, groups, values, suggestions]) => {
        if (active) {
          setItems(list);
          setSets(groups);
          setEvaluators(values);
          setProposals(suggestions.rows);
        }
      },
      (cause) => {
        if (active) setError(errorMessage(cause));
      },
    );
    return () => {
      active = false;
    };
  }, [
    api,
    setsApi,
    creating,
    action,
    editing,
    environmentId,
    revision,
    review,
  ]);

  useEffect(() => {
    if (batchStarting || !items) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await batchesApi.list({ environmentId });
        if (!active) return;
        setBatches(next);
        timer = setTimeout(
          poll,
          next.some((b) => b.status === "running") ? 1000 : 10000,
        );
      } catch (e) {
        if (active) setError(errorMessage(e));
      }
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [batchesApi, environmentId, batchStarting, items]);
  const [failedOnly, setFailedOnly] = useState(false);
  const [failed, setFailed] = useState<string[]>([]);
  useEffect(() => {
    let active = true;
    setFailedOnly(false);
    setFailed([]);
    const refresh = () => {
      if (setId && !opened && !batchStarting)
        void setsApi.failed({ id: setId }).then(
          (ids) => {
            if (active) setFailed(ids);
          },
          (cause) => {
            if (active) setError(errorMessage(cause));
          },
        );
    };
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [setId, setsApi, opened, batchStarting]);
  const judgeCount =
    1 +
    evaluators.filter(
      (e) =>
        e.config.enabled &&
        e.config.rule.kind === "judge" &&
        current?.plan.evaluatorIds?.includes(e.id),
    ).length;
  const planned =
    (visible?.filter(
      (item) =>
        supportsEvaluationReplay(item.agent) &&
        (!current || !failedOnly || failed.includes(item.id)),
    ).length ?? 0) *
    (current?.defaultRepeat ?? Number(batchCount)) *
    Math.max(1, current?.plan.candidates.length ?? 0);
  const runBatch = async () => {
    setBatchStarting(true);
    setBatchOutcome(undefined);
    setError(undefined);
    try {
      const { started, busy, unsupported } = current
        ? await setsApi.run({ id: current.id, failedOnly })
        : await api.runAll({
            environmentId,
            count: Number(batchCount),
          });
      setBatchOutcome(
        [
          `${started} 件の再実行を受け付けました。`,
          busy > 0 ? `${busy} 件は実行中です。` : "",
          unsupported > 0
            ? `${unsupported} 件は再実行に未対応の AI の会話です。`
            : "",
        ]
          .filter(Boolean)
          .join(" "),
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBatchStarting(false);
    }
  };

  if (action)
    return (
      <EvaluationSetEditor
        action={action}
        evaluators={evaluators}
        api={setsApi}
        current={current}
        items={items ?? []}
        environmentId={environmentId}
        onClose={() => setAction(undefined)}
        onSaved={(id) => {
          setSetId(id);
          setAction(undefined);
          setBatchOutcome(undefined);
        }}
      />
    );
  if (target) {
    const cancel = () => {
      if (!deleting) {
        setTarget(undefined);
        setError(undefined);
      }
    };
    const remove = async () => {
      setDeleting(true);
      setError(undefined);
      try {
        await api.delete({
          id: target.id,
          environmentId,
          revision: target.updatedAt.getTime(),
        });
        setSets((groups) =>
          groups?.map((group) => ({
            ...group,
            caseIds: group.caseIds.filter((id) => id !== target.id),
          })),
        );
        setItems((current) => current?.filter((item) => item.id !== target.id));
        setTarget(undefined);
        setBatchOutcome(undefined);
      } catch (cause) {
        setError(errorMessage(cause));
      } finally {
        setDeleting(false);
      }
    };
    return (
      <Dialog
        open
        title="評価ケースを削除しますか？"
        onOpenChange={(open) => {
          if (!open) cancel();
        }}
      >
        <p className="break-words text-sm">
          「{target.name}
          」とその実行記録をすべて削除します。Claude Code
          側の履歴は残ります。この操作は取り消せません。
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button variant="outline" disabled={deleting} onClick={cancel}>
            キャンセル
          </Button>
          <Button variant="destructive" disabled={deleting} onClick={remove}>
            {deleting ? "削除中…" : "削除する"}
          </Button>
        </div>
      </Dialog>
    );
  }

  if (creating === "choose")
    return (
      <EvaluationSourcePicker
        api={api}
        environmentId={environmentId}
        choose={setCreating}
        close={() => setCreating(undefined)}
      />
    );
  if (creating)
    return (
      <EvaluationCaseEditor
        api={api}
        source={creating}
        onClose={() => setCreating(undefined)}
        onSaved={() => {
          setCreating(undefined);
          setShowAll(true);
          setSetId("");
          setBatchOutcome(undefined);
        }}
      />
    );
  if (editing !== undefined) {
    return (
      <EvaluationCaseEditor
        api={api}
        source={{ kind: "case", id: editing.id }}
        initialName={editing.name}
        initialExpected={editing.expected}
        initialTools={editing.requiredTools ?? []}
        onClose={() => setEditing(undefined)}
        onSaved={() => setEditing(undefined)}
      />
    );
  }

  const showCases = current || showAll || sets?.length === 0;
  const matchingSets = sets?.filter((group) => {
    if (!group.name.toLowerCase().includes(query.trim().toLowerCase()))
      return false;
    if (!failFilter) return true;
    const last = batches.find((batch) => batch.setId === group.id);
    return last && failedBatch(last);
  });
  const title =
    evaluatorId !== undefined
      ? "評価器"
      : review
        ? "レビュー"
        : results
          ? "実行結果"
          : "評価セット";
  const missing = setId !== "" && !current;
  return (
    <main
      aria-label={title}
      className="flex flex-col min-w-0 flex-1 bg-background"
    >
      <header className="flex flex-wrap items-center gap-2 border-b p-2">
        <Button
          size="icon"
          variant="ghost"
          aria-expanded={sidebarOpen}
          aria-label={sidebarOpen ? "サイドバーを閉じる" : "サイドバーを開く"}
          onClick={toggleSidebar}
        >
          <PanelLeft />
        </Button>
        <h1 className="font-semibold mr-auto">{title}</h1>
        {setId && (
          <Button size="sm" variant="ghost" onClick={() => setSetId("")}>
            セット一覧に戻る
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={onClose}>
          閉じる
        </Button>
      </header>
      <div
        className={
          opened
            ? "grid flex-1 min-h-0 overflow-auto md:grid-cols-[minmax(0,1.3fr)_minmax(310px,1fr)]"
            : "flex-1 min-h-0 overflow-auto"
        }
      >
        <div className="mx-auto w-full max-w-5xl space-y-4 p-4 md:overflow-auto">
          <div className="flex flex-wrap gap-3 items-end">
            <label className="grid gap-1.5 text-sm">
              環境
              <select
                className="rounded-md border bg-background px-3 py-2"
                value={environmentId ?? ""}
                disabled={batchStarting}
                onChange={(event) => {
                  if (evaluatorId !== undefined)
                    openEvaluators(event.target.value || null);
                  else
                    onChange(
                      event.target.value || null,
                      "",
                      results,
                      review,
                      showProposals ? "proposals" : "",
                    );
                }}
              >
                <option value="">環境未設定</option>
                {environments.map((environment) => (
                  <option key={environment.id} value={environment.id}>
                    {environment.name}
                  </option>
                ))}
              </select>
            </label>
            {evaluatorId !== undefined ? null : results || review ? (
              <>
                <label className="grid gap-1.5 text-sm">
                  評価セット
                  <select
                    className="rounded-md border bg-background px-3 py-2 max-w-64"
                    value={setId}
                    onChange={(e) =>
                      onChange(
                        environmentId,
                        e.target.value,
                        results,
                        review,
                        showProposals ? "proposals" : "",
                      )
                    }
                  >
                    <option value="">すべてのセット</option>
                    {sets?.map((set) => (
                      <option key={set.id} value={set.id}>
                        {set.name}
                      </option>
                    ))}
                  </select>
                </label>
                {current && (
                  <Button variant="outline" onClick={() => setSetId(setId)}>
                    セット詳細に戻る
                  </Button>
                )}
              </>
            ) : (
              <>
                {!setId && (
                  <>
                    <Button onClick={() => setAction("create")}>
                      セットを作成
                    </Button>
                    <EvaluationBundleImport
                      key={environmentId ?? ""}
                      api={setsApi}
                      environmentId={environmentId}
                      environmentName={
                        environments.find((env) => env.id === environmentId)
                          ?.name ?? "環境未設定"
                      }
                      disabled={batchStarting}
                      onImported={(id) => {
                        refresh((value) => value + 1);
                        setSetId(id);
                      }}
                    />
                  </>
                )}
                <Button
                  variant="outline"
                  disabled={batchStarting}
                  onClick={() => onChange(environmentId, setId, true)}
                >
                  実行結果を開く
                </Button>
              </>
            )}
          </div>
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          {evaluatorId !== undefined ? (
            <Evaluators
              api={api}
              values={evaluators}
              environmentId={environmentId}
              sets={sets ?? []}
              change={setEvaluators}
              initialId={evaluatorId}
            />
          ) : missing ? (
            <p>{sets ? "評価セットが見つかりません。" : "読み込み中…"}</p>
          ) : review ? (
            <>
              <div className="flex gap-2">
                <Button
                  variant={showProposals ? "outline" : "default"}
                  onClick={() => toggle(false)}
                >
                  実行結果のレビュー
                </Button>
                <Button
                  variant={showProposals ? "default" : "outline"}
                  onClick={() => toggle(true)}
                >
                  ケース追加候補（{count}）
                </Button>
              </div>
              {showProposals ? (
                <div className="grid gap-3">
                  <select
                    aria-label="候補の状態"
                    className="w-fit rounded-md border bg-background p-2"
                    value={status}
                    onChange={(e) => filter(e.target.value)}
                  >
                    <option value="pending">未確認</option>
                    <option value="approved">承認済み</option>
                    <option value="rejected">却下済み</option>
                  </select>
                  {filtered.map((row) => (
                    <ProposalCard
                      key={row.answerId}
                      row={row}
                      onOpenSource={onOpenSource}
                      api={api}
                      sets={sets ?? []}
                      refresh={() => refresh((n) => n + 1)}
                    />
                  ))}
                  {!filtered.length && <p>該当する候補はありません。</p>}
                </div>
              ) : (
                <ReviewQueue
                  environmentId={environmentId}
                  api={api}
                  batches={batches}
                  setId={setId}
                  items={items ?? []}
                  openSet={setSetId}
                  selected={trialId}
                  openResult={(batch) =>
                    onChange(
                      environmentId,
                      batch.setId ?? "",
                      true,
                      false,
                      batch.id,
                    )
                  }
                  open={(id, batch, trial) => {
                    setOpenedId(id);
                    setBatchId(batch);
                    setTrialId(trial);
                  }}
                />
              )}
            </>
          ) : results ? (
            <EvaluationHistory
              initialBatch={initialBatch}
              sets={sets ?? []}
              openSet={setSetId}
              api={batchesApi}
              batches={batches.filter((b) => !setId || b.setId === setId)}
              items={items ?? []}
              open={(id, batch) => {
                setOpenedId(id);
                setBatchId(batch);
              }}
            />
          ) : (
            <>
              {!setId && (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="search"
                      aria-label="セット名で検索"
                      placeholder="セット名で検索"
                      className="rounded-md border p-2 text-sm"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={failFilter}
                        onChange={(e) => setFailFilter(e.target.checked)}
                      />
                      前回に不合格あり
                    </label>
                  </div>
                  <nav aria-label="評価セット" className="grid gap-1">
                    {matchingSets?.map((g) => (
                      <button
                        key={g.id}
                        type="button"
                        disabled={batchStarting}
                        className="rounded-md border px-3 py-3 text-left text-sm hover:bg-muted flex items-center justify-between gap-3"
                        onClick={() => setSetId(g.id)}
                      >
                        <span className="truncate font-medium">{g.name}</span>
                        <span className="text-muted-foreground">
                          {g.caseIds.length} 件
                        </span>
                      </button>
                    ))}
                  </nav>
                  {matchingSets?.length === 0 && (
                    <p className="text-muted-foreground text-sm">
                      {sets?.length
                        ? "条件に一致する評価セットはありません。"
                        : "評価セットはまだありません。"}
                    </p>
                  )}
                </>
              )}
              {current && (
                <Button
                  variant="outline"
                  onClick={() => {
                    toggle(true);
                  }}
                >
                  ケース追加候補（未確認 {count} 件）
                </Button>
              )}
              <div className="flex items-center gap-2 border-t pt-3">
                <h2 className="font-semibold break-all mr-auto">
                  {current ? (
                    current.name
                  ) : sets?.length ? (
                    <Button
                      variant="outline"
                      disabled={batchStarting}
                      aria-expanded={showAll}
                      onClick={() => {
                        setShowAll(!showAll);
                        setOpenedId(undefined);
                      }}
                    >
                      すべてのケース（{items?.length} 件）
                      {showAll ? "を閉じる" : "を表示"}
                    </Button>
                  ) : (
                    "すべてのケース"
                  )}
                </h2>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={batchStarting}
                  onClick={() => setCreating("choose")}
                >
                  <FlaskConical />
                  ケースを作成
                </Button>
              </div>
              {showCases && (
                <>
                  <div className="grid gap-2">
                    {current && (
                      <>
                        {current.description && (
                          <p className="break-words whitespace-pre-wrap text-sm text-muted-foreground">
                            {current.description}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-2">
                          <EvaluationBundleExport
                            key={current.id}
                            api={setsApi}
                            id={current.id}
                            environmentId={environmentId}
                            disabled={batchStarting}
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              batchStarting ||
                              !items?.some(
                                (item) => !current.caseIds.includes(item.id),
                              )
                            }
                            onClick={() => setAction("add")}
                          >
                            セットに追加
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={batchStarting || !visible?.length}
                            onClick={() => setAction("remove")}
                          >
                            セットから外す
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={batchStarting}
                            onClick={() => setAction("edit")}
                          >
                            セットを編集
                          </Button>
                          <Button
                            variant="ghost"
                            className="text-destructive"
                            size="sm"
                            disabled={batchStarting}
                            onClick={() => setAction("delete")}
                          >
                            セットを削除
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                  {visible?.some(({ agent }) =>
                    supportsEvaluationReplay(agent),
                  ) && (
                    <>
                      {current && (
                        <label className="flex gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={failedOnly}
                            disabled={batchStarting || !failed.length}
                            onChange={(e) => setFailedOnly(e.target.checked)}
                          />
                          前回の不合格・エラーのみ（
                          {
                            visible.filter((item) => failed.includes(item.id))
                              .length
                          }{" "}
                          件）
                        </label>
                      )}
                      <p className="text-muted-foreground text-sm">
                        {(current?.plan.candidates.length
                          ? current.plan.candidates
                          : visible
                        ).some((i) => i.agent === "claude-code") && (
                          <>
                            Claude Code にも試行の履歴が残ります。
                            <br />
                          </>
                        )}
                        AI 呼び出し予定　回答 {planned} 回・採点{" "}
                        {planned * judgeCount} 回
                      </p>
                      <form
                        className="flex items-end gap-2"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void runBatch();
                        }}
                      >
                        {current ? (
                          <p className="self-center flex-1 text-sm break-words">
                            採点 {current.judgeAgent} / {current.judgeModel} ・
                            各 {current.defaultRepeat} 回
                          </p>
                        ) : (
                          <label className="grid gap-1 text-sm">
                            ケースごとの回数
                            <input
                              type="number"
                              min={1}
                              max={10}
                              required
                              className="w-24 rounded-md border bg-background px-2 py-1.5"
                              value={batchCount}
                              onChange={(event) =>
                                setBatchCount(event.target.value)
                              }
                            />
                          </label>
                        )}
                        <Button
                          type="submit"
                          variant="outline"
                          disabled={batchStarting || !planned}
                        >
                          まとめて再実行
                        </Button>
                      </form>
                    </>
                  )}
                  {batchOutcome !== undefined && (
                    <p role="status" className="text-muted-foreground text-sm">
                      {batchOutcome}
                    </p>
                  )}
                  <h2 className="font-medium text-sm">ケース一覧</h2>
                  {items === undefined && error === undefined ? (
                    <p role="status" className="text-muted-foreground text-sm">
                      読み込み中…
                    </p>
                  ) : visible?.length === 0 ? (
                    <p className="text-muted-foreground text-sm">
                      {current
                        ? "このセットに評価ケースはありません。"
                        : "この環境に評価ケースはありません。"}
                    </p>
                  ) : (
                    <ul
                      aria-label="ケース一覧"
                      className="divide-y rounded-md border overflow-hidden"
                    >
                      {visible?.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center gap-1 pr-1 hover:bg-muted/60 has-aria-pressed:bg-accent"
                        >
                          <button
                            type="button"
                            aria-pressed={openedId === item.id}
                            title={item.name}
                            className="flex min-w-0 flex-1 items-center gap-2 px-2 py-2 text-left text-sm focus-visible:outline-offset-[-2px]"
                            onClick={() => {
                              setOpenedId(item.id);
                              setBatchId(undefined);
                            }}
                          >
                            <span className="truncate font-medium">
                              {item.name}
                            </span>
                            {item.manual === 1 && (
                              <span className="shrink-0 rounded bg-muted px-1.5 text-xs">
                                手入力あり
                              </span>
                            )}
                          </button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => setEditing(item)}
                          >
                            編集
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-destructive"
                            aria-label="評価ケースを削除"
                            aria-description={item.name}
                            disabled={batchStarting}
                            onClick={() => {
                              setError(undefined);
                              setTarget(item);
                            }}
                          >
                            <Trash2 />
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </>
              )}
            </>
          )}
        </div>
        {opened && (
          <div className="p-4 border-l md:overflow-auto">
            <EvaluationRunDetails
              onEdit={() => setEditing(opened)}
              evaluators={evaluators}
              editEvaluator={(id) => openEvaluators(environmentId, id)}
              trialId={trialId}
              key={opened.id + (batchId ?? "") + (trialId ?? "")}
              batchId={batchId}
              onOpenSource={onOpenSource}
              api={api}
              item={opened}
              onClose={() => {
                setOpenedId(undefined);
                setTrialId(undefined);
              }}
            />
          </div>
        )}
      </div>
    </main>
  );
};

type Proposal = Awaited<ReturnType<EvaluationApi["proposals"]>>["rows"][number];
function ProposalCard({
  onOpenSource,
  api,
  row,
  sets,
  refresh,
}: {
  api: EvaluationApi;
  row: Proposal;
  onOpenSource?: (chatId: string, answerId: string) => void;
  sets: EvaluationSet[];
  refresh: () => void;
}) {
  const [editing, edit] = useState(false);
  const [error, setError] = useState("");
  const { suggestion: s, chatId, answerId, environmentId, status } = row;
  const [ids, setIds] = useState(
    s.setIds.filter((id) => sets.some((set) => set.id === id)),
  );
  return (
    <article className="grid gap-2 rounded-lg border bg-background p-3 text-sm break-words">
      <div className="flex flex-wrap items-center gap-2">
        <strong>{s.name}</strong>
        <span className="text-xs text-muted-foreground">
          {s.updateId ? "合格基準の更新候補" : "新規候補"} ・{" "}
          {sets
            .filter((set) => s.setIds.includes(set.id))
            .map((set) => set.name)
            .join("、")}
        </span>
        <a
          className="ml-auto underline"
          href={pathForChat(chatId)}
          onClick={(event) => {
            if (
              onOpenSource &&
              !event.metaKey &&
              !event.ctrlKey &&
              !event.shiftKey
            ) {
              event.preventDefault();
              onOpenSource(chatId, answerId);
            }
          }}
          target="_blank"
          rel="noreferrer"
        >
          元の会話
        </a>
      </div>
      <p>{s.reason}</p>
      <p className="text-muted-foreground">合格基準案　{s.expected}</p>
      {status === "pending" && (
        <>
          {s.updateId && (
            <p>既存ケースは変更せず、別のケースとして登録します。</p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" onClick={() => edit(true)}>
              評価ケースに追加する
            </Button>
            <Button
              size="sm"
              variant="outline"
              onClick={async () => {
                try {
                  await api.rejectProposal({ answerId });
                  refresh();
                } catch (e) {
                  setError(errorMessage(e));
                }
              }}
            >
              却下
            </Button>
          </div>
          {editing && (
            <EvaluationCaseEditor
              api={api}
              source={{ kind: "answer", chatId, answerId, environmentId }}
              initialName={s.name}
              initialExpected={s.expected}
              proposal={{ sets, ids, setIds }}
              onClose={() => edit(false)}
              onSaved={() => {
                edit(false);
                refresh();
              }}
            />
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </article>
  );
}

export function ThreadProposals({
  api,
  chatId,
  environmentId,
  last,
}: {
  api: ApiClient;
  chatId: string;
  environmentId: string | null;
  last: string | undefined;
}) {
  const [entries, setEntries] = useState<Proposal[]>([]);
  const [sets, setSets] = useState<EvaluationSet[]>([]);
  useEffect(() => {
    if (!last) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async (attempt: number) => {
      try {
        const { rows, enabled } = await api.evaluationCases.proposals({
          environmentId,
          chatId,
        });
        if (!active) return;
        if (rows.length) {
          const options = await api.evaluationSets.list({ environmentId });
          if (!active) return;
          setSets(options);
        }
        setEntries(rows);
        if (!enabled) return;
      } catch {
        /* レビュー画面からも確認できる */
      }
      if (active && attempt < 5)
        timer = setTimeout(() => void load(attempt + 1), 2000 * 2 ** attempt);
    };
    void load(0);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, chatId, last, environmentId]);
  return entries.length ? (
    <section
      aria-label="評価ケースの推奨アクション"
      className="max-h-48 overflow-y-auto"
    >
      {entries.map((row) => (
        <ProposalCard
          key={row.answerId}
          api={api.evaluationCases}
          row={row}
          sets={sets}
          refresh={() =>
            setEntries((old) => old.filter((p) => p.answerId !== row.answerId))
          }
        />
      ))}
    </section>
  ) : null;
}
