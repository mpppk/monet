import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, desc, eq, lte, max } from "drizzle-orm";
import {
  type Visualization,
  visualizationSchema,
} from "../chat/visualization.ts";
import {
  type VisualizationExport,
  visualizationBundleSchema,
} from "../wiki/visualization-export.ts";
import {
  pinVisualizations,
  remapVisualizationReferences,
  scanVisualizationImages,
  visualizationImages,
} from "../wiki/visualization-references.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  visualizationResources as resources,
  visualizationRevisions as revisions,
  wikiPages,
} from "./schema.ts";

export class VisualizationResourceError extends ErrorFactory({
  name: "VisualizationResourceError",
  message: ({ detail }) => detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

type QueryDb = Pick<Db, "select">;
const error = (detail: string) => new VisualizationResourceError({ detail });
const unavailable = () =>
  error("図を利用できません（存在しない、所属範囲外、または未対応の版）。");
const attempt = <T>(fn: () => T) =>
  Result.try({
    try: fn,
    catch: (cause) =>
      cause instanceof VisualizationResourceError
        ? cause
        : new DatabaseError({ cause }),
  });

export const latestVisualizationSeq = (db: QueryDb) =>
  db
    .select({ seq: max(revisions.seq) })
    .from(revisions)
    .get()?.seq ?? 0;

const resourceOf = (db: QueryDb, wikiId: string, id: string) =>
  db
    .select()
    .from(resources)
    .where(and(eq(resources.wikiId, wikiId), eq(resources.id, id)))
    .get();

const findRevision = (db: QueryDb, id: string, revision: number) =>
  db
    .select()
    .from(revisions)
    .where(and(eq(revisions.resourceId, id), eq(revisions.revision, revision)))
    .get();

function resolve(db: QueryDb, wikiId: string, id: string, revision?: number) {
  const resource = resourceOf(db, wikiId, id);
  if (!resource || (resource.deleted && revision === undefined))
    throw unavailable();
  const version = findRevision(db, id, revision ?? resource.revision);
  if (version?.schemaVersion !== 1) throw unavailable();
  const parsed = visualizationSchema.safeParse(version.data);
  if (!parsed.success) throw unavailable();
  return {
    id,
    revision: version.revision,
    latestRevision: resource.revision,
    deleted: resource.deleted,
    data: parsed.data,
    schemaVersion: version.schemaVersion,
    relationSync: resource.relationSync ?? null,
    createdAt: resource.createdAt,
    updatedAt: resource.updatedAt,
  };
}

export const pinVisualizationsAt = (
  db: QueryDb,
  wikiId: string,
  body: string,
  seq: number,
) =>
  pinVisualizations(body, (id) => {
    if (!resourceOf(db, wikiId, id)) return undefined;
    return db
      .select({ revision: revisions.revision })
      .from(revisions)
      .where(and(eq(revisions.resourceId, id), lte(revisions.seq, seq)))
      .orderBy(desc(revisions.seq))
      .limit(1)
      .get()?.revision;
  });

export const createVisualizationRepository = (db: Db) => ({
  getVisualization: (wikiId: string, id: string, revision?: number) =>
    attempt(() => resolve(db, wikiId, id, revision)),
  listVisualizations: (wikiId: string) =>
    attempt(() =>
      db
        .select()
        .from(resources)
        .where(and(eq(resources.wikiId, wikiId), eq(resources.deleted, false)))
        .orderBy(desc(resources.updatedAt))
        .all()
        .flatMap((row) => {
          try {
            return [resolve(db, wikiId, row.id)];
          } catch {
            return [];
          }
        }),
    ),
  listVisualizationRevisions: (wikiId: string, id: string) =>
    attempt(() => {
      if (!resourceOf(db, wikiId, id)) throw unavailable();
      return db
        .select({
          revision: revisions.revision,
          createdAt: revisions.createdAt,
        })
        .from(revisions)
        .where(eq(revisions.resourceId, id))
        .orderBy(desc(revisions.revision))
        .all();
    }),
  createVisualization: (
    wikiId: string,
    data: Visualization,
    sourceKey?: string,
  ) =>
    attempt(() =>
      db.transaction(
        (tx) => {
          const validated = visualizationSchema.safeParse(data);
          if (!validated.success) throw error("図のデータが不正です。");
          if (sourceKey !== undefined) {
            const existing = tx
              .select()
              .from(resources)
              .where(
                and(
                  eq(resources.wikiId, wikiId),
                  eq(resources.sourceKey, sourceKey),
                ),
              )
              .get();
            if (existing && !existing.deleted)
              return resolve(tx, wikiId, existing.id);
            if (existing)
              throw error(
                "この会話の図は既に削除されています。履歴から固定版を参照できます。",
              );
          }
          const id = crypto.randomUUID();
          const now = new Date();
          tx.insert(resources)
            .values({
              id,
              wikiId,
              sourceKey,
              revision: 1,
              createdAt: now,
              updatedAt: now,
            })
            .run();
          tx.insert(revisions)
            .values({
              resourceId: id,
              revision: 1,
              data: validated.data,
              createdAt: now,
            })
            .run();
          return resolve(tx, wikiId, id);
        },
        { behavior: "immediate" },
      ),
    ),
  updateVisualization: (
    wikiId: string,
    id: string,
    expectedRevision: number,
    data: Visualization,
  ) =>
    attempt(() =>
      db.transaction(
        (tx) => {
          const current = resolve(tx, wikiId, id);
          if (current.revision !== expectedRevision)
            throw error(
              "図が別の場所で変更されました。最新の版を読み直してください。",
            );
          const validated = visualizationSchema.safeParse(data);
          if (!validated.success) throw error("図のデータが不正です。");
          if (current.revision >= 9_999_999_998)
            throw error("図の版番号が上限です。");
          const revision = current.revision + 1;
          const now = new Date();
          tx.insert(revisions)
            .values({
              resourceId: id,
              revision,
              data: validated.data,
              createdAt: now,
            })
            .run();
          tx.update(resources)
            .set({ revision, updatedAt: now })
            .where(eq(resources.id, id))
            .run();
          return resolve(tx, wikiId, id);
        },
        { behavior: "immediate" },
      ),
    ),
  deleteVisualization: (wikiId: string, id: string, expectedRevision: number) =>
    attempt(() =>
      db.transaction(
        (tx) => {
          const current = resolve(tx, wikiId, id);
          if (current.revision !== expectedRevision)
            throw error("図が別の場所で変更されました。");
          const references = tx
            .select({
              body: wikiPages.body,
              merged: wikiPages.mergedIntoPageId,
            })
            .from(wikiPages)
            .where(eq(wikiPages.wikiId, wikiId))
            .all()
            .filter(
              (page) =>
                !page.merged &&
                visualizationImages(page.body).some((ref) => ref.id === id),
            );
          if (references.length > 0)
            throw error(
              `${references.length} 件のノートから参照されています。先に参照を外してください。`,
            );
          tx.update(resources)
            .set({ deleted: true, updatedAt: new Date() })
            .where(eq(resources.id, id))
            .run();
          return { id };
        },
        { behavior: "immediate" },
      ),
    ),
  pinVisualizationBody: (wikiId: string, body: string, seq: number) =>
    attempt(() => pinVisualizationsAt(db, wikiId, body, seq)),
  exportVisualizations: (wikiId: string, body: string) =>
    attempt(() =>
      db.transaction((tx) => {
        const scan = scanVisualizationImages(body);
        if (scan.malformed)
          throw error("本文に対応していない図の参照があります。");
        const embedded = scan.images;
        const files = new Map<
          string,
          {
            id: string;
            revision: number;
            schemaVersion: number;
            data: Visualization;
          }
        >();
        for (const item of embedded) {
          const row = resolve(tx, wikiId, item.id, item.revision);
          files.set(`${row.id}:${row.revision}`, {
            id: row.id,
            revision: row.revision,
            schemaVersion: row.schemaVersion,
            data: row.data,
          });
        }
        const bundle = visualizationBundleSchema.safeParse({
          schemaVersion: 1,
          markdown: pinVisualizations(
            body,
            (id) => resolve(tx, wikiId, id).revision,
          ),
          visualizations: [...files.values()],
        });
        if (!bundle.success)
          throw error("図の参照と書き出しの上限を確認してください。");
        return bundle.data;
      }),
    ),
});
export type VisualizationRepository = ReturnType<
  typeof createVisualizationRepository
>;

type ImportGroup = {
  id: string;
  rows: VisualizationExport["visualizations"];
  reuse: boolean;
};
/** 所属範囲内の完全一致だけを再利用する。別Wikiのデータは参照しない。 */
export const planVisualizationImport = (
  db: QueryDb,
  wikiId: string,
  input: VisualizationExport,
) => {
  const validated = visualizationBundleSchema.safeParse(input);
  if (!validated.success) throw error("図の復元データが不正です。");
  const groups = new Map<string, VisualizationExport["visualizations"]>();
  for (const row of validated.data.visualizations) {
    const group = groups.get(row.id) ?? [];
    group.push(row);
    groups.set(row.id, group);
  }
  const items: ImportGroup[] = [...groups].map(([id, rows]) => {
    const resource = resourceOf(db, wikiId, id);
    const reuse =
      !!resource &&
      !resource.deleted &&
      rows.every((row) => {
        const version = findRevision(db, id, row.revision);
        if (version?.schemaVersion !== row.schemaVersion) return false;
        const data = visualizationSchema.safeParse(version.data);
        return (
          data.success && JSON.stringify(data.data) === JSON.stringify(row.data)
        );
      });
    return {
      id,
      rows: rows.toSorted((a, b) => a.revision - b.revision),
      reuse,
    };
  });
  const reused = items.filter((item) => item.reuse).length;
  return {
    bundle: validated.data,
    items,
    created: items.length - reused,
    reused,
    revisions: validated.data.visualizations.length,
  };
};

/** 版データと本文のID写像を作る。呼び出し元がノート追記と同じトランザクションに含める。 */
export const importVisualizationResources = (
  tx: Pick<Db, "select" | "insert">,
  wikiId: string,
  input: VisualizationExport,
) => {
  const plan = planVisualizationImport(tx, wikiId, input);
  const ids = new Map<string, string>();
  const exists = (id: string) =>
    !!tx
      .select({ id: resources.id })
      .from(resources)
      .where(eq(resources.id, id))
      .get();
  for (const item of plan.items) {
    if (item.reuse) {
      ids.set(item.id, item.id);
      continue;
    }
    // 衝突を他の所属の情報として利用しない。IDだけを見て、元の図を書き換えず新規にする。
    let id = item.id;
    while (exists(id)) id = crypto.randomUUID();
    ids.set(item.id, id);
    const latest = item.rows.at(-1);
    if (!latest) throw error("復元する図の版がありません。");
    const now = new Date();
    tx.insert(resources)
      .values({
        id,
        wikiId,
        revision: latest.revision,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    for (const row of item.rows)
      tx.insert(revisions)
        .values({
          resourceId: id,
          revision: row.revision,
          schemaVersion: row.schemaVersion,
          data: row.data,
          createdAt: now,
        })
        .run();
  }
  return {
    markdown: remapVisualizationReferences(plan.bundle.markdown, ids),
    created: plan.created,
    reused: plan.reused,
    revisions: plan.revisions,
  };
};
