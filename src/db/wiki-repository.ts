import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import {
  reconcileSections,
  rewriteSectionLinks,
  sectionStates,
} from "../wiki/sections.ts";
import { normalizeTerm, type TermCandidate } from "../wiki/terms.ts";
import type { VisualizationExport } from "../wiki/visualization-export.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  visualizationResources,
  type WikiPageQaRow,
  type WikiPageRow,
  type WikiScope,
  wikiPageQas,
  wikiPages,
  wikis,
} from "./schema.ts";
import {
  createVisualizationRepository,
  importVisualizationResources,
  planVisualizationImport,
  VisualizationResourceError,
} from "./visualization-repository.ts";
import {
  activeNoteIds,
  type ResolvedWikiPage,
  rawPage,
  resolvePage,
  withRedirects,
} from "./wiki-redirects.ts";
import {
  recordVersion,
  USER_CHANGE,
  type WikiChange,
} from "./wiki-versions.ts";

export class WikiPageNotFoundError extends ErrorFactory({
  name: "WikiPageNotFoundError",
  message: (fields) => `Wiki page not found: ${fields.pageId}`,
  fields: ErrorFactory.fields<{ pageId: string }>(),
}) {}

export class WikiPageConflictError extends ErrorFactory({
  name: "WikiPageConflictError",
  message: "ノートは別の場所で更新されました。下書きはまだ保存していません。",
}) {}

export class WikiMergeError extends ErrorFactory({
  name: "WikiMergeError",
  message: ({ detail }) => detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

export class WikiPageQaNotFoundError extends ErrorFactory({
  name: "WikiPageQaNotFoundError",
  message: (fields) => `Q&A not found: ${fields.qaId}`,
  fields: ErrorFactory.fields<{ qaId: string }>(),
}) {}

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

const requirePage = <T extends WikiPageRow>(
  row: T | undefined,
  pageId: string,
): Result.Result<T, WikiPageNotFoundError> =>
  row === undefined
    ? Result.fail(new WikiPageNotFoundError({ pageId }))
    : Result.succeed(row);

export type WikiPageInput = {
  title: string;
  aliases: string[];
  body: string;
};

/** Wiki の種別（環境の Wiki / タスク限定 Wiki。#550）。 */
export type WikiKind = "environment" | "task";

/** 公開範囲（wiki / task / thread）と Wiki の種別を含めたページ行（#407、#550）。 */
export type ScopedWikiPage = ResolvedWikiPage & {
  scope: WikiScope;
  wikiKind?: WikiKind | undefined;
  scopeGroupId?: string | undefined;
  scopeTaskId?: string | undefined;
};

/** 同じ範囲の現在のノートだけをマージする。 */
const mergePlan = (
  db: Pick<Db, "select">,
  sourceId: string,
  targetId: string,
) => {
  const source = rawPage(db, sourceId);
  const target = rawPage(db, targetId);
  if (
    !source ||
    !target ||
    sourceId === targetId ||
    source.wikiId !== target.wikiId ||
    source.mergedIntoPageId !== null ||
    target.mergedIntoPageId !== null
  )
    throw new WikiMergeError({
      detail: "同じ所属範囲の、異なる未マージのノートを選んでください。",
    });
  const seen = new Set([normalizeTerm(target.title)]);
  const aliases = [...target.aliases, source.title, ...source.aliases].flatMap(
    (alias) => {
      const key = normalizeTerm(alias);
      if (!key || seen.has(key)) return [];
      seen.add(key);
      return [alias.trim()];
    },
  );
  if (aliases.length > 1000)
    throw new WikiMergeError({
      detail:
        "統合後の別名が1000個を超えます。別名を整理してからマージしてください。",
    });
  const conflicts = db
    .select()
    .from(wikiPages)
    .where(
      and(
        eq(wikiPages.wikiId, source.wikiId),
        isNull(wikiPages.mergedIntoPageId),
      ),
    )
    .all()
    .filter((page) => page.id !== sourceId && page.id !== targetId)
    .flatMap((page) =>
      [page.title, ...page.aliases]
        .filter((name) => seen.has(normalizeTerm(name)))
        .map((name) => ({ pageId: page.id, title: page.title, name })),
    );
  const sourceIds = new Set(activeNoteIds(db, source.id));
  const graphCount = db
    .select({
      deleted: visualizationResources.deleted,
      relationSync: visualizationResources.relationSync,
    })
    .from(visualizationResources)
    .all()
    .filter(
      ({ deleted, relationSync }) =>
        !deleted &&
        relationSync != null &&
        relationSync.sources.some(({ noteId }) => sourceIds.has(noteId)),
    ).length;
  return {
    source,
    target,
    aliases,
    conflicts,
    graphCount,
    body: [target.body, source.body]
      .filter((body) => body.trim())
      .join("\n\n---\n\n"),
  };
};

/** Wiki ページの永続化。ページは Wiki（複数のタスクで共有できる）に属する。 */
export const createWikiRepository = (db: Db) => ({
  ...createVisualizationRepository(db),
  previewVisualizationImport: (
    wikiId: string,
    pageId: string,
    bundle: VisualizationExport,
  ) =>
    Result.try({
      try: () =>
        db.transaction((tx) => {
          const page = rawPage(tx, pageId);
          if (!page || page.wikiId !== wikiId || page.mergedIntoPageId !== null)
            throw new WikiPageNotFoundError({ pageId });
          const plan = planVisualizationImport(tx, wikiId, bundle);
          const body = [page.body, plan.bundle.markdown]
            .filter(Boolean)
            .join("\n\n");
          if (body.length > 100_000 || !plan.bundle.markdown.trim())
            throw new VisualizationResourceError({
              detail: "追記する本文が空か、ノート本文が10万文字を超えます。",
            });
          return {
            pageId,
            title: page.title,
            expectedUpdatedAt: page.updatedAt.getTime(),
            existingCharacters: page.body.length,
            importedCharacters: plan.bundle.markdown.length,
            created: plan.created,
            reused: plan.reused,
            revisions: plan.revisions,
          };
        }),
      catch: (cause) =>
        cause instanceof VisualizationResourceError ||
        cause instanceof WikiPageNotFoundError
          ? cause
          : new DatabaseError({ cause }),
    }),
  importVisualizationBundle: (
    wikiId: string,
    pageId: string,
    bundle: VisualizationExport,
    expectedUpdatedAt: number,
  ) =>
    Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            const page = rawPage(tx, pageId);
            if (
              !page ||
              page.wikiId !== wikiId ||
              page.mergedIntoPageId !== null
            )
              throw new WikiPageNotFoundError({ pageId });
            if (page.updatedAt.getTime() !== expectedUpdatedAt)
              throw new WikiPageConflictError();
            const imported = importVisualizationResources(tx, wikiId, bundle);
            const body = [page.body, imported.markdown]
              .filter(Boolean)
              .join("\n\n");
            if (body.length > 100_000 || !imported.markdown.trim())
              throw new VisualizationResourceError({
                detail: "追記する本文が空か、ノート本文が10万文字を超えます。",
              });
            const row = tx
              .update(wikiPages)
              .set({
                body,
                sections: reconcileSections(
                  page.id,
                  page.body,
                  page.sections,
                  body,
                ).sections,
                updatedAt: new Date(
                  Math.max(Date.now(), page.updatedAt.getTime() + 1),
                ),
              })
              .where(eq(wikiPages.id, page.id))
              .returning()
              .get();
            recordVersion(tx, {
              pageId: row.id,
              wikiId: row.wikiId,
              state: row,
              deleted: false,
              change: USER_CHANGE,
              batchId: crypto.randomUUID(),
            });
            return {
              page: withRedirects(tx, row),
              created: imported.created,
              reused: imported.reused,
              revisions: imported.revisions,
            };
          },
          { behavior: "immediate" },
        ),
      catch: (cause) =>
        cause instanceof VisualizationResourceError ||
        cause instanceof WikiPageConflictError ||
        cause instanceof WikiPageNotFoundError
          ? cause
          : new DatabaseError({ cause }),
    }),
  deleteQa: (taskId: string, pageId: string, qaId: string) =>
    Result.pipe(
      run(() =>
        db
          .delete(wikiPageQas)
          .where(
            and(
              eq(wikiPageQas.id, qaId),
              eq(wikiPageQas.taskId, taskId),
              inArray(wikiPageQas.wikiPageId, activeNoteIds(db, pageId)),
            ),
          )
          .returning({ id: wikiPageQas.id })
          .get(),
      ),
      Result.andThen((row) =>
        row === undefined
          ? Result.fail(new WikiPageQaNotFoundError({ qaId }))
          : Result.succeed(row),
      ),
    ),
  /** タスクとページの組の Q&A（作った順。#159）。 */
  listQas: (
    taskId: string,
    wikiPageId: string,
  ): Result.Result<WikiPageQaRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(wikiPageQas)
        .where(
          and(
            eq(wikiPageQas.taskId, taskId),
            inArray(wikiPageQas.wikiPageId, activeNoteIds(db, wikiPageId)),
          ),
        )
        .orderBy(asc(wikiPageQas.createdAt))
        .all(),
    ),

  /**
   * 回答から作った Q&A を保存する。同じ回答の Q&A がすでにあれば作らずに undefined を返す
   * （同じ応対を処理し直しても重ならない）。
   */
  saveQa: (input: {
    taskId: string;
    wikiPageId: string;
    chatId: string;
    messageId: string;
    question: string;
    answer: string;
  }): Result.Result<WikiPageQaRow | undefined, DatabaseError> =>
    run(() =>
      db
        .insert(wikiPageQas)
        .values({ id: crypto.randomUUID(), ...input, createdAt: new Date() })
        .onConflictDoNothing({ target: wikiPageQas.messageId })
        .returning()
        .get(),
    ),

  /** Wiki のページ（タイトル順）。 */
  listPages: (
    wikiId: string,
  ): Result.Result<ResolvedWikiPage[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(wikiPages)
        .where(
          and(eq(wikiPages.wikiId, wikiId), isNull(wikiPages.mergedIntoPageId)),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row) => withRedirects(db, row)),
    ),

  /** スレッド限定ノートの格納先 Wiki ID を返す（無ければ作る。#407）。 */
  ensureThreadScopeWiki: (
    groupId: string,
  ): Result.Result<string, DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const existing = tx
          .select({ id: wikis.id })
          .from(wikis)
          .where(
            and(eq(wikis.scope, "thread"), eq(wikis.scopeGroupId, groupId)),
          )
          .get();
        if (existing !== undefined) return existing.id;
        const id = crypto.randomUUID();
        const now = new Date();
        tx.insert(wikis)
          .values({
            id,
            name: "スレッド限定ノート",
            taskPrivate: true,
            scope: "thread",
            scopeGroupId: groupId,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        return id;
      }),
    ),

  /** タスク限定ノートの格納先 Wiki ID を返す（無ければ作る。#407）。 */
  ensureTaskScopeWiki: (taskId: string): Result.Result<string, DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const existing = tx
          .select({ id: wikis.id })
          .from(wikis)
          .where(and(eq(wikis.scope, "task"), eq(wikis.scopeTaskId, taskId)))
          .get();
        if (existing !== undefined) return existing.id;
        const id = crypto.randomUUID();
        const now = new Date();
        tx.insert(wikis)
          .values({
            id,
            name: "タスク限定ノート",
            taskPrivate: true,
            scope: "task",
            scopeTaskId: taskId,
            createdAt: now,
            updatedAt: now,
          })
          .run();
        return id;
      }),
    ),

  /** タスク限定ノートの格納先 Wiki ID（無ければ undefined。作らない。#442）。 */
  findTaskScopeWiki: (
    taskId: string,
  ): Result.Result<string | undefined, DatabaseError> =>
    run(
      () =>
        db
          .select({ id: wikis.id })
          .from(wikis)
          .where(and(eq(wikis.scope, "task"), eq(wikis.scopeTaskId, taskId)))
          .get()?.id,
    ),

  /** スレッド限定ノート一覧（タイトル順。#407）。 */
  listThreadScopePages: (
    groupId: string,
  ): Result.Result<ResolvedWikiPage[], DatabaseError> =>
    run(() =>
      db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(
          and(
            eq(wikis.scope, "thread"),
            eq(wikis.scopeGroupId, groupId),
            isNull(wikiPages.mergedIntoPageId),
          ),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row) => withRedirects(db, row.page)),
    ),

  /** タスク限定ノート一覧（タイトル順。#407）。 */
  listTaskScopePages: (
    taskId: string,
  ): Result.Result<ResolvedWikiPage[], DatabaseError> =>
    run(() =>
      db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(
          and(
            eq(wikis.scope, "task"),
            eq(wikis.scopeTaskId, taskId),
            isNull(wikiPages.mergedIntoPageId),
          ),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row) => withRedirects(db, row.page)),
    ),

  /**
   * 会話から参照できるノートを優先順（スレッド限定 → タスク限定 → タスク限定 Wiki / 環境の Wiki）で返す（#407、#550）。
   * 同じ名前が複数範囲にあるときは、先の要素（範囲が狭いノート）が優先される。
   */
  listAccessiblePages: (input: {
    groupId: string;
    taskId: string | null;
    activeWikiId?: string | null | undefined;
    /** 参照できる Wiki ID の一覧（優先順。#550）。指定時は activeWikiId より優先する。 */
    activeWikiIds?: readonly string[] | undefined;
    pageIds?: readonly string[] | undefined;
  }): Result.Result<ScopedWikiPage[], DatabaseError> =>
    run(() => {
      const pageFilter =
        input.pageIds === undefined
          ? undefined
          : inArray(
              wikiPages.id,
              input.pageIds.flatMap((id) => resolvePage(db, id)?.id ?? []),
            );
      const threadPages = db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(
          and(
            eq(wikis.scope, "thread"),
            eq(wikis.scopeGroupId, input.groupId),
            pageFilter,
            isNull(wikiPages.mergedIntoPageId),
          ),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .map(
          (row): ScopedWikiPage => ({
            ...withRedirects(db, row.page),
            scope: "thread",
          }),
        );
      const taskPages =
        input.taskId === null
          ? []
          : db
              .select({ page: wikiPages })
              .from(wikiPages)
              .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
              .where(
                and(
                  eq(wikis.scope, "task"),
                  eq(wikis.scopeTaskId, input.taskId),
                  pageFilter,
                  isNull(wikiPages.mergedIntoPageId),
                ),
              )
              .orderBy(asc(wikiPages.title))
              .all()
              .map(
                (row): ScopedWikiPage => ({
                  ...withRedirects(db, row.page),
                  scope: "task",
                }),
              );
      const wikiIds =
        input.activeWikiIds !== undefined
          ? [...new Set(input.activeWikiIds)]
          : input.activeWikiId !== undefined && input.activeWikiId !== null
            ? [input.activeWikiId]
            : [];
      const wikiPageRows: ScopedWikiPage[] = [];
      for (const wikiId of wikiIds) {
        const rows = db
          .select({ page: wikiPages, taskPrivate: wikis.taskPrivate })
          .from(wikiPages)
          .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
          .where(
            and(
              eq(wikiPages.wikiId, wikiId),
              pageFilter,
              isNull(wikiPages.mergedIntoPageId),
            ),
          )
          .orderBy(asc(wikiPages.title))
          .all()
          .map(
            (row): ScopedWikiPage => ({
              ...withRedirects(db, row.page),
              scope: "wiki",
              wikiKind: row.taskPrivate ? "task" : "environment",
            }),
          );
        wikiPageRows.push(...rows);
      }
      return [...threadPages, ...taskPages, ...wikiPageRows];
    }),

  getPage: (
    pageId: string,
  ): Result.Result<WikiPageRow, WikiPageNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() => resolvePage(db, pageId)),
      Result.andThen((row) => requirePage(row, pageId)),
    ),

  /** ページと公開範囲（wiki / task / thread）および Wiki の種別を返す（#407、#550）。 */
  getPageWithScope: (
    pageId: string,
  ): Result.Result<ScopedWikiPage, WikiPageNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() => {
        const resolved = resolvePage(db, pageId);
        if (resolved === undefined) return undefined;
        const row = db
          .select({
            page: wikiPages,
            scope: wikis.scope,
            taskPrivate: wikis.taskPrivate,
            scopeGroupId: wikis.scopeGroupId,
            scopeTaskId: wikis.scopeTaskId,
          })
          .from(wikiPages)
          .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
          .where(eq(wikiPages.id, resolved.id))
          .get();
        return row === undefined
          ? undefined
          : ({
              ...withRedirects(db, row.page),
              scope: row.scope,
              scopeGroupId: row.scopeGroupId ?? undefined,
              scopeTaskId: row.scopeTaskId ?? undefined,
              ...(row.scope === "wiki"
                ? {
                    wikiKind: (row.taskPrivate
                      ? "task"
                      : "environment") as WikiKind,
                  }
                : {}),
            } satisfies ScopedWikiPage);
      }),
      Result.andThen((row) => requirePage(row, pageId)),
    ),

  mergedSources: (pageId: string) =>
    run(() => {
      const target = resolvePage(db, pageId);
      if (!target) return [];
      return activeNoteIds(db, target.id)
        .filter((id) => id !== target.id)
        .flatMap((id) => {
          const page = rawPage(db, id);
          return page
            ? [
                {
                  id,
                  title: page.title,
                  body: page.body,
                  aliases: page.aliases,
                  sourceChatId: page.sourceChatId,
                  sourceMessageId: page.sourceMessageId,
                },
              ]
            : [];
        });
    }),

  mergeCandidates: (
    sourceId: string,
  ): Result.Result<ResolvedWikiPage[], DatabaseError> =>
    run(() => {
      const source = rawPage(db, sourceId);
      if (!source || source.mergedIntoPageId !== null) return [];
      return db
        .select()
        .from(wikiPages)
        .where(
          and(
            eq(wikiPages.wikiId, source.wikiId),
            isNull(wikiPages.mergedIntoPageId),
          ),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .filter((page) => page.id !== sourceId)
        .map((page) => withRedirects(db, page));
    }),

  mergePreview: (sourceId: string, targetId: string) =>
    Result.try({
      try: () => mergePlan(db, sourceId, targetId),
      catch: (cause) =>
        cause instanceof WikiMergeError ? cause : new DatabaseError({ cause }),
    }),

  mergePages: (input: {
    sourceId: string;
    targetId: string;
    sourceUpdatedAt: number;
    targetUpdatedAt: number;
    body: string;
  }) =>
    Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            const plan = mergePlan(tx, input.sourceId, input.targetId);
            if (
              plan.source.updatedAt.getTime() !== input.sourceUpdatedAt ||
              plan.target.updatedAt.getTime() !== input.targetUpdatedAt
            )
              throw new WikiPageConflictError();
            if (plan.conflicts.length > 0)
              throw new WikiMergeError({
                detail:
                  "別名がほかのノートと競合しています。競合を解消してからマージしてください。",
              });
            if (input.body.length > 100_000)
              throw new WikiMergeError({
                detail: "統合後の本文は10万文字以内にしてください。",
              });
            const source = plan.source;
            const target = plan.target;
            const batchId = crypto.randomUUID();
            const savedTarget = tx
              .update(wikiPages)
              .set({
                aliases: plan.aliases,
                body: input.body,
                sections: reconcileSections(
                  target.id,
                  target.body,
                  target.sections,
                  input.body,
                ).sections,
                updatedAt: new Date(
                  Math.max(Date.now(), target.updatedAt.getTime() + 1),
                ),
              })
              .where(eq(wikiPages.id, target.id))
              .returning()
              .get();
            const savedSource = tx
              .update(wikiPages)
              .set({
                mergedIntoPageId: target.id,
                updatedAt: new Date(
                  Math.max(Date.now(), source.updatedAt.getTime() + 1),
                ),
              })
              .where(eq(wikiPages.id, source.id))
              .returning()
              .get();
            for (const row of [savedTarget, savedSource])
              recordVersion(tx, {
                pageId: row.id,
                wikiId: row.wikiId,
                state: row,
                deleted: false,
                change: USER_CHANGE,
                batchId,
              });
            return withRedirects(tx, savedTarget);
          },
          { behavior: "immediate" },
        ),
      catch: (cause) =>
        cause instanceof WikiMergeError ||
        cause instanceof WikiPageConflictError
          ? cause
          : new DatabaseError({ cause }),
    }),

  /** ページを作り、版を記録する（#166）。 */
  createPage: (
    input: WikiPageInput & { wikiId: string; id?: string },
    change: WikiChange = USER_CHANGE,
  ): Result.Result<WikiPageRow, DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const now = new Date();
        const id = input.id ?? crypto.randomUUID();
        const row = tx
          .insert(wikiPages)
          .values({
            id,
            wikiId: input.wikiId,
            title: input.title,
            aliases: input.aliases,
            body: input.body,
            sections: sectionStates(input.body, id),
            createdAt: now,
            updatedAt: now,
          })
          .returning()
          .get();
        recordVersion(tx, {
          wikiId: row.wikiId,
          pageId: row.id,
          state: row,
          deleted: false,
          change,
          batchId: change.batchId ?? crypto.randomUUID(),
        });
        return row;
      }),
    ),

  /** ページを書き換え、版を記録する（#166）。 */
  updatePage: (
    pageId: string,
    input: WikiPageInput,
    change: WikiChange = USER_CHANGE,
    expectedUpdatedAt?: number,
  ): Result.Result<
    WikiPageRow,
    WikiPageNotFoundError | WikiPageConflictError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const previous = tx
              .select()
              .from(wikiPages)
              .where(eq(wikiPages.id, pageId))
              .get();
            if (previous === undefined) return { status: "missing" } as const;
            if (previous.mergedIntoPageId !== null)
              return { status: "conflict" } as const;
            if (
              expectedUpdatedAt !== undefined &&
              previous.updatedAt.getTime() !== expectedUpdatedAt
            ) {
              return { status: "conflict" } as const;
            }
            const batchId = change.batchId ?? crypto.randomUUID();
            const reconciliation = reconcileSections(
              pageId,
              previous.body,
              previous.sections,
              input.body,
            );
            const rewrittenBody = rewriteSectionLinks(
              input.body,
              pageId,
              pageId,
              reconciliation.renames,
            );
            const row = tx
              .update(wikiPages)
              .set({
                ...input,
                body: rewrittenBody,
                sections: reconciliation.sections,
                updatedAt: new Date(
                  Math.max(Date.now(), previous.updatedAt.getTime() + 1),
                ),
              })
              .where(eq(wikiPages.id, pageId))
              .returning()
              .get();
            if (row === undefined) return { status: "missing" } as const;
            recordVersion(tx, {
              wikiId: row.wikiId,
              pageId: row.id,
              state: row,
              deleted: false,
              change,
              batchId,
            });
            if (reconciliation.renames.length > 0) {
              // 同じ Wiki の他ノートのみ更新。別 Wiki の参照は旧アンカーの別名で解決する。
              const sources = tx
                .select()
                .from(wikiPages)
                .where(
                  and(
                    eq(wikiPages.wikiId, row.wikiId),
                    isNull(wikiPages.mergedIntoPageId),
                  ),
                )
                .all();
              for (const source of sources) {
                if (source.id === pageId) continue;
                const body = rewriteSectionLinks(
                  source.body,
                  source.id,
                  pageId,
                  reconciliation.renames,
                );
                if (body === source.body) continue;
                const updated = tx
                  .update(wikiPages)
                  .set({
                    body,
                    sections: reconcileSections(
                      source.id,
                      source.body,
                      source.sections,
                      body,
                    ).sections,
                    updatedAt: new Date(
                      Math.max(Date.now(), source.updatedAt.getTime() + 1),
                    ),
                  })
                  .where(eq(wikiPages.id, source.id))
                  .returning()
                  .get();
                recordVersion(tx, {
                  wikiId: updated.wikiId,
                  pageId: updated.id,
                  state: updated,
                  deleted: false,
                  change,
                  batchId,
                });
              }
            }
            return { status: "saved", row } as const;
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen(
        (
          value,
        ): Result.Result<
          WikiPageRow,
          WikiPageNotFoundError | WikiPageConflictError
        > =>
          value.status === "conflict"
            ? Result.fail(new WikiPageConflictError())
            : value.status === "missing"
              ? Result.fail(new WikiPageNotFoundError({ pageId }))
              : Result.succeed(value.row),
      ),
    ),

  /**
   * 回答から取り出した用語のページを作る。タイトルか別名がすでにある語は作らない（既存のページを使う）。
   * 照合と作成を 1 つのトランザクションで同期的に行うので、並行・再試行でも重複しない。
   * 既存のページは書き換えない。作ったページを返す。
   * source は元の回答。Wiki ページから作ったときなど、回答が無ければ null。
   */
  createTermPages: (
    wikiId: string,
    candidates: readonly TermCandidate[],
    source: { chatId: string; messageId: string } | null,
    /** 版に残す出どころ（既定は回答からの自動作成）。作ったページはまとめて 1 つの変更にする。 */
    change: WikiChange = { actor: "auto" },
  ): Result.Result<WikiPageRow[], DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const batchId = change.batchId ?? crypto.randomUUID();
        const known = new Set(
          tx
            .select({ title: wikiPages.title, aliases: wikiPages.aliases })
            .from(wikiPages)
            .where(
              and(
                eq(wikiPages.wikiId, wikiId),
                isNull(wikiPages.mergedIntoPageId),
              ),
            )
            .all()
            .flatMap((page) => [page.title, ...page.aliases])
            .map(normalizeTerm),
        );
        const created: WikiPageRow[] = [];
        for (const candidate of candidates) {
          const names = [candidate.term, ...candidate.aliases].map(
            normalizeTerm,
          );
          if (names.some((name) => known.has(name))) {
            continue;
          }
          const now = new Date();
          created.push(
            tx
              .insert(wikiPages)
              .values({
                id: crypto.randomUUID(),
                wikiId,
                title: candidate.term,
                aliases: candidate.aliases,
                body: candidate.summary,
                origin: "auto",
                sourceChatId: source?.chatId ?? null,
                sourceMessageId: source?.messageId ?? null,
                createdAt: now,
                updatedAt: now,
              })
              .returning()
              .get(),
          );
          const page = created.at(-1);
          if (page !== undefined) {
            recordVersion(tx, {
              wikiId,
              pageId: page.id,
              state: page,
              deleted: false,
              change: {
                ...change,
                chatId: change.chatId ?? source?.chatId ?? null,
                messageId: change.messageId ?? source?.messageId ?? null,
              },
              batchId,
            });
          }
          for (const name of names) known.add(name);
        }
        return created;
      }),
    ),

  /** ページを消し、削除の版を記録する（版から復元できる。#166）。 */
  deletePage: (
    pageId: string,
    change: WikiChange = USER_CHANGE,
  ): Result.Result<WikiPageRow, WikiPageNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction((tx) => {
          const row = tx
            .delete(wikiPages)
            .where(
              and(eq(wikiPages.id, pageId), isNull(wikiPages.mergedIntoPageId)),
            )
            .returning()
            .get();
          if (row !== undefined) {
            recordVersion(tx, {
              wikiId: row.wikiId,
              pageId: row.id,
              state: row,
              deleted: true,
              change,
              batchId: change.batchId ?? crypto.randomUUID(),
            });
          }
          return row;
        }),
      ),
      Result.andThen((row) => requirePage(row, pageId)),
    ),
});

export type WikiRepository = ReturnType<typeof createWikiRepository>;
