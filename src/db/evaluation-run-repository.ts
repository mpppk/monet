import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type {
  EvaluationAttempt,
  EvaluationGeneration,
} from "../chat/evaluation-replay.ts";
import type { EvaluationVersion } from "../chat/evaluation-version.ts";
import type {
  EvaluatorConfig,
  EvaluatorGrade,
} from "../chat/evaluator-config.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  evaluationBatches as batches,
  type EvaluationCaseRow,
  type EvaluationJudge,
  type EvaluationPlan,
  evaluationRuns,
  evaluators,
  evaluationReviews as reviews,
  evaluationScores as scores,
  evaluationAttempts as trialsTable,
} from "./schema.ts";

const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

function finishBatch(tx: Pick<Db, "select" | "update">, batchId: string) {
  const states = tx
    .select({ status: evaluationRuns.status })
    .from(evaluationRuns)
    .where(eq(evaluationRuns.batchId, batchId))
    .all();
  if (!states.some((row) => row.status === "running"))
    tx.update(batches)
      .set({
        status: states.some((row) => row.status === "interrupted")
          ? "interrupted"
          : "done",
        finishedAt: new Date(),
      })
      .where(eq(batches.id, batchId))
      .run();
}

export const createEvaluationRunRepository = (db: Db) => ({
  evaluators: (environmentId: string | null) =>
    run(() =>
      db
        .select()
        .from(evaluators)
        .where(
          and(
            eq(evaluators.folderArchived, false),
            environmentId === null
              ? isNull(evaluators.environmentId)
              : eq(evaluators.environmentId, environmentId),
          ),
        )
        .orderBy(evaluators.id)
        .all(),
    ),
  saveEvaluator: (
    environmentId: string | null,
    config: EvaluatorConfig,
    existing?: { id: string; version: number },
  ) =>
    run(() =>
      existing
        ? db
            .update(evaluators)
            .set({ config, version: existing.version + 1 })
            .where(
              and(
                eq(evaluators.id, existing.id),
                eq(evaluators.version, existing.version),
                environmentId === null
                  ? isNull(evaluators.environmentId)
                  : eq(evaluators.environmentId, environmentId),
              ),
            )
            .returning()
            .get()
        : db
            .insert(evaluators)
            .values({
              id: crypto.randomUUID(),
              environmentId,
              config,
              version: 1,
            })
            .returning()
            .get(),
    ),
  gradingInput: (caseId: string, attemptId: string) =>
    run(() =>
      db
        .select({
          answer: trialsTable.answer,
          tools: trialsTable.toolCalls,
          criteria: evaluationRuns.expected,
          judgeAgent: evaluationRuns.judgeAgent,
          judgeModel: evaluationRuns.judgeModel,
        })
        .from(trialsTable)
        .innerJoin(evaluationRuns, eq(evaluationRuns.id, trialsTable.runId))
        .where(
          and(eq(evaluationRuns.caseId, caseId), eq(trialsTable.id, attemptId)),
        )
        .get(),
    ),
  appendGrade: (attemptId: string, grade: EvaluatorGrade) =>
    run(() =>
      db
        .update(trialsTable)
        .set({
          grades: sql`json_insert(${trialsTable.grades}, '$[#]',json(${JSON.stringify(grade)}))`,
        })
        .where(eq(trialsTable.id, attemptId))
        .returning({ grades: trialsTable.grades })
        .get(),
    ),
  reviews: (environmentId: string | null) =>
    run(() =>
      db
        .select({
          id: trialsTable.id,
          position: trialsTable.position,
          model: trialsTable.model,
          caseId: evaluationRuns.caseId,
          batchId: batches.id,
          error: sql<boolean>`${trialsTable.error} is not null`.mapWith(
            Boolean,
          ),
          passed: scores.passed,
          review: reviews,
        })
        .from(trialsTable)
        .innerJoin(evaluationRuns, eq(evaluationRuns.id, trialsTable.runId))
        .innerJoin(batches, eq(batches.id, evaluationRuns.batchId))
        .leftJoin(scores, eq(scores.attemptId, trialsTable.id))
        .leftJoin(reviews, eq(reviews.attemptId, trialsTable.id))
        .where(
          environmentId === null
            ? isNull(batches.environmentId)
            : eq(batches.environmentId, environmentId),
        )
        .orderBy(
          desc(batches.createdAt),
          desc(batches.id),
          trialsTable.position,
        )
        .all(),
    ),
  flag: (attemptId: string) =>
    run(() =>
      db
        .insert(reviews)
        .values({ attemptId, flagged: true, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: reviews.attemptId,
          set: { flagged: true, updatedAt: new Date() },
        })
        .returning()
        .get(),
    ),
  saveReview: ({
    attemptId,
    ...input
  }: {
    attemptId: string;
    passed: boolean | null;
    comment: string;
    reviewed: boolean;
  }) =>
    run(() => {
      const values = { ...input, updatedAt: new Date() };
      return db
        .insert(reviews)
        .values({ attemptId, ...values })
        .onConflictDoUpdate({ target: reviews.attemptId, set: values })
        .returning()
        .get();
    }),
  batches: (environmentId: string | null) =>
    run(() => {
      const scope =
        environmentId === null
          ? isNull(batches.environmentId)
          : eq(batches.environmentId, environmentId);
      const rows = db
        .select({
          batchId: batches.id,
          caseId: evaluationRuns.caseId,
          status: evaluationRuns.status,
          requested: evaluationRuns.requested,
          passed: sql<number>`count(case when ${scores.passed}=1 then 1 end)`,
          total: sql<number>`count(${trialsTable.id})`,
          errors: sql<number>`count(${trialsTable.error})`,
        })
        .from(batches)
        .innerJoin(evaluationRuns, eq(evaluationRuns.batchId, batches.id))
        .leftJoin(trialsTable, eq(trialsTable.runId, evaluationRuns.id))
        .leftJoin(scores, eq(scores.attemptId, trialsTable.id))
        .where(scope)
        .groupBy(evaluationRuns.id)
        .all();
      const groups = new Map<string, typeof rows>();
      for (const row of rows) {
        const group = groups.get(row.batchId) ?? [];
        group.push(row);
        groups.set(row.batchId, group);
      }
      return db
        .select()
        .from(batches)
        .where(scope)
        .orderBy(desc(batches.createdAt), desc(batches.id))
        .all()
        .map((batch) => ({ ...batch, results: groups.get(batch.id) ?? [] }));
    }),
  batch: (id: string) =>
    run(() => {
      const batch = db.select().from(batches).where(eq(batches.id, id)).get();
      if (!batch) return undefined;
      const runs = db
        .select()
        .from(evaluationRuns)
        .where(eq(evaluationRuns.batchId, id))
        .all();
      const trials = db
        .select({ attempt: trialsTable, score: scores })
        .from(trialsTable)
        .innerJoin(evaluationRuns, eq(evaluationRuns.id, trialsTable.runId))
        .leftJoin(scores, eq(scores.attemptId, trialsTable.id))
        .where(eq(evaluationRuns.batchId, id))
        .orderBy(trialsTable.position)
        .all();
      return {
        ...batch,
        runs: runs.map((row) => ({
          ...row,
          trials: trials.filter((t) => t.attempt.runId === row.id),
        })),
      };
    }),
  failed: (setId: string) =>
    run(() => {
      const batch = db
        .select()
        .from(batches)
        .where(eq(batches.setId, setId))
        .orderBy(desc(batches.createdAt), desc(batches.id))
        .get();
      if (!batch) return [];
      return db
        .select()
        .from(evaluationRuns)
        .where(eq(evaluationRuns.batchId, batch.id))
        .all()
        .filter(
          (row) =>
            row.status !== "running" &&
            (row.status === "interrupted" ||
              row.attempts.some((a) => "error" in a || !a.passed)),
        )
        .map((row) => row.caseId);
    }),
  reserve: (
    entries: EvaluationCaseRow[],
    settings: EvaluationJudge & { requested: number },
    set?: { id: string; name: string; plan?: EvaluationPlan },
  ) =>
    run(() =>
      db.transaction((tx) => {
        const batchId = crypto.randomUUID();
        const createdAt = new Date();
        const revisions = entries.map(({ id, expected, snapshot }) => ({
          id,
          expectedHash: createHash("sha256")
            .update(
              snapshot.requiredTools?.length
                ? JSON.stringify([expected, snapshot.requiredTools])
                : expected,
            )
            .digest("hex"),
          cwd: snapshot.context.cwd,
          agent: snapshot.context.agent,
          model: snapshot.context.model,
        }));
        tx.insert(batches)
          .values({
            id: batchId,
            environmentId: entries[0]?.environmentId ?? null,
            setId: set?.id ?? null,
            settings: {
              ...settings,
              ...(set
                ? { setName: set.name, ...(set.plan ? { plan: set.plan } : {}) }
                : {}),
            },
            version: {},
            caseRevisions: revisions,
            status: "running",
            createdAt,
          })
          .run();
        const rows = entries.flatMap((entry) => {
          const row = tx
            .insert(evaluationRuns)
            .values({
              ...settings,
              batchId,
              caseId: entry.id,
              id: crypto.randomUUID(),
              expected: entry.expected,
              createdAt,
              attempts: [],
              status: "running",
            })
            .onConflictDoNothing()
            .returning()
            .get();
          return row ? [row] : [];
        });
        if (!rows.length)
          tx.delete(batches).where(eq(batches.id, batchId)).run();
        else if (rows.length !== entries.length)
          tx.update(batches)
            .set({
              caseRevisions: revisions.filter((revision) =>
                rows.some((row) => row.caseId === revision.id),
              ),
            })
            .where(eq(batches.id, batchId))
            .run();
        return rows;
      }),
    ),
  record: (
    row: typeof evaluationRuns.$inferSelect,
    entry: EvaluationCaseRow,
    attempts: EvaluationAttempt[],
    generation: EvaluationGeneration | undefined,
    durationMs: number,
    version: EvaluationVersion | null,
    position = attempts.length - 1,
    attempt = attempts.at(-1),
    grades: EvaluatorGrade[] = [],
  ) =>
    run(() =>
      db.transaction((tx) => {
        if (!attempt || !row.batchId) return;
        const createdAt = new Date();
        tx.insert(trialsTable)
          .values({
            id: attempt.id,
            grades,
            position,
            runId: row.id,
            agent: entry.snapshot.context.agent,
            model: entry.snapshot.context.model,
            answer: attempt.answer,
            toolCalls: generation?.toolCalls ?? [],
            turns: generation?.turns ?? null,
            usage: generation?.usage ?? null,
            sessionId: generation?.sessionId ?? null,
            error: "error" in attempt ? attempt.error : null,
            durationMs,
            createdAt,
          })
          .run();
        if ("passed" in attempt)
          tx.insert(scores)
            .values({
              id: crypto.randomUUID(),
              attemptId: attempt.id,
              scorer: {
                kind: "ai",
                agent: row.judgeAgent,
                model: row.judgeModel,
              },
              passed: attempt.passed,
              reason: attempt.reason,
              createdAt,
            })
            .run();
        const batch = tx
          .select()
          .from(batches)
          .where(eq(batches.id, row.batchId))
          .get();
        if (batch)
          tx.update(batches)
            .set({ version: { ...batch.version, [entry.id]: version } })
            .where(eq(batches.id, row.batchId))
            .run();
        tx.update(evaluationRuns)
          .set({
            attempts,
            gitCommit: version?.commit ?? null,
            status: attempts.length === row.requested ? "done" : "running",
          })
          .where(eq(evaluationRuns.id, row.id))
          .run();
        finishBatch(tx, row.batchId);
      }),
    ),
  interrupt: (id: string, batchId: string | null) =>
    run(() =>
      db.transaction((tx) => {
        tx.update(evaluationRuns)
          .set({ status: "interrupted" })
          .where(eq(evaluationRuns.id, id))
          .run();
        if (batchId) finishBatch(tx, batchId);
      }),
    ),
  followupTarget: (id: string, caseId: string) =>
    run(() =>
      db
        .select({
          sessionId: trialsTable.sessionId,
          agent: trialsTable.agent,
          model: trialsTable.model,
        })
        .from(trialsTable)
        .innerJoin(evaluationRuns, eq(trialsTable.runId, evaluationRuns.id))
        .where(and(eq(trialsTable.id, id), eq(evaluationRuns.caseId, caseId)))
        .get(),
    ),
  appendFollowup: (id: string, question: string, answer: string) =>
    run(() =>
      db
        .update(trialsTable)
        .set({
          followups: sql`json_insert(${trialsTable.followups}, '$[#]',json_object('question',${question},'answer',${answer}))`,
        })
        .where(eq(trialsTable.id, id))
        .returning({ followups: trialsTable.followups })
        .get(),
    ),
  trialDetails: (caseId: string) =>
    run(() =>
      db
        .select({
          id: trialsTable.id,
          grades: trialsTable.grades,
          flagged:
            sql<boolean>`exists(select 1 from evaluation_reviews where attempt_id = ${trialsTable.id} and flagged=1)`.mapWith(
              Boolean,
            ),
          model: trialsTable.model,
          agent: trialsTable.agent,
          followups: trialsTable.followups,
          canResume: sql<boolean>`${trialsTable.sessionId} is not null`.mapWith(
            Boolean,
          ),
          toolCalls: trialsTable.toolCalls,
          durationMs: trialsTable.durationMs,
          usage: trialsTable.usage,
        })
        .from(trialsTable)
        .innerJoin(evaluationRuns, eq(trialsTable.runId, evaluationRuns.id))
        .where(eq(evaluationRuns.caseId, caseId))
        .all(),
    ),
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
      db.update(batches)
        .set({ status: "interrupted", finishedAt: new Date() })
        .where(eq(batches.status, "running"))
        .run();
      db.update(evaluationRuns)
        .set({ status: "interrupted" })
        .where(eq(evaluationRuns.status, "running"))
        .run();
    }),
});

export type EvaluationRunRepository = ReturnType<
  typeof createEvaluationRunRepository
>;
