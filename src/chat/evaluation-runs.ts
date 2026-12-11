import { Result } from "@praha/byethrow";
import type { EvaluationRunRepository } from "../db/evaluation-run-repository.ts";
import type { EvaluationCaseRow } from "../db/schema.ts";
import { evaluationCommitOf } from "./evaluation-cases.ts";
import {
  type EvaluationAttempt,
  evaluationJudgePrompt,
  parseEvaluationScore,
} from "./evaluation-replay.ts";

export const createEvaluationRuns = ({
  repository,
  generate,
  judge,
}: {
  repository: EvaluationRunRepository;
  generate: (entry: EvaluationCaseRow, cwd: string) => Promise<string>;
  judge: (prompt: string) => Promise<string>;
}) => {
  const recovered = repository.recover();
  if (Result.isFailure(recovered)) throw recovered.error;
  let pending = Promise.resolve();

  return {
    list: repository.list,
    start: (entry: EvaluationCaseRow, cwd: string, requested: number) => {
      const result = repository.start({
        caseId: entry.id,
        gitCommit: null,
        expected: entry.expected,
        requested,
      });
      if (Result.isFailure(result) || result.value === undefined) return result;
      const { id } = result.value;
      const attempts: EvaluationAttempt[] = [];
      let gitCommit: string | null = null;
      pending = pending
        .then(async () => {
          gitCommit = await evaluationCommitOf(cwd);
          for (let index = 0; index < requested; index++) {
            const attemptId = crypto.randomUUID();
            let answer = "";
            try {
              answer = (await generate(entry, cwd)).trim();
              if (answer === "") throw new Error("空の回答");
              const score = parseEvaluationScore(
                await judge(evaluationJudgePrompt(entry, answer)),
              );
              attempts.push({ id: attemptId, answer, ...score });
            } catch {
              attempts.push({
                id: attemptId,
                answer,
                error:
                  answer === ""
                    ? "回答を生成できませんでした。"
                    : "回答を採点できませんでした。",
              });
            }
            const update = repository.update(
              id,
              attempts,
              index + 1 === requested ? "done" : "running",
              gitCommit,
            );
            if (Result.isFailure(update)) throw update.error;
          }
        })
        .catch(() => {
          repository.update(id, attempts, "interrupted", gitCommit);
        });
      return result;
    },
  };
};

export type EvaluationRuns = ReturnType<typeof createEvaluationRuns>;
