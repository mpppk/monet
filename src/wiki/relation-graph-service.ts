import { createHash } from "node:crypto";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, eq, inArray } from "drizzle-orm";
import {
  graphItemsToRelation,
  relationToGraphItems,
  visualizationSchema,
} from "../chat/visualization.ts";
import type { Db } from "../db/index.ts";
import {
  visualizationResources,
  visualizationRevisions,
  wikiPages,
} from "../db/schema.ts";
import { recordVersion, USER_CHANGE } from "../db/wiki-versions.ts";
import {
  frameNameOf,
  gatherFrames,
  overlappingFrames,
} from "./relation-frames.ts";
import {
  anchorEvidence,
  applyGraphChanges,
  type Baseline,
  changeId,
  type GraphChange,
  type GraphItem,
  type GraphNote,
  type GraphSource,
  type GraphState,
  graphChanges,
  graphItems,
  graphLayout,
  isValidGraph,
  type NoteChange,
  noteChanges,
  notePatchOffsets,
  parseGraphJson,
  patchNote,
  type RelationSyncState,
  resolveSourceExcerpt,
  semantic,
  sourceRange,
  uniqueOffset,
} from "./relation-graph.ts";
import { visualizationImages } from "./visualization-references.ts";

export class RelationGraphError extends ErrorFactory({
  name: "RelationGraphError",
  message: ({ detail }) => detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

type GraphRow = {
  id: string;
  wikiId: string;
  title: string;
  revision: number;
  state: GraphState;
};
type DbReader = Pick<Db, "select">;
type DbWriter = Pick<Db, "select" | "insert" | "update">;
type VersionMap = Record<string, string>;
export type ReviewEntry =
  | { change: GraphChange; current?: GraphItem | undefined; conflict: boolean }
  | {
      change: NoteChange;
      current?: GraphItem | undefined;
      baseline?: GraphItem | undefined;
      conflict: boolean;
    };
type Review = { id: string; entries: ReviewEntry[] };
type Pending = Review & {
  graphId: string;
  revision: number;
  notes: VersionMap;
  expires: number;
  direction: Direction;
};
type Direction = "graph" | "notes";
type Generate = (input: string) => Promise<string>;

const fail = (detail: string): never => {
  throw new RelationGraphError({ detail });
};
const guard = <T>(fn: () => T) =>
  Result.try({
    try: fn,
    catch: (cause) =>
      cause instanceof RelationGraphError
        ? cause
        : new RelationGraphError({ detail: "関係図を処理できませんでした。" }),
  });
const asyncGuard = <T>(fn: () => Promise<T>) =>
  Result.try({
    try: fn,
    catch: (cause) =>
      cause instanceof RelationGraphError
        ? cause
        : new RelationGraphError({
            detail: "AIの出力を処理できませんでした。再試行してください。",
          }),
  });
const read = (db: DbReader, id: string): GraphRow => {
  const resource =
    db
      .select()
      .from(visualizationResources)
      .where(
        and(
          eq(visualizationResources.id, id),
          eq(visualizationResources.deleted, false),
        ),
      )
      .get() ?? fail("関係図が見つかりません。");
  const version =
    db
      .select()
      .from(visualizationRevisions)
      .where(
        and(
          eq(visualizationRevisions.resourceId, resource.id),
          eq(visualizationRevisions.revision, resource.revision),
        ),
      )
      .get() ?? fail("関係図が見つかりません。");
  const parsed = visualizationSchema.safeParse(version.data);
  if (!parsed.success || parsed.data.kind !== "relation")
    return fail("関係図が見つかりません。");
  const sync: RelationSyncState = resource.relationSync ?? {
    sources: [],
    baseline: [],
    reviewedVersions: {},
  };
  const rawItems = relationToGraphItems(parsed.data);
  const needsLayout = rawItems.some(
    (item) =>
      item.kind === "node" && (item.x === undefined || item.y === undefined),
  );
  const items = needsLayout
    ? (() => {
        const laidOut = new Map(
          graphLayout(rawItems)
            .filter((item) => item.kind === "node")
            .map((item) => [item.id, item]),
        );
        return rawItems.map((item) => {
          if (
            item.kind !== "node" ||
            (item.x !== undefined && item.y !== undefined)
          )
            return item;
          const fallback = laidOut.get(item.id);
          return fallback?.kind === "node"
            ? { ...item, x: item.x ?? fallback.x, y: item.y ?? fallback.y }
            : item;
        });
      })()
    : rawItems;
  return {
    id: resource.id,
    wikiId: resource.wikiId,
    title: parsed.data.title,
    revision: resource.revision,
    state: {
      ...sync,
      items,
    },
  };
};
const insertRelation = (
  tx: DbWriter,
  {
    id,
    wikiId,
    title,
    items,
    sync,
  }: {
    id: string;
    wikiId: string;
    title: string;
    items: GraphItem[];
    sync: RelationSyncState | null;
  },
): GraphRow => {
  const now = new Date();
  const data = graphItemsToRelation(title, items);
  const validated = visualizationSchema.safeParse(data);
  if (!validated.success || validated.data.kind !== "relation")
    return fail("ノード名、重複ID、線の接続先を確認してください。");
  tx.insert(visualizationResources)
    .values({
      id,
      wikiId,
      revision: 1,
      deleted: false,
      relationSync: sync,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  tx.insert(visualizationRevisions)
    .values({
      resourceId: id,
      revision: 1,
      schemaVersion: 1,
      data: validated.data,
      createdAt: now,
    })
    .run();
  return read(tx, id);
};
const updateRelation = (
  tx: DbWriter,
  current: GraphRow,
  {
    title,
    items,
    sync,
  }: {
    title: string;
    items: GraphItem[];
    sync: RelationSyncState | null;
  },
): GraphRow => {
  if (current.revision >= 9_999_999_998) fail("図の版番号が上限です。");
  const nextRevision = current.revision + 1;
  const now = new Date();
  const data = graphItemsToRelation(title, items);
  const validated = visualizationSchema.safeParse(data);
  if (!validated.success || validated.data.kind !== "relation")
    return fail("ノード名、重複ID、線の接続先を確認してください。");
  tx.insert(visualizationRevisions)
    .values({
      resourceId: current.id,
      revision: nextRevision,
      schemaVersion: 1,
      data: validated.data,
      createdAt: now,
    })
    .run();
  tx.update(visualizationResources)
    .set({
      revision: nextRevision,
      relationSync: sync,
      updatedAt: now,
    })
    .where(eq(visualizationResources.id, current.id))
    .run();
  return read(tx, current.id);
};
const verify = (
  db: DbReader,
  graph: GraphRow,
  allowed: Set<string>,
  revision?: number,
) => {
  if (graph.state.sources.length > 0) {
    if (graph.state.sources.some(({ noteId }) => !allowed.has(noteId)))
      fail("参照ノートの一部を開けません。");
  } else {
    const allowedIds = [...allowed];
    const hasWikiAccess =
      allowedIds.length > 0 &&
      db
        .select({ id: wikiPages.id })
        .from(wikiPages)
        .where(
          and(
            eq(wikiPages.wikiId, graph.wikiId),
            inArray(wikiPages.id, allowedIds),
          ),
        )
        .get() !== undefined;
    if (!hasWikiAccess) fail("参照ノートの一部を開けません。");
  }
  if (revision !== undefined && revision !== graph.revision)
    fail("図が更新されました。読み込み直してからお試しください。");
};
const readNotes = (
  db: DbReader,
  sources: GraphSource[],
  allowed: Set<string>,
  requireExcerpt = true,
) =>
  sources.map((source): GraphNote => {
    const { noteId } = source;
    if (!allowed.has(noteId))
      fail("このノートは現在の範囲から参照できません。");
    const note =
      db.select().from(wikiPages).where(eq(wikiPages.id, noteId)).get() ??
      fail("参照ノートが見つかりません。");
    if (requireExcerpt && note.mergedIntoPageId !== null)
      fail(
        "マージ元のノートは参照履歴として保存されています。関係図の同期はできません。",
      );
    const excerpt = resolveSourceExcerpt(note.body, source);
    if (
      source.excerpt !== undefined &&
      (excerpt === undefined || uniqueOffset(note.body, excerpt) < 0) &&
      requireExcerpt
    ) {
      fail("選択した範囲が変わったか、同じ文が複数あります。");
    }
    return {
      id: note.id,
      title: note.title,
      body: note.body,
      updatedAt: note.updatedAt.getTime(),
      wikiId: note.wikiId,
      excerpt,
    };
  });
const versions = (notes: GraphNote[]): VersionMap =>
  Object.fromEntries(
    notes.map((note) => [
      note.id,
      createHash("sha256")
        .update(
          JSON.stringify([note.updatedAt, note.wikiId, note.title, note.body]),
        )
        .digest("hex"),
    ]),
  );
const sameVersions = (a: VersionMap, b: VersionMap) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => b[key] === value);
const withVersions = (item: GraphItem, v: VersionMap): Baseline => ({
  item,
  versions: Object.fromEntries(
    item.evidence.flatMap(({ noteId }) =>
      v[noteId] ? [[noteId, v[noteId]]] : [],
    ),
  ),
});
const presentNotes = (notes: GraphNote[]) => {
  const input = notes.map(({ id, title, body, excerpt }) => ({
    noteId: id,
    title,
    body: excerpt ?? body,
  }));
  if (input.reduce((sum, note) => sum + note.body.length, 0) > 60_000)
    fail("ノートが長すぎます。範囲を絞ってください（合計6万文字まで）。");
  return input;
};

export const createRelationGraphService = (db: Db, generate: Generate) => {
  const pending = new Map<string, Pending>();
  const saveReview = (review: Omit<Pending, "id" | "expires">): Review => {
    for (const [id, item] of pending)
      if (item.expires <= Date.now()) pending.delete(id);
    while (pending.size >= 32) {
      const id = pending.keys().next().value;
      if (id === undefined) break;
      pending.delete(id);
    }
    const id = crypto.randomUUID();
    pending.set(id, { ...review, id, expires: Date.now() + 15 * 60_000 });
    return { id, entries: review.entries };
  };

  return {
    list: (
      noteId: string,
      allowed: Set<string>,
      redirectedIds: readonly string[] = [],
    ) =>
      guard(() => {
        const noteWikiId = allowed.has(noteId)
          ? db
              .select({ wikiId: wikiPages.wikiId })
              .from(wikiPages)
              .where(eq(wikiPages.id, noteId))
              .get()?.wikiId
          : undefined;
        return db
          .select({
            id: visualizationResources.id,
            wikiId: visualizationResources.wikiId,
            revision: visualizationResources.revision,
            relationSync: visualizationResources.relationSync,
          })
          .from(visualizationResources)
          .where(eq(visualizationResources.deleted, false))
          .all()
          .flatMap((resource) => {
            const sources = resource.relationSync?.sources ?? [];
            const matches =
              sources.length > 0
                ? sources.some(
                    (source) =>
                      source.noteId === noteId ||
                      redirectedIds.includes(source.noteId),
                  ) && sources.every((source) => allowed.has(source.noteId))
                : noteWikiId !== undefined && resource.wikiId === noteWikiId;
            if (!matches) return [];
            const version = db
              .select({ data: visualizationRevisions.data })
              .from(visualizationRevisions)
              .where(
                and(
                  eq(visualizationRevisions.resourceId, resource.id),
                  eq(visualizationRevisions.revision, resource.revision),
                ),
              )
              .get();
            const parsed = visualizationSchema.safeParse(version?.data);
            if (!parsed.success || parsed.data.kind !== "relation") return [];
            return [{ id: resource.id, title: parsed.data.title }];
          });
      }),
    get: (id: string, allowed: Set<string>) =>
      guard(() => {
        const row = read(db, id);
        verify(db, row, allowed);
        if (row.state.sources.length === 0) {
          return {
            ...row,
            mergedSources: false,
            notesChanged: false,
            graphChanged: false,
          };
        }
        const current = versions(
          readNotes(db, row.state.sources, allowed, false),
        );
        return {
          ...row,
          mergedSources: row.state.sources.some(({ noteId }) => {
            const source = db
              .select()
              .from(wikiPages)
              .where(eq(wikiPages.id, noteId))
              .get();
            return source?.mergedIntoPageId != null;
          }),
          notesChanged: !sameVersions(row.state.reviewedVersions, current),
          graphChanged:
            row.state.items.some(
              (item) =>
                semantic(item) !==
                semantic(
                  row.state.baseline.find((base) => base.item.id === item.id)
                    ?.item,
                ),
            ) ||
            row.state.baseline.some(
              ({ item }) =>
                !row.state.items.some((candidate) => candidate.id === item.id),
            ),
        };
      }),
    create: (title: string, sources: GraphSource[], allowed: Set<string>) =>
      asyncGuard(async () => {
        if (
          sources.length === 0 ||
          new Set(sources.map(({ noteId }) => noteId)).size !== sources.length
        )
          fail("同じノートは一度だけ選択できます。");
        const notes = readNotes(db, sources, allowed);
        const wikiId = notes[0]?.wikiId ?? fail("参照ノートが見つかりません。");
        const initial = versions(notes);
        const output = await generate(
          JSON.stringify({
            task: "関係図を作成。JSON配列。nodeは {kind:'node',id,label,evidence,inferred}、edgeは {kind:'edge',id,label,from,to,evidence,inferred}。evidenceは {noteId,quote} の配列。同じ対象は一つのノード。なるべく30ノード以内。",
            notes: presentNotes(notes),
          }),
        );
        const items = graphLayout(
          graphItems
            .parse(parseGraphJson(output))
            .map((item) => anchorEvidence(item, notes)),
        );
        if (!items.length || !isValidGraph(items))
          fail("AIが有効な関係図を生成できませんでした。");
        return db.transaction(
          (tx) => {
            if (
              !sameVersions(initial, versions(readNotes(tx, sources, allowed)))
            )
              fail("生成中にノートが更新されました。");
            return insertRelation(tx, {
              id: crypto.randomUUID(),
              wikiId,
              title,
              items,
              sync: {
                sources: sources.map((source, index) =>
                  sourceRange(notes[index]?.body ?? "", source),
                ),
                baseline: items.map((item) => withVersions(item, initial)),
                reviewedVersions: initial,
              },
            });
          },
          { behavior: "immediate" },
        );
      }),
    /** 会話の AI が構成を決めた図。二度目の生成ではなく検証と配置だけを行う。 */
    createFromItems: (
      title: string,
      sources: GraphSource[],
      candidates: GraphItem[],
      allowed: Set<string>,
    ) =>
      guard(() =>
        db.transaction(
          (tx) => {
            if (
              sources.length === 0 ||
              new Set(sources.map(({ noteId }) => noteId)).size !==
                sources.length
            )
              fail("異なる参照ノートを1件以上指定してください。");
            const notes = readNotes(tx, sources, allowed);
            const wikiId =
              notes[0]?.wikiId ?? fail("参照ノートが見つかりません。");
            const initial = versions(notes);
            const items = graphLayout(
              graphItems
                .parse(candidates)
                .map((item) => anchorEvidence(item, notes)),
            );
            if (
              !items.some(({ kind }) => kind === "node") ||
              !isValidGraph(items)
            )
              fail("ノード名、重複ID、線の接続先を確認してください。");
            return insertRelation(tx, {
              id: crypto.randomUUID(),
              wikiId,
              title,
              items,
              sync: {
                sources: sources.map((source, index) =>
                  sourceRange(notes[index]?.body ?? "", source),
                ),
                baseline: items.map((item) => withVersions(item, initial)),
                reviewedVersions: initial,
              },
            });
          },
          { behavior: "immediate" },
        ),
      ),
    editChanges: (
      id: string,
      revision: number,
      title: string | undefined,
      changes: GraphChange[],
      allowed: Set<string>,
    ) =>
      guard(() =>
        db.transaction(
          (tx) => {
            const row = read(tx, id);
            verify(tx, row, allowed, revision);
            if (new Set(changes.map(changeId)).size !== changes.length)
              fail("同じ要素の差分は1回だけ指定してください。");
            const hasSources = row.state.sources.length > 0;
            const notes = hasSources
              ? readNotes(tx, row.state.sources, allowed)
              : [];
            const items = applyGraphChanges(
              row.state.items,
              changes.map((change) =>
                change.op === "put" && hasSources
                  ? { ...change, item: anchorEvidence(change.item, notes) }
                  : change,
              ),
            );
            if (
              !items.some(({ kind }) => kind === "node") ||
              items.length > 150 ||
              !isValidGraph(items)
            )
              fail("ノード名、要素数、重複ID、線の接続先を確認してください。");
            const existing = new Set(row.state.items.map(({ id }) => id));
            // 既存ノードを動かさず、新しく追加したノードだけ下に並べる。
            const top = Math.max(
              0,
              ...row.state.items.map((item) =>
                item.kind === "node" ? (item.y ?? 0) + 86 : 0,
              ),
            );
            const layout = new Map(
              graphLayout(items.filter((item) => !existing.has(item.id))).map(
                (item) => [item.id, item],
              ),
            );
            const updated = items.map((item) => {
              const next = layout.get(item.id);
              return next?.kind === "node"
                ? { ...next, y: Math.min(12_000, top + (next.y ?? 0)) }
                : item;
            });
            // 所属が変わった枠が、中にないノードやほかの枠に重なるなら、その枠だけをまとめ直す。
            const before = new Map(
              row.state.items.map((item) => [item.id, frameNameOf(item)]),
            );
            const changed = new Set(
              updated.flatMap((item) => {
                const from = before.get(item.id);
                const to = frameNameOf(item);
                return from === to ? [] : [from, to];
              }),
            );
            const crossing = overlappingFrames(updated).filter((name) =>
              changed.has(name),
            );
            return updateRelation(tx, row, {
              title: title ?? row.title,
              items: crossing.length
                ? gatherFrames(updated, crossing)
                : updated,
              sync: hasSources
                ? {
                    sources: row.state.sources,
                    baseline: row.state.baseline,
                    reviewedVersions: row.state.reviewedVersions,
                  }
                : null,
            });
          },
          { behavior: "immediate" },
        ),
      ),
    delete: (
      id: string,
      title: string,
      revision: number,
      allowed: Set<string>,
    ) =>
      guard(() => {
        const deleted = db.transaction(
          (tx) => {
            const row = read(tx, id);
            verify(tx, row, allowed, revision);
            if (title !== row.title) fail("関係図の名前が一致しません。");
            const references = tx
              .select({
                body: wikiPages.body,
                merged: wikiPages.mergedIntoPageId,
              })
              .from(wikiPages)
              .where(eq(wikiPages.wikiId, row.wikiId))
              .all()
              .filter(
                (page) =>
                  !page.merged &&
                  visualizationImages(page.body).some((ref) => ref.id === id),
              );
            if (references.length > 0)
              fail(
                `${references.length} 件のノートから参照されています。先に参照を外してください。`,
              );
            tx.update(visualizationResources)
              .set({ deleted: true, updatedAt: new Date() })
              .where(eq(visualizationResources.id, id))
              .run();
            return { id: row.id, title: row.title };
          },
          { behavior: "immediate" },
        );
        for (const [reviewId, review] of pending) {
          if (review.graphId === id) pending.delete(reviewId);
        }
        return deleted;
      }),
    edit: (
      id: string,
      revision: number,
      title: string,
      items: GraphItem[],
      allowed: Set<string>,
    ) =>
      guard(() =>
        db.transaction(
          (tx) => {
            const current = read(tx, id);
            verify(tx, current, allowed, revision);
            if (!isValidGraph(items))
              fail("ノード名、重複ID、線の接続先を確認してください。");
            const hasSources = current.state.sources.length > 0;
            // 手編集では既存の根拠だけ保持する。新しい根拠は検証済みの同期提案から更新する。
            const updated = items.map((item): GraphItem => {
              const old = current.state.items.find(
                (candidate) => candidate.id === item.id,
              );
              return {
                ...item,
                evidence: old?.evidence ?? [],
                inferred: old?.inferred ?? hasSources,
              };
            });
            return updateRelation(tx, current, {
              title,
              items: updated,
              sync: hasSources
                ? {
                    sources: current.state.sources,
                    baseline: current.state.baseline,
                    reviewedVersions: current.state.reviewedVersions,
                  }
                : null,
            });
          },
          { behavior: "immediate" },
        ),
      ),
    preview: (
      id: string,
      revision: number,
      direction: Direction,
      allowed: Set<string>,
    ) =>
      asyncGuard(async () => {
        const row = read(db, id);
        verify(db, row, allowed, revision);
        const { state } = row;
        if (state.sources.length === 0)
          fail("出典ノートが設定されていない関係図はノートと同期できません。");
        const notes = readNotes(db, state.sources, allowed);
        const current = versions(notes);
        const byId = new Map(state.items.map((item) => [item.id, item]));
        const base = new Map(
          state.baseline.map((item) => [item.item.id, item]),
        );
        const affected = new Set(
          [...byId.keys(), ...base.keys()].filter(
            (key) => semantic(byId.get(key)) !== semantic(base.get(key)?.item),
          ),
        );
        const noteWasChanged = (baseline: Baseline | undefined) =>
          Boolean(
            baseline &&
              Object.entries(baseline.versions).some(
                ([key, version]) => current[key] !== version,
              ),
          );
        const compact = (item: GraphItem) =>
          JSON.parse(semantic(item) ?? "null") as GraphItem;
        const payload = {
          notes: presentNotes(notes),
          changedNotes: notes
            .filter(
              (note) => state.reviewedVersions[note.id] !== current[note.id],
            )
            .map(({ id }) => id),
          graph: state.items.map(compact),
          changed: [...affected].map((id) => ({
            id,
            before: base.get(id)?.item,
            after: byId.get(id),
          })),
        };
        let entries: ReviewEntry[];
        if (direction === "graph") {
          if (sameVersions(state.reviewedVersions, current))
            return { id: "", entries: [] };
          const output = await generate(
            JSON.stringify({
              ...payload,
              task: "ノートの更新だけを図に反映する最小限の差分。新規・更新は {op:'put',item:{kind,id,label,evidence,inferred,...}}、削除は {op:'remove',id}。既存要素のIDとkindを維持。ノートと図を両方変えた要素も差分あれば提案。変更不要なら []。余計な変更は禁止。",
            }),
          );
          const changes = graphChanges
            .parse(parseGraphJson(output))
            .map((change) =>
              change.op === "put"
                ? { ...change, item: anchorEvidence(change.item, notes) }
                : change,
            );
          const ids = changes.map(changeId);
          if (
            new Set(ids).size !== ids.length ||
            changes.some(
              (change) =>
                change.op === "put" &&
                byId.has(change.item.id) &&
                byId.get(change.item.id)?.kind !== change.item.kind,
            )
          ) {
            fail("AIが重複した変更や種類を変える提案を返しました。");
          }
          entries = changes
            .filter((change) =>
              change.op === "remove"
                ? byId.has(change.id)
                : semantic(byId.get(change.item.id)) !== semantic(change.item),
            )
            .map((change) => ({
              change,
              current: byId.get(changeId(change)),
              conflict: affected.has(changeId(change)),
            }));
        } else {
          const output = affected.size
            ? await generate(
                JSON.stringify({
                  ...payload,
                  task: "図のchanged要素をノートの最小限の差分にする。配列の形は {itemId,noteId,before,after}。beforeは置き換える一段落以内の正確な連続原文（引用や無関係な文章は変更しない）。追加はbeforeを空文字にする（ノート末尾に追記）。既存の根拠があれば該当ノートを優先。書き先が複数なら候補は複数提示できる。変更がない要素は含めない。",
                }),
              )
            : "[]";
          entries = noteChanges
            .parse(parseGraphJson(output))
            .flatMap((change) => {
              const note = notes.find(({ id }) => id === change.noteId);
              if (
                !affected.has(change.itemId) ||
                !note ||
                !notePatchOffsets(note, change)
              )
                return [];
              return [
                {
                  change,
                  current: byId.get(change.itemId),
                  baseline: base.get(change.itemId)?.item,
                  conflict:
                    noteWasChanged(base.get(change.itemId)) ||
                    state.reviewedVersions[change.noteId] !==
                      current[change.noteId],
                },
              ];
            });
        }
        if (
          !sameVersions(
            current,
            versions(readNotes(db, state.sources, allowed)),
          )
        )
          fail("提案中にノートが変更されました。");
        verify(db, read(db, id), allowed, revision);
        return saveReview({
          graphId: id,
          direction,
          revision,
          notes: current,
          entries,
        });
      }),
    apply: (
      id: string,
      reviewId: string,
      accepted: number[],
      acknowledged: number[],
      destinations: { index: number; noteId: string }[],
      allowed: Set<string>,
    ) =>
      guard(() => {
        const review = pending.get(reviewId);
        if (!review || review.graphId !== id || review.expires <= Date.now())
          return fail("提案の期限が切れました。新しい提案を作ってください。");
        const row = db.transaction(
          (tx) => {
            const graph = read(tx, id);
            verify(tx, graph, allowed, review.revision);
            const { state } = graph;
            const notes = readNotes(tx, state.sources, allowed);
            if (!sameVersions(review.notes, versions(notes)))
              fail(
                "提案後にノートが変わりました。新しい提案を作ってください。",
              );
            const selected = [...new Set(accepted)].map((index) => {
              const entry =
                review.entries[index] ?? fail("変更候補が見つかりません。");
              if (entry.conflict && !acknowledged.includes(index))
                fail("競合を確認してください。");
              const destination = destinations.find(
                (value) => value.index === index,
              );
              if (destination) {
                if (!("noteId" in entry.change) || entry.change.before !== "")
                  fail("追記先は新規の追記候補だけ変更できます。");
                if (
                  state.reviewedVersions[destination.noteId] !==
                    review.notes[destination.noteId] &&
                  !acknowledged.includes(index)
                )
                  fail(
                    "追記先のノートが編集されています。競合を確認してください。",
                  );
                return { ...entry.change, noteId: destination.noteId };
              }
              return entry.change;
            });
            const base = new Map(
              state.baseline.map((entry) => [entry.item.id, entry]),
            );
            let { items, reviewedVersions, sources } = state;
            if (review.direction === "graph") {
              const changes = selected as GraphChange[];
              items = applyGraphChanges(items, changes);
              if (!isValidGraph(items))
                fail("接続先のノードと関連する線も一緒に選んでください。");
              for (const change of changes) {
                if (change.op === "remove") base.delete(change.id);
                else
                  base.set(
                    change.item.id,
                    withVersions(change.item, review.notes),
                  );
              }
              // 一部だけ選んだ場合、未承認の候補を次回も提案できるよう版を進めない。
              if (changes.length === review.entries.length)
                reviewedVersions = review.notes;
            } else {
              const changes = selected as NoteChange[];
              if (
                changes.some(
                  (change) =>
                    !notes.some(
                      (note) =>
                        note.id === change.noteId &&
                        notePatchOffsets(note, change),
                    ),
                )
              )
                fail("このノートには指定した変更を適用できません。");
              const batchId = crypto.randomUUID();
              const newNotes = notes.map((note) => {
                const related = changes.filter(
                  (change) => change.noteId === note.id,
                );
                if (!related.length) return note;
                const body =
                  patchNote(note, related) ??
                  fail(
                    "変更範囲が重複しています。適用する候補を選び直してください。",
                  );
                const updated =
                  tx
                    .update(wikiPages)
                    .set({
                      body,
                      updatedAt: new Date(
                        Math.max(Date.now(), (note.updatedAt ?? 0) + 1),
                      ),
                    })
                    .where(eq(wikiPages.id, note.id))
                    .returning()
                    .get() ?? fail("反映先のノートが見つかりません。");
                recordVersion(tx, {
                  wikiId: updated.wikiId,
                  pageId: updated.id,
                  state: updated,
                  deleted: false,
                  change: USER_CHANGE,
                  batchId,
                });
                const excerpt =
                  note.excerpt === undefined
                    ? undefined
                    : patchNote({ ...note, body: note.excerpt }, related);
                if (note.excerpt !== undefined && !excerpt?.trim())
                  fail(
                    "参照範囲を消す変更は適用できません。ノート側で編集してください。",
                  );
                return {
                  ...note,
                  body,
                  updatedAt: updated.updatedAt.getTime(),
                  excerpt,
                };
              });
              sources = sources.map((source, index) => {
                const updated = newNotes[index];
                return updated
                  ? sourceRange(updated.body, {
                      ...source,
                      excerpt: updated.excerpt,
                    })
                  : source;
              });
              const newVersions = versions(newNotes);
              const selectedIds = new Set(changes.map(({ itemId }) => itemId));
              items = items.map((item) => {
                if (!selectedIds.has(item.id)) return item;
                const replacements = changes
                  .filter(
                    (change) =>
                      change.itemId === item.id && change.after.trim(),
                  )
                  .map((change) => ({
                    noteId: change.noteId,
                    quote: change.after.trim().slice(0, 2000),
                  }));
                return anchorEvidence(
                  {
                    ...item,
                    evidence: [
                      ...item.evidence.filter(
                        ({ noteId }) =>
                          !replacements.some(
                            (candidate) => candidate.noteId === noteId,
                          ),
                      ),
                      ...replacements,
                    ].slice(0, 8),
                  },
                  newNotes,
                );
              });
              for (const itemId of selectedIds) {
                const candidates = review.entries.filter(
                  ({ change }) =>
                    "itemId" in change && change.itemId === itemId,
                );
                if (
                  candidates.length >
                  changes.filter((change) => change.itemId === itemId).length
                )
                  continue;
                const item = items.find(({ id }) => id === itemId);
                if (item) base.set(itemId, withVersions(item, newVersions));
                else base.delete(itemId);
              }
              // 図からの書き込み自体では再同期を発生させない。他の未同期の手編集は残す。
              reviewedVersions = { ...reviewedVersions };
              for (const note of newNotes) {
                if (
                  reviewedVersions[note.id] === review.notes[note.id] &&
                  newVersions[note.id]
                ) {
                  reviewedVersions[note.id] = newVersions[note.id] as string;
                }
              }
              for (const [key, entry] of base) {
                if (selectedIds.has(key)) continue;
                const next = { ...entry.versions };
                for (const note of newNotes) {
                  if (
                    next[note.id] === review.notes[note.id] &&
                    newVersions[note.id] &&
                    entry.item.evidence
                      .filter(({ noteId }) => noteId === note.id)
                      .every(({ quote }) => uniqueOffset(note.body, quote) >= 0)
                  ) {
                    next[note.id] = newVersions[note.id] as string;
                  }
                }
                base.set(key, { ...entry, versions: next });
              }
            }
            const nextItems = items.some(
              (item) =>
                item.kind === "node" &&
                (item.x === undefined || item.y === undefined),
            )
              ? addMissingPositions(items)
              : items;
            return updateRelation(tx, graph, {
              title: graph.title,
              items: nextItems,
              sync: {
                sources,
                baseline: [...base.values()],
                reviewedVersions,
              },
            });
          },
          { behavior: "immediate" },
        );
        pending.delete(reviewId);
        return row;
      }),
  };
};

const addMissingPositions = (items: GraphItem[]) => {
  const positioned = items.filter(
    (item) =>
      item.kind === "node" && item.x !== undefined && item.y !== undefined,
  );
  const initial = Math.min(
    11_800,
    Math.max(
      16,
      ...positioned.map(
        (item) => (item.kind === "node" ? (item.y ?? 16) : 16) + 86,
      ),
    ),
  );
  let offset = 0;
  return items.map(
    (item): GraphItem =>
      item.kind === "node" && (item.x === undefined || item.y === undefined)
        ? {
            ...item,
            x: 16 + (offset++ % 8) * 188,
            y: Math.min(12_000, initial + Math.floor((offset - 1) / 8) * 86),
          }
        : item,
  );
};
export type RelationGraphService = ReturnType<
  typeof createRelationGraphService
>;
