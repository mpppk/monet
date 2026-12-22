import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, desc, eq, lte, max } from "drizzle-orm";
import {
  type Visualization,
  visualizationSchema,
} from "../chat/visualization.ts";
import {
  pinVisualizations,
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
    attempt(() => {
      const embedded = visualizationImages(body);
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
        const row = resolve(db, wikiId, item.id, item.revision);
        files.set(`${row.id}:${row.revision}`, {
          id: row.id,
          revision: row.revision,
          schemaVersion: row.schemaVersion,
          data: row.data,
        });
      }
      return {
        schemaVersion: 1,
        markdown: pinVisualizations(
          body,
          (id) => resolve(db, wikiId, id).revision,
        ),
        visualizations: [...files.values()],
      };
    }),
});
export type VisualizationRepository = ReturnType<
  typeof createVisualizationRepository
>;
