import { Result } from "@praha/byethrow";
import type { EvaluationRunRepository } from "../db/evaluation-run-repository.ts";
import type { EvaluationCaseRow, EvaluationJudge } from "../db/schema.ts";
import {
  EVALUATION_JUDGE_MODEL,
  type EvaluationAttempt,
  type EvaluationGeneration,
  evaluationJudgePrompt,
  parseEvaluationScore,
} from "./evaluation-replay.ts";
import { evaluationVersion } from "./evaluation-version.ts";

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
    set?: { id: string; name: string },
  ) => {
    const result = repository.reserve(
      jobs.map((job) => job.entry),
      {
        judgeAgent: settings.judgeAgent,
        judgeModel: settings.judgeModel,
        requested,
      },
      set,
    );
    if (Result.isFailure(result)) return result;
    const versions = new Map<string, ReturnType<typeof evaluationVersion>>();
    for (const row of result.value) {
      const job = jobs.find((j) => j.entry.id === row.caseId);
      if (!job) continue;
      const { entry, cwd } = job;
      const version = versions.get(cwd) ?? evaluationVersion(cwd);
      versions.set(cwd, version);
      pending = pending
        .then(async () => {
          const revision = await version;
          const attempts: EvaluationAttempt[] = [];
          for (let i = 0; i < requested; i++) {
            const id = crypto.randomUUID(),
              start = performance.now();
            let answer = "";
            let generation: EvaluationGeneration | undefined;
            try {
              const output = await generate(entry, cwd);
              generation =
                typeof output === "string"
                  ? { text: output, toolCalls: [], turns: 1, usage: null }
                  : output;
              answer = generation.text.trim();
              if (!answer) throw new Error("空の回答");
              const score = parseEvaluationScore(
                await judge(evaluationJudgePrompt(entry, answer), settings),
              );
              attempts.push({ id, answer, ...score });
            } catch {
              attempts.push({
                id,
                answer,
                error: answer
                  ? "回答を採点できませんでした。"
                  : "回答を生成できませんでした。",
              });
            }
            const saved = repository.record(
              row,
              entry,
              attempts,
              generation,
              Math.round(performance.now() - start),
              revision,
            );
            if (Result.isFailure(saved)) throw saved.error;
          }
        })
        .catch(() => {
          repository.interrupt(row.id, row.batchId);
        });
    }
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
