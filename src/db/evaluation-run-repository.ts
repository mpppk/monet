import { Result } from "@praha/byethrow";
import { and, desc, eq } from "drizzle-orm";
import type { EvaluationAttempt } from "../chat/evaluation-replay.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { type EvaluationJudge, evaluationRuns } from "./schema.ts";

const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

export const createEvaluationRunRepository = (db: Db) => ({
  list: (caseId: string) =>
    run(() =>
      db
        .select()
        .from(evaluationRuns)
        .where(eq(evaluationRuns.caseId, caseId))
        .orderBy(desc(evaluationRuns.createdAt), desc(evaluationRuns.id))
        .all(),
    ),

  start: (
    entry: Partial<EvaluationJudge> & {
      caseId: string;
      gitCommit: string | null;
      expected: string;
      requested: number;
    },
  ) =>
    run(() =>
      db
        .insert(evaluationRuns)
        .values({
          ...entry,
          id: crypto.randomUUID(),
          createdAt: new Date(),
          attempts: [],
          status: "running",
        })
        .onConflictDoNothing()
        .returning()
        .get(),
    ),

  update: (
    id: string,
    attempts: EvaluationAttempt[],
    status: "running" | "done" | "interrupted",
    gitCommit: string | null,
  ) =>
    run(() => {
      db.update(evaluationRuns)
        .set({ attempts, status, gitCommit })
        .where(
          and(eq(evaluationRuns.id, id), eq(evaluationRuns.status, "running")),
        )
        .run();
    }),

  recover: () =>
    run(() => {
      db.update(evaluationRuns)
        .set({ status: "interrupted" })
        .where(eq(evaluationRuns.status, "running"))
        .run();
    }),
});

export type EvaluationRunRepository = ReturnType<
  typeof createEvaluationRunRepository
>;
