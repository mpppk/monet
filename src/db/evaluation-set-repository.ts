import { Result } from "@praha/byethrow";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  type EvaluationBundle,
  importedEvaluationCase,
  portableEvaluationBundle,
  restoreEvaluationBundlePaths,
} from "../chat/evaluation-bundle.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  evaluationCases as cases,
  type EvaluationSetRow,
  environments,
  evaluators,
  evaluationSetCases as members,
  evaluationSets as sets,
} from "./schema.ts";

type Settings = { plan?: EvaluationSetRow["plan"] } & Pick<
  EvaluationSetRow,
  "name" | "description" | "judgeAgent" | "judgeModel" | "defaultRepeat"
>;
const run = <T>(fn: () => T) =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });
const insertSet = (
  tx: Pick<Db, "insert">,
  input: Settings & { environmentId: string | null },
) =>
  tx
    .insert(sets)
    .values({
      ...input,
      id: crypto.randomUUID(),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .returning()
    .get();

const sameEnvironmentCases = (
  tx: Pick<Db, "select">,
  ids: string[],
  environmentId: string | null,
) => {
  if (!ids.length) return true;
  const rows = tx
    .select({ environmentId: cases.environmentId })
    .from(cases)
    .where(and(inArray(cases.id, ids), eq(cases.folderArchived, false)))
    .all();
  return (
    rows.length === ids.length &&
    rows.every((row) => row.environmentId === environmentId)
  );
};

export const createEvaluationSetRepository = (db: Db) => ({
  list: (environmentId: string | null) =>
    run(() => {
      const rows = db
        .select()
        .from(sets)
        .where(
          and(
            eq(sets.folderArchived, false),
            environmentId === null
              ? isNull(sets.environmentId)
              : eq(sets.environmentId, environmentId),
          ),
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
      if (!row || row.folderArchived) return undefined;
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
          .filter(
            (entry) =>
              entry.environmentId === row.environmentId &&
              !entry.folderArchived,
          ),
      };
    }),
  exportBundle: (id: string, environmentId: string | null) =>
    run(() =>
      db.transaction((tx) => {
        const row = tx.select().from(sets).where(eq(sets.id, id)).get();
        if (!row || row.folderArchived || row.environmentId !== environmentId)
          return undefined;
        const entries = tx
          .select({ entry: cases })
          .from(members)
          .innerJoin(cases, eq(cases.id, members.caseId))
          .where(eq(members.setId, id))
          .orderBy(members.addedAt, members.caseId)
          .all()
          .map(({ entry }) => entry)
          .filter(
            (entry) =>
              entry.environmentId === environmentId && !entry.folderArchived,
          );
        const ids = row.plan.evaluatorIds ?? [];
        const rules = ids.length
          ? tx
              .select()
              .from(evaluators)
              .where(
                and(
                  inArray(evaluators.id, ids),
                  environmentId === null
                    ? isNull(evaluators.environmentId)
                    : eq(evaluators.environmentId, environmentId),
                ),
              )
              .all()
          : [];
        const directories =
          environmentId === null
            ? []
            : (tx
                .select({ directories: environments.directories })
                .from(environments)
                .where(eq(environments.id, environmentId))
                .get()?.directories ?? []);
        try {
          return {
            kind: "exported",
            bundle: portableEvaluationBundle(row, entries, rules, directories),
          } as const;
        } catch {
          return { kind: "invalid" } as const;
        }
      }),
    ),
  importBundle: (
    bundle: EvaluationBundle,
    target: {
      environmentId: string | null;
      environment: string;
      cwd: string;
      name: string;
    },
  ) =>
    run(() =>
      db.transaction((tx) => {
        const { environmentId, environment, cwd, name } = target;
        const existing = tx
          .select({ id: sets.id })
          .from(sets)
          .where(
            and(
              eq(sets.name, name),
              environmentId === null
                ? isNull(sets.environmentId)
                : eq(sets.environmentId, environmentId),
            ),
          )
          .get();
        if (existing) return { kind: "name-conflict" } as const;
        const evaluatorIds = bundle.evaluators.map(({ config }) => {
          const id = crypto.randomUUID();
          tx.insert(evaluators)
            .values({
              id,
              environmentId,
              config: restoreEvaluationBundlePaths(config, cwd),
              version: 1,
            })
            .run();
          return id;
        });
        const { plan, ...settings } = restoreEvaluationBundlePaths(
          bundle.set,
          cwd,
        );
        const now = Date.now();
        const id = crypto.randomUUID();
        tx.insert(sets)
          .values({
            ...settings,
            name,
            id,
            environmentId,
            plan: {
              ...plan,
              evaluatorIds,
              ...(plan.collection
                ? { collection: { ...plan.collection, enabled: false } }
                : {}),
            },
            createdAt: new Date(now),
            updatedAt: new Date(now),
          })
          .run();
        bundle.cases.forEach((item, index) => {
          const caseId = crypto.randomUUID();
          tx.insert(cases)
            .values({
              id: caseId,
              environmentId,
              ...importedEvaluationCase(item, environment, cwd),
              updatedAt: new Date(now),
            })
            .run();
          tx.insert(members)
            .values({ setId: id, caseId, addedAt: new Date(now + index) })
            .run();
        });
        return { kind: "imported", id } as const;
      }),
    ),
  create: (input: Settings & { environmentId: string | null }) =>
    run(() => insertSet(db, input)),
  // 同じトランザクションでケースを検証してセットを作成する。失敗時に空セットを残さない。
  createWithCases: (
    input: Settings & { environmentId: string | null },
    caseIds: string[],
  ) =>
    run(() =>
      db.transaction((tx) => {
        const ids = [...new Set(caseIds)];
        if (!sameEnvironmentCases(tx, ids, input.environmentId))
          return { kind: "invalid" } as const;
        const row = insertSet(tx, input);
        if (ids.length)
          tx.insert(members)
            .values(
              ids.map((caseId, index) => ({
                setId: row.id,
                caseId,
                addedAt: new Date(row.createdAt.getTime() + index),
              })),
            )
            .run();
        return { kind: "created", row } as const;
      }),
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
        if (!set || set.folderArchived) return "missing" as const;
        const ids = [...new Set(caseIds)];
        if (add) {
          if (!sameEnvironmentCases(tx, ids, set.environmentId))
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
