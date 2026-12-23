import { Result } from "@praha/byethrow";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { EvaluationContent } from "../chat/evaluation-cases.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  evaluationCases as cases,
  evaluationSetCases as members,
  caseProposals as rows,
  evaluationSets as sets,
} from "./schema.ts";

const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });
const scope = (id: string | null) =>
  id === null ? isNull(rows.environmentId) : eq(rows.environmentId, id);
export const createCaseProposalRepository = (db: Db) => ({
  enabled: () =>
    run(
      () =>
        !!db
          .select({ id: sets.id })
          .from(sets)
          .where(
            and(
              eq(sets.folderArchived, false),
              sql`json_extract(${sets.plan}, '$.collection.enabled') = 1`,
            ),
          )
          .get(),
    ),
  seen: (id: string) =>
    run(
      () =>
        !!db
          .select({ id: rows.answerId })
          .from(rows)
          .where(eq(rows.answerId, id))
          .get(),
    ),
  add: (row: typeof rows.$inferInsert) =>
    run(() => db.insert(rows).values(row).onConflictDoNothing().run()),
  list: (environmentId: string | null, chatId?: string) =>
    run(() =>
      db
        .select()
        .from(rows)
        .where(
          and(
            scope(environmentId),
            chatId
              ? and(eq(rows.chatId, chatId), eq(rows.status, "pending"))
              : undefined,
          ),
        )
        .orderBy(desc(rows.createdAt))
        .all(),
    ),
  reject: (answerId: string) =>
    run(() =>
      db
        .update(rows)
        .set({ status: "rejected" })
        .where(and(eq(rows.answerId, answerId), eq(rows.status, "pending")))
        .returning({ id: rows.answerId })
        .get(),
    ),
  approve: (
    environmentId: string | null,
    content: EvaluationContent,
    chatId: string,
    answerId: string,
    ids: string[],
  ) =>
    run(() =>
      db.transaction((tx) => {
        const setIds = [...new Set(ids)];
        const proposal = tx
          .select()
          .from(rows)
          .where(
            and(
              eq(rows.answerId, answerId),
              eq(rows.chatId, chatId),
              eq(rows.status, "pending"),
              scope(environmentId),
            ),
          )
          .get();
        if (!proposal || !setIds.length) return;
        const targets = tx
          .select()
          .from(sets)
          .where(inArray(sets.id, setIds))
          .all();
        if (
          targets.length !== setIds.length ||
          targets.some(
            (t) => t.environmentId !== environmentId || t.folderArchived,
          )
        )
          return;
        const now = new Date();
        const saved = tx
          .insert(cases)
          .values({
            ...content,
            id: crypto.randomUUID(),
            environmentId,
            updatedAt: now,
          })
          .returning()
          .get();
        tx.insert(members)
          .values(
            setIds.map((setId) => ({ setId, caseId: saved.id, addedAt: now })),
          )
          .run();
        tx.update(sets)
          .set({ updatedAt: now })
          .where(inArray(sets.id, setIds))
          .run();
        tx.update(rows)
          .set({
            status: "approved",
            caseId: saved.id,
            suggestion: { ...proposal.suggestion, setIds },
          })
          .where(eq(rows.answerId, answerId))
          .run();
        return saved;
      }),
    ),
});
