import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { DatabaseError } from "../db/chat-repository.ts";
import type { EvaluationRunRepository } from "../db/evaluation-run-repository.ts";
import type {
  EvaluationCandidate,
  EvaluationCaseRow,
  EvaluationJudge,
  EvaluationPlan,
  evaluationRuns,
} from "../db/schema.ts";
import {
  checkRequiredTools,
  EVALUATION_JUDGE_MODEL,
  type EvaluationAttempt,
  type EvaluationGeneration,
  evaluationJudgePrompt,
  parseEvaluationScore,
} from "./evaluation-replay.ts";
import { EvaluationTimeoutError } from "./evaluation-timeout.ts";
import { evaluationVersion } from "./evaluation-version.ts";
import { gradeEvaluator } from "./evaluator.ts";
import type { Evaluator, EvaluatorGrade } from "./evaluator-config.ts";

function isUsageLimit(error: unknown) {
  for (let depth = 0; depth < 5 && error; depth++) {
    if (
      /rate[ _-]?limit|usage[ _-]?limit|quota exceeded|insufficient_quota|too many requests|利用枠の上限|利用制限|\b429\b/i.test(
        String(error),
      )
    )
      return true;
    if (!(error instanceof Error)) break;
    if (
      ("statusCode" in error && error.statusCode === 429) ||
      ("status" in error && error.status === 429)
    )
      return true;
    error = error.cause;
  }
  return false;
}
type Job = {
  entry: EvaluationCaseRow;
  cwd: string;
  definitionDirectory?: string;
};
type RunSet = { id: string; name: string; plan?: EvaluationPlan };
const defaultJudge: EvaluationJudge = {
  judgeAgent: "claude-code",
  judgeModel: EVALUATION_JUDGE_MODEL,
};

export class EvaluationRunPlanChangedError extends ErrorFactory({
  name: "EvaluationRunPlanChangedError",
  message: "評価の実行内容が変わりました。呼び出し回数を確認し直してください。",
}) {}

export const createEvaluationRuns = ({
  repository,
  generate,
  followup,
  judge,
}: {
  repository: EvaluationRunRepository;
  followup?: (
    job: Job,
    sessionId: string,
    model: string,
    question: string,
  ) => Promise<string>;
  generate: (
    entry: EvaluationCaseRow,
    cwd: string,
    effort?: EvaluationCandidate["effort"],
  ) => Promise<string | EvaluationGeneration>;
  judge: (prompt: string, settings: EvaluationJudge) => Promise<string>;
}) => {
  const recovered = repository.recover();
  if (Result.isFailure(recovered)) throw recovered.error;
  let pending = Promise.resolve();
  const prepare = (
    jobs: Job[],
    requested: number,
    settings: EvaluationJudge,
    set?: RunSet,
  ) => {
    const candidates = set?.plan?.candidates ?? [];
    const ids = set?.plan?.evaluatorIds ?? [];
    const active: Evaluator[] = [];
    if (ids.length) {
      const list = repository.evaluators(jobs[0]?.entry.environmentId ?? null);
      if (Result.isFailure(list)) return list;
      for (const { id, version, config } of list.value)
        if (config.enabled && ids.includes(id))
          active.push({ id, version, config });
    }
    const count = requested * Math.max(1, candidates.length);
    const judgeCallsPerAttempt =
      1 + active.filter((item) => item.config.rule.kind === "judge").length;
    const answerCalls = jobs.length * count;
    const fingerprint = createHash("sha256")
      .update(
        JSON.stringify({
          jobs: jobs.map(({ entry, cwd, definitionDirectory }) => ({
            id: entry.id,
            revision: entry.updatedAt,
            cwd,
            definitionDirectory,
            agent: entry.snapshot.context.agent,
            model: entry.snapshot.context.model,
          })),
          requested,
          settings,
          set,
          active,
        }),
      )
      .digest("hex");
    return Result.succeed({
      active,
      candidates,
      count,
      summary: {
        fingerprint,
        caseCount: jobs.length,
        attemptsPerCase: count,
        answerCalls,
        judgeCalls: answerCalls * judgeCallsPerAttempt,
        judgeCallsPerAttempt,
      },
    });
  };
  const previewMany = (
    jobs: Job[],
    requested: number,
    settings: EvaluationJudge = defaultJudge,
    set?: RunSet,
  ) => {
    const prepared = prepare(jobs, requested, settings, set);
    return Result.isFailure(prepared)
      ? Result.fail(prepared.error)
      : Result.succeed(prepared.value.summary);
  };
  const startMany = (
    jobs: Job[],
    requested: number,
    settings: EvaluationJudge = defaultJudge,
    set?: RunSet,
    fingerprint?: string,
  ): Result.Result<
    (typeof evaluationRuns.$inferSelect)[],
    DatabaseError | EvaluationRunPlanChangedError
  > => {
    const prepared = prepare(jobs, requested, settings, set);
    if (Result.isFailure(prepared)) return Result.fail(prepared.error);
    if (
      fingerprint !== undefined &&
      fingerprint !== prepared.value.summary.fingerprint
    )
      return Result.fail(new EvaluationRunPlanChangedError());
    const { active, candidates, count } = prepared.value;
    const result = repository.reserve(
      jobs.map((job) => job.entry),
      {
        judgeAgent: settings.judgeAgent,
        judgeModel: settings.judgeModel,
        requested: count,
      },
      set,
    );
    if (Result.isFailure(result)) return result;
    const versions = new Map<string, ReturnType<typeof evaluationVersion>>();
    const work = result.value.flatMap((row) => {
      const job = jobs.find((j) => j.entry.id === row.caseId);
      if (!job) return [];
      const workspaceVersion =
        versions.get(job.cwd) ?? evaluationVersion(job.cwd);
      versions.set(job.cwd, workspaceVersion);
      let version = workspaceVersion;
      if (job.definitionDirectory) {
        const folderVersion =
          versions.get(job.definitionDirectory) ??
          evaluationVersion(job.definitionDirectory);
        versions.set(job.definitionDirectory, folderVersion);
        const hash = createHash("sha256")
          .update(
            JSON.stringify({
              entry: job.entry.snapshot,
              expected: job.entry.expected,
              settings,
              set,
              active,
            }),
          )
          .digest("hex");
        version = Promise.all([workspaceVersion, folderVersion]).then(
          ([workspace, folder]) => ({
            ...(workspace ?? { commit: null, changes: [] }),
            definition: { ...(folder ?? { commit: null, changes: [] }), hash },
          }),
        );
      }
      return [
        {
          row,
          ...job,
          version,
          attempts: new Map<number, EvaluationAttempt>(),
        },
      ];
    });
    pending = pending.then(async () => {
      let next = 0,
        stopped = false;
      const worker = async () => {
        while (!stopped && next < work.length * count) {
          const index = next++;
          const task = work[Math.floor(index / count)];
          if (!task) continue;
          const { row, attempts, cwd } = task;
          const position = index % count;
          const candidate = candidates[Math.floor(position / requested)];
          const entry = candidate
            ? {
                ...task.entry,
                snapshot: {
                  ...task.entry.snapshot,
                  context: {
                    ...task.entry.snapshot.context,
                    agent: candidate.agent,
                    model: candidate.model,
                  },
                },
              }
            : task.entry;
          const revision = await task.version;
          if (stopped) return;
          const id = crypto.randomUUID(),
            start = performance.now();
          let answer = "";
          let generation: EvaluationGeneration | undefined;
          const grades: EvaluatorGrade[] = [];
          let attempt: EvaluationAttempt;
          try {
            const output = await generate(entry, cwd, candidate?.effort);
            generation =
              typeof output === "string"
                ? { text: output, toolCalls: [], turns: 1, usage: null }
                : output;
            answer = generation.text.trim();
            if (!answer) throw new Error("空の回答");
            if (stopped) return;
            const score = parseEvaluationScore(
              await judge(evaluationJudgePrompt(entry, answer), settings),
            );
            const toolChecks = checkRequiredTools(
              entry.snapshot.requiredTools ?? [],
              generation.toolCalls,
            );
            for (const evaluator of active)
              grades.push(
                await gradeEvaluator(
                  evaluator,
                  {
                    question: entry.snapshot.question.text,
                    criteria: row.expected,
                    answer,
                    tools: generation.toolCalls,
                  },
                  settings,
                  judge,
                ),
              );
            attempt = {
              id,
              answer,
              ...score,
              ...(toolChecks.length || grades.length
                ? {
                    llmPassed: score.passed,
                    toolChecks,
                    passed:
                      score.passed &&
                      toolChecks.every((check) => check.passed) &&
                      grades.every((g) => g.passed),
                  }
                : {}),
            };
          } catch (cause) {
            const timedOut = cause instanceof EvaluationTimeoutError;
            const limit = !timedOut && isUsageLimit(cause);
            if (limit) stopped = true;
            if (timedOut && cause.generation) {
              generation = cause.generation;
              answer = generation.text.trim();
            }
            attempt = {
              id,
              answer,
              error: timedOut
                ? cause.message
                : limit
                  ? "利用枠の上限に達しました。"
                  : answer
                    ? "回答を採点できませんでした。"
                    : "回答を生成できませんでした。",
            };
          }
          attempts.set(position, attempt);
          // 並列で完了順が入れ替わっても、画面と採点の対応は候補・試行順を保つ。
          const ordered = [...attempts]
            .sort(([a], [b]) => a - b)
            .map(([, a]) => a);
          const saved = repository.record(
            row,
            entry,
            ordered,
            generation,
            Math.round(performance.now() - start),
            revision,
            position,
            attempt,
            grades,
          );
          if (Result.isFailure(saved)) {
            attempts.delete(position);
            stopped = true;
          }
        }
      };
      await Promise.allSettled(
        Array.from(
          {
            length: Math.min(set?.plan?.concurrency ?? 1, work.length * count),
          },
          worker,
        ),
      );
      for (const { row, attempts } of work)
        if (attempts.size < count) repository.interrupt(row.id, row.batchId);
    });
    return result;
  };
  const pendingQuestions = new Set<string>();
  return {
    async ask(job: Job, id: string, question: string) {
      const target = Result.unwrap(repository.followupTarget(id, job.entry.id));
      if (
        !followup ||
        target?.agent !== "claude-code" ||
        !target.sessionId ||
        pendingQuestions.has(id)
      )
        return;
      pendingQuestions.add(id);
      try {
        const answer = await followup(
          job,
          target.sessionId,
          target.model,
          question,
        );
        if (!answer.trim()) throw new Error("空の回答");
        return Result.unwrap(repository.appendFollowup(id, question, answer))
          ?.followups;
      } finally {
        pendingQuestions.delete(id);
      }
    },
    evaluators: repository.evaluators,
    saveEvaluator: repository.saveEvaluator,
    async rescore(
      entry: EvaluationCaseRow,
      attemptId: string,
      evaluatorId: string,
    ) {
      const input = Result.unwrap(repository.gradingInput(entry.id, attemptId));
      const evaluator = Result.unwrap(
        repository.evaluators(entry.environmentId),
      ).find((e) => e.id === evaluatorId && e.config.enabled);
      if (!input?.answer || !evaluator) return;
      const { id, version, config } = evaluator;
      const grade = await gradeEvaluator(
        { id, version, config },
        {
          question: entry.snapshot.question.text,
          criteria: input.criteria,
          answer: input.answer,
          tools: input.tools,
        },
        input,
        judge,
        true,
      );
      return Result.unwrap(repository.appendGrade(attemptId, grade))?.grades;
    },
    list: repository.list,
    batches: repository.batches,
    reviews: repository.reviews,
    flag: repository.flag,
    saveReview: repository.saveReview,
    trialDetails: repository.trialDetails,
    batch: repository.batch,
    failed: repository.failed,
    previewMany,
    startMany,
    start: (
      entry: EvaluationCaseRow,
      cwd: string,
      requested: number,
      settings?: EvaluationJudge,
    ): Result.Result<
      typeof evaluationRuns.$inferSelect | undefined,
      DatabaseError | EvaluationRunPlanChangedError
    > => {
      const result = startMany([{ entry, cwd }], requested, settings);
      return Result.isFailure(result)
        ? result
        : Result.succeed(result.value[0]);
    },
  };
};
export type EvaluationRuns = ReturnType<typeof createEvaluationRuns>;
