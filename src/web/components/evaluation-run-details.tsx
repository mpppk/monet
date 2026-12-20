import { useEffect, useState } from "react";
import { supportsEvaluationReplay } from "../../chat/evaluation-agents.ts";
import type { Evaluator } from "../../chat/evaluator-config.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { TrialGrades } from "./evaluators.tsx";
import { Button } from "./ui/button.tsx";

type EvaluationApi = ApiClient["evaluationCases"];
type History = Awaited<ReturnType<EvaluationApi["runs"]>>;
type Case = Awaited<ReturnType<EvaluationApi["list"]>>[number];

export const EvaluationRunDetails = ({
  batchId,
  trialId,
  onOpenSource,
  api,
  item,
  onEdit,
  evaluators,
  editEvaluator,
  onClose,
}: {
  batchId?: string | undefined;
  trialId?: string | undefined;
  onOpenSource: (chatId: string, answerId: string) => void;
  api: EvaluationApi;
  item: Case;
  onEdit: () => void;
  evaluators: Evaluator[];
  editEvaluator: (id: string) => void;
  onClose: () => void;
}) => {
  const [flagged, setFlagged] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState<string>();
  const [count, setCount] = useState("3");
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<string>();
  const running =
    history?.runs.some(({ status }) => status === "running") ?? false;

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const result = await api.runs({ id: item.id });
        if (!active) return;
        setHistory(result);
        if (
          result.runs.some(({ status }) => status === "running") ||
          (started !== undefined &&
            !result.runs.some(({ id }) => id === started))
        ) {
          timer = setTimeout(() => {
            void poll();
          }, 1_000);
        }
      } catch (cause) {
        if (active)
          setError(
            cause instanceof Error
              ? cause.message
              : "実行履歴を取得できませんでした。",
          );
      }
    };
    void poll();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, item.id, started]);

  const start = async () => {
    setStarting(true);
    setError(undefined);
    try {
      setStarted((await api.run({ id: item.id, count: Number(count) })).id);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "再実行を始められませんでした。",
      );
    } finally {
      setStarting(false);
    }
  };

  const waiting =
    started !== undefined && !history?.runs.some(({ id }) => id === started);
  const busy = starting || running || waiting;
  return (
    <section aria-label={item.name} className="grid gap-3 break-words">
      <h2 className="font-semibold">{item.name}</h2>
      <p className="text-xs text-muted-foreground">
        {item.agent} / {history?.model}
      </p>
      <div>
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-medium">合格基準</h3>
          <Button size="sm" variant="ghost" onClick={onEdit}>
            合格基準を編集
          </Button>
        </div>
        <p className="whitespace-pre-wrap text-muted-foreground text-sm">
          {item.expected}
        </p>
      </div>
      {history?.source === null ? (
        <p className="text-sm text-muted-foreground">
          元のスレッドまたは回答は削除されています。
        </p>
      ) : (
        history?.source && (
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={() => {
              const source = history.source;
              if (source) onOpenSource(source.chatId, source.answerId);
            }}
          >
            元の回答を開く
          </Button>
        )
      )}
      {history !== undefined && (
        <details open={!!trialId} className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer">保存した質問と回答</summary>
          {history.prior.length > 0 && (
            <>
              <p className="mt-2 font-medium">前の会話</p>
              <pre className="whitespace-pre-wrap break-all">
                {history.prior
                  .map(
                    (m) =>
                      m.role +
                      " ・ " +
                      m.text +
                      (m.tools.length
                        ? "\n" + JSON.stringify(m.tools, null, 2)
                        : ""),
                  )
                  .join("\n")}
              </pre>
            </>
          )}
          {history.questionTools.length > 0 && (
            <>
              <p className="mt-2 font-medium">ツールの結果</p>
              <pre className="whitespace-pre-wrap break-all">
                {JSON.stringify(history.questionTools, null, 2)}
              </pre>
            </>
          )}
          <p className="mt-2 font-medium">質問</p>
          <p className="break-words whitespace-pre-wrap">{history.question}</p>
          <p className="mt-2 font-medium">修正前の回答</p>
          <p className="break-words whitespace-pre-wrap">
            {history.originalAnswer || "なし（期待値で採点）"}
          </p>
        </details>
      )}
      {history?.originalConditions != null && (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer">回答時の条件</summary>
          <p className="mt-2">
            コミット{" "}
            {history.originalConditions.gitCommit === null ? (
              "不明"
            ) : (
              <code title={history.originalConditions.gitCommit}>
                {history.originalConditions.gitCommit.slice(0, 12)}
              </code>
            )}
          </p>
          {history.originalConditions.task !== "" && (
            <p className="mt-2 break-words whitespace-pre-wrap">
              {history.originalConditions.task
                .split("\n<task-context>\n")
                .at(-1)
                ?.replace(/\n<\/task-context>$/, "")}
            </p>
          )}
        </details>
      )}
      {history !== undefined && history.references.length > 0 && (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer">参照資料</summary>
          <ul className="mt-2 grid gap-2">
            {history.references.map(({ title, excerpt }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 同名の資料も保存時の順序で表示する
              <li key={index}>
                <p className="break-words font-medium">{title}</p>
                {excerpt !== null && (
                  <p className="break-words whitespace-pre-wrap">{excerpt}</p>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {history !== undefined && history.tools.length > 0 && (
        <details className="rounded-md border p-3 text-sm">
          <summary className="cursor-pointer">記録されたツール</summary>
          <ul className="mt-2 grid gap-1">
            {history.tools.map((tool, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: 匿名化後に同名になる場合も保存時の順序で表示する
              <li key={index} className="break-words">
                {tool}
              </li>
            ))}
          </ul>
        </details>
      )}
      {item.agent === "claude-code" && (
        <p className="text-xs text-muted-foreground">
          再実行すると Claude Code にも試行の履歴が残ります。
        </p>
      )}
      {history === undefined ? null : supportsEvaluationReplay(item.agent) ? (
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void start();
          }}
        >
          <label className="grid gap-1 text-sm">
            再実行の回数
            <input
              type="number"
              min={1}
              max={10}
              required
              className="w-24 rounded-md border bg-background px-2 py-1.5"
              value={count}
              onChange={(event) => setCount(event.target.value)}
            />
          </label>
          <p className="text-muted-foreground text-xs self-center">
            回答 {Number(count)} 回・採点 {Number(count)} 回
          </p>
          <Button type="submit" disabled={busy}>
            {busy ? "再実行中…" : "再実行"}
          </Button>
        </form>
      ) : (
        <p className="text-muted-foreground text-sm">
          再実行は Claude Code、Codex、GitHub Copilot の会話に対応しています。
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      {history === undefined && error === undefined && (
        <p role="status" className="text-muted-foreground text-sm">
          読み込み中…
        </p>
      )}
      {history?.runs.length === 0 && (
        <p className="text-muted-foreground text-sm">実行履歴はありません。</p>
      )}
      {(history?.runs.length ?? 0) > 0 && (
        <ol aria-label="実行履歴" className="grid gap-2">
          {history?.runs
            .filter((run) => !batchId || started || run.batchId === batchId)
            .map((run) => {
              const passed = run.attempts.filter(
                (attempt) => "passed" in attempt && attempt.passed,
              ).length;
              const errors = run.attempts.filter(
                (attempt) => "error" in attempt,
              ).length;
              return (
                <li key={run.id} className="rounded-md border p-3 text-sm">
                  <div className="flex flex-wrap justify-between gap-2">
                    <time dateTime={run.createdAt.toISOString()}>
                      {run.createdAt.toLocaleString()}
                    </time>
                    <span role="status" className="font-medium">
                      {passed} / {run.requested} 件合格
                      {run.status === "running"
                        ? "（再実行中）"
                        : run.status === "interrupted"
                          ? "（中断）"
                          : ""}
                    </span>
                  </div>
                  <p className="text-muted-foreground">
                    コミット{" "}
                    {run.gitCommit === null ? (
                      "不明"
                    ) : (
                      <code title={run.gitCommit}>
                        {run.gitCommit.slice(0, 12)}
                      </code>
                    )}
                    {errors > 0 && ` ・ エラー ${errors} 件`}
                  </p>
                  <p className="text-muted-foreground">
                    採点 {run.judgeAgent} / {run.judgeModel}
                  </p>
                  {run.expected !== item.expected && (
                    <p className="mt-1 text-muted-foreground">
                      実行時の評価基準 {run.expected}
                    </p>
                  )}
                  {run.attempts.map((attempt, index) => {
                    if (trialId && attempt.id !== trialId && !started)
                      return null;
                    const trial = history.trialDetails.find(
                      (t) => t.id === attempt.id,
                    );
                    return (
                      <details
                        open={!!batchId}
                        key={attempt.id}
                        className="mt-2 border-t pt-2"
                      >
                        <summary className="cursor-pointer">
                          再実行 {index + 1} ・{" "}
                          {"error" in attempt
                            ? "エラー"
                            : attempt.passed
                              ? "合格"
                              : "不合格"}
                        </summary>
                        <p className="mt-2 break-words whitespace-pre-wrap">
                          {"error" in attempt ? (
                            attempt.error
                          ) : (
                            <>
                              {attempt.llmPassed !== undefined && (
                                <strong>
                                  LLM の採点{" "}
                                  {attempt.llmPassed ? "合格" : "不合格"} ・{" "}
                                </strong>
                              )}
                              {attempt.reason}
                            </>
                          )}
                        </p>
                        {"toolChecks" in attempt &&
                          attempt.toolChecks?.map((check, i) => (
                            <p
                              // biome-ignore lint/suspicious/noArrayIndexKey: 保存済みの試行は条件の順序が変わらない
                              key={`${check.name}-${i}`}
                              className="mt-1 break-all"
                            >
                              必須条件 {i + 1} ・{" "}
                              {check.passed ? "合格" : "不合格"} ・{" "}
                              <code>
                                {check.name}
                                {check.match === "name"
                                  ? "（名前だけ）"
                                  : check.match === "fields"
                                    ? ` ${JSON.stringify(check.input)}（項目: ${check.matchFields?.join(", ") ?? ""}）`
                                    : ` ${JSON.stringify(check.input)}`}
                              </code>{" "}
                              ・ {check.reason}
                            </p>
                          ))}
                        {attempt.answer !== "" && (
                          <>
                            <p className="mt-2 font-medium">回答</p>
                            <p className="break-words whitespace-pre-wrap">
                              {attempt.answer}
                            </p>
                          </>
                        )}
                        {trial && attempt.answer && (
                          <TrialGrades
                            api={api}
                            caseId={item.id}
                            attemptId={trial.id}
                            grades={trial.grades}
                            evaluators={evaluators}
                            edit={editEvaluator}
                          />
                        )}
                        {trial && !trialId && (
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={trial.flagged || flagged.has(trial.id)}
                            onClick={async () => {
                              try {
                                await api.flag({ attemptId: trial.id });
                                setFlagged((old) => new Set(old).add(trial.id));
                              } catch {
                                setError("レビューに登録できませんでした。");
                              }
                            }}
                          >
                            {trial.flagged || flagged.has(trial.id)
                              ? "レビューに登録済み"
                              : "レビューに登録"}
                          </Button>
                        )}
                        {trial && (
                          <>
                            <p className="my-2 text-xs text-muted-foreground">
                              {trial.agent} / {trial.model} ・ 所要時間{" "}
                              {trial.durationMs == null
                                ? "未取得"
                                : trial.durationMs + " ms"}{" "}
                              ・ 回答費用{" "}
                              {trial.usage?.costUsd == null
                                ? "未取得"
                                : "$" + trial.usage.costUsd}
                            </p>
                            <p>ツール呼び出し {trial.toolCalls.length} 件</p>
                            {trial.toolCalls.length > 0 && (
                              <pre className="whitespace-pre-wrap break-all bg-muted text-xs rounded-md p-2">
                                {JSON.stringify(trial.toolCalls, null, 2)}
                              </pre>
                            )}
                          </>
                        )}
                        {trial && (
                          <TrialChat trial={trial} api={api} caseId={item.id} />
                        )}
                      </details>
                    );
                  })}
                </li>
              );
            })}
        </ol>
      )}
      <Button
        type="button"
        variant="outline"
        className="justify-self-end"
        onClick={onClose}
      >
        一覧に戻る
      </Button>
    </section>
  );
};

function TrialChat({
  trial,
  caseId,
  api,
}: {
  trial: History["trialDetails"][number];
  caseId: string;
  api: EvaluationApi;
}) {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [turns, setTurns] = useState(trial.followups);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  if (trial.agent !== "claude-code")
    return (
      <p className="mt-2 text-muted-foreground">
        この AI の試行には、まだ質問できません。
      </p>
    );
  if (!trial.canResume)
    return (
      <p className="mt-2 text-muted-foreground">
        この試行には再開できるセッションがありません。
      </p>
    );
  const send = async () => {
    if (pending || !question.trim()) return;
    setError(undefined);
    setPending(true);
    try {
      setTurns(await api.ask({ caseId, attemptId: trial.id, question }));
      setQuestion("");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "質問を送れませんでした。",
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <section
      aria-label="試行への質問"
      className="mt-3 grid gap-3 rounded border p-3"
    >
      <Button
        size="sm"
        variant="outline"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {open ? "質問を閉じる" : "この試行に質問"}
      </Button>
      {open && (
        <>
          <p className="text-xs text-muted-foreground">
            記録した結果と作業ディレクトリの読み取りだけを許可します。質問と回答はこの試行と
            Claude Code の履歴に残ります。
          </p>
          {turns.map((turn, index) => (
            <div
              className="grid gap-2 whitespace-pre-wrap break-words"
              // biome-ignore lint/suspicious/noArrayIndexKey: 保存順で追記する会話
              key={index}
            >
              <p className="ml-4 rounded-md bg-muted p-2">{turn.question}</p>
              <p>{turn.answer}</p>
            </div>
          ))}
          <form
            className="grid gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <textarea
              autoComplete="off"
              rows={3}
              className="rounded-md border p-2"
              aria-label="試行について質問"
              placeholder="どの手順を参考にしましたか？"
              value={question}
              disabled={pending}
              maxLength={10000}
              onChange={(e) => setQuestion(e.target.value)}
            />
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <Button
              size="sm"
              type="submit"
              disabled={!question.trim() || pending}
            >
              {pending ? "回答を待っています…" : "質問を送信"}
            </Button>
          </form>
        </>
      )}
    </section>
  );
}
