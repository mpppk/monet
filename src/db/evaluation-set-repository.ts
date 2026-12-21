import { Result } from "@praha/byethrow";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  evaluationCases as cases,
  type EvaluationSetRow,
  evaluationSetCases as members,
  evaluationSets as sets,
} from "./schema.ts";

type Settings = { plan?: EvaluationSetRow["plan"] } & Pick<
  EvaluationSetRow,
  "name" | "description" | "judgeAgent" | "judgeModel" | "defaultRepeat"
>;
const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });
export const createEvaluationSetRepository = (db: Db) => ({
  list: (environmentId: string | null) =>
    run(() => {
      const rows = db
        .select()
        .from(sets)
        .where(
          environmentId === null
            ? isNull(sets.environmentId)
            : eq(sets.environmentId, environmentId),
        )
        .orderBy(sets.name, sets.id)
        .all();
      const ids = new Map(rows.map((row) => [row.id, [] as string[]]));
      if (rows.length)
        for (const link of db
          .select()
          .from(members)
          .where(inArray(members.setId, [...ids.keys()]))
          .orderBy(asc(members.addedAt), members.caseId)
          .all())
          ids.get(link.setId)?.push(link.caseId);
      return rows.map((row) => ({ ...row, caseIds: ids.get(row.id) ?? [] }));
    }),
  get: (id: string) =>
    run(() => {
      const row = db.select().from(sets).where(eq(sets.id, id)).get();
      if (!row) return undefined;
      const entries = db
        .select({ entry: cases })
        .from(members)
        .innerJoin(cases, eq(cases.id, members.caseId))
        .where(eq(members.setId, id))
        .orderBy(members.addedAt, members.caseId)
        .all();
      return {
        ...row,
        entries: entries
          .map(({ entry }) => entry)
          .filter((entry) => entry.environmentId === row.environmentId),
      };
    }),
  create: (input: Settings & { environmentId: string | null }) =>
    run(() =>
      db
        .insert(sets)
        .values({
          ...input,
          id: crypto.randomUUID(),
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .returning()
        .get(),
    ),
  update: (id: string, settings: Settings) =>
    run(() =>
      db
        .update(sets)
        .set({ ...settings, updatedAt: new Date() })
        .where(eq(sets.id, id))
        .returning()
        .get(),
    ),
  delete: (id: string) =>
    run(() =>
      db.delete(sets).where(eq(sets.id, id)).returning({ id: sets.id }).get(),
    ),
  changeCases: (id: string, caseIds: string[], add: boolean) =>
    run(() =>
      db.transaction((tx) => {
        const set = tx.select().from(sets).where(eq(sets.id, id)).get();
        if (!set) return "missing" as const;
        const ids = [...new Set(caseIds)];
        if (add) {
          const rows = tx
            .select({ environmentId: cases.environmentId })
            .from(cases)
            .where(inArray(cases.id, ids))
            .all();
          if (
            rows.length !== ids.length ||
            rows.some((row) => row.environmentId !== set.environmentId)
          )
            return "invalid" as const;
          tx.insert(members)
            .values(
              ids.map((caseId) => ({ setId: id, caseId, addedAt: new Date() })),
            )
            .onConflictDoNothing()
            .run();
        } else
          tx.delete(members)
            .where(and(eq(members.setId, id), inArray(members.caseId, ids)))
            .run();
        tx.update(sets)
          .set({ updatedAt: new Date() })
          .where(eq(sets.id, id))
          .run();
        return "ok" as const;
      }),
    ),
});
