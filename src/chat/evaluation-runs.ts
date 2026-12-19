import { Result } from "@praha/byethrow";
import type { EvaluationRunRepository } from "../db/evaluation-run-repository.ts";
import type {
  EvaluationCandidate,
  EvaluationCaseRow,
  EvaluationJudge,
  EvaluationPlan,
} from "../db/schema.ts";
import {
  checkRequiredTools,
  EVALUATION_JUDGE_MODEL,
  type EvaluationAttempt,
  type EvaluationGeneration,
  evaluationJudgePrompt,
  parseEvaluationScore,
} from "./evaluation-replay.ts";
import { evaluationVersion } from "./evaluation-version.ts";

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
type Job = { entry: EvaluationCaseRow; cwd: string };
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
  const startMany = (
    jobs: Job[],
    requested: number,
    settings: EvaluationJudge = {
      judgeAgent: "claude-code",
      judgeModel: EVALUATION_JUDGE_MODEL,
    },
    set?: { id: string; name: string; plan?: EvaluationPlan },
  ) => {
    const candidates = set?.plan?.candidates ?? [];
    const count = requested * Math.max(1, candidates.length);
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
      const version = versions.get(job.cwd) ?? evaluationVersion(job.cwd);
      versions.set(job.cwd, version);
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
            attempt = {
              id,
              answer,
              ...score,
              ...(toolChecks.length
                ? {
                    llmPassed: score.passed,
                    toolChecks,
                    passed:
                      score.passed && toolChecks.every((check) => check.passed),
                  }
                : {}),
            };
          } catch (cause) {
            const limit = isUsageLimit(cause);
            if (limit) stopped = true;
            attempt = {
              id,
              answer,
              error: limit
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
    list: repository.list,
    batches: repository.batches,
    reviews: repository.reviews,
    flag: repository.flag,
    saveReview: repository.saveReview,
    trialDetails: repository.trialDetails,
    batch: repository.batch,
    failed: repository.failed,
    startMany,
    start: (
      entry: EvaluationCaseRow,
      cwd: string,
      requested: number,
      settings?: EvaluationJudge,
    ) => {
      const result = startMany([{ entry, cwd }], requested, settings);
      return Result.isFailure(result)
        ? result
        : Result.succeed(result.value[0]);
    },
  };
};
export type EvaluationRuns = ReturnType<typeof createEvaluationRuns>;
