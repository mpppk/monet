import { Result } from "@praha/byethrow";
import { and, desc, eq, isNull, notExists, sql } from "drizzle-orm";
import type { EvaluationContent } from "../chat/evaluation-cases.ts";
import { createCaseProposalRepository } from "./case-proposal-repository.ts";
import { DatabaseError } from "./chat-repository.ts";
import { createEvaluationFolderRepository } from "./evaluation-folder-repository.ts";
import { createEvaluationSetRepository } from "./evaluation-set-repository.ts";
import type { Db } from "./index.ts";
import { type AgentId, evaluationCases, evaluationRuns } from "./schema.ts";

const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

export const createEvaluationCaseRepository = (db: Db) => ({
  sets: createEvaluationSetRepository(db),
  folders: createEvaluationFolderRepository(db),
  proposals: createCaseProposalRepository(db),
  list: (environmentId: string | null) =>
    run(() =>
      db
        .select({
          id: evaluationCases.id,
          name: evaluationCases.name,
          manual: sql<number>`coalesce(json_extract(${evaluationCases.snapshot}, '$.manual'),0)`,
          expected: evaluationCases.expected,
          requiredTools: sql<
            string | null
          >`json_extract(${evaluationCases.snapshot}, '$.requiredTools')`.mapWith(
            (value: string) =>
              JSON.parse(
                value,
              ) as import("../chat/evaluation-input.ts").ToolRequirement[],
          ),
          agent: sql<AgentId>`json_extract(${evaluationCases.snapshot}, '$.context.agent')`,
          updatedAt: evaluationCases.updatedAt,
        })
        .from(evaluationCases)
        .where(
          and(
            eq(evaluationCases.folderArchived, false),
            environmentId === null
              ? isNull(evaluationCases.environmentId)
              : eq(evaluationCases.environmentId, environmentId),
          ),
        )
        .orderBy(desc(evaluationCases.updatedAt), desc(evaluationCases.id))
        .all(),
    ),
  get: (id: string) =>
    run(() =>
      db.select().from(evaluationCases).where(eq(evaluationCases.id, id)).get(),
    ),
  delete: (id: string, revision: Date) =>
    run(() =>
      db
        .delete(evaluationCases)
        .where(
          and(
            eq(evaluationCases.id, id),
            eq(evaluationCases.updatedAt, revision),
            notExists(
              db
                .select()
                .from(evaluationRuns)
                .where(
                  and(
                    eq(evaluationRuns.caseId, id),
                    eq(evaluationRuns.status, "running"),
                  ),
                ),
            ),
          ),
        )
        .returning({ id: evaluationCases.id })
        .get(),
    ),
  create: (environmentId: string | null, content: EvaluationContent) =>
    run(() =>
      db
        .insert(evaluationCases)
        .values({
          id: crypto.randomUUID(),
          environmentId,
          ...content,
          updatedAt: new Date(),
        })
        .returning()
        .get(),
    ),
  update: (id: string, revision: Date, content: EvaluationContent) =>
    run(() =>
      db
        .update(evaluationCases)
        .set({
          ...content,
          updatedAt: new Date(Math.max(Date.now(), revision.getTime() + 1)),
        })
        .where(
          and(
            eq(evaluationCases.id, id),
            eq(evaluationCases.updatedAt, revision),
          ),
        )
        .returning()
        .get(),
    ),
});

export type EvaluationCaseRepository = ReturnType<
  typeof createEvaluationCaseRepository
>;
