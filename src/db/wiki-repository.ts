import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, asc, eq, inArray } from "drizzle-orm";
import { normalizeTerm, type TermCandidate } from "../wiki/terms.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  type WikiPageQaRow,
  type WikiPageRow,
  type WikiScope,
  wikiPageQas,
  wikiPages,
  wikis,
} from "./schema.ts";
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
export type ScopedWikiPage = WikiPageRow & {
  scope: WikiScope;
  wikiKind?: WikiKind | undefined;
};

/** Wiki ページの永続化。ページは Wiki（複数のタスクで共有できる）に属する。 */
export const createWikiRepository = (db: Db) => ({
  deleteQa: (taskId: string, pageId: string, qaId: string) =>
    Result.pipe(
      run(() =>
        db
          .delete(wikiPageQas)
          .where(
            and(
              eq(wikiPageQas.id, qaId),
              eq(wikiPageQas.taskId, taskId),
              eq(wikiPageQas.wikiPageId, pageId),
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
            eq(wikiPageQas.wikiPageId, wikiPageId),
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
  listPages: (wikiId: string): Result.Result<WikiPageRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(wikiPages)
        .where(eq(wikiPages.wikiId, wikiId))
        .orderBy(asc(wikiPages.title))
        .all(),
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
  ): Result.Result<WikiPageRow[], DatabaseError> =>
    run(() =>
      db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(and(eq(wikis.scope, "thread"), eq(wikis.scopeGroupId, groupId)))
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row) => row.page),
    ),

  /** タスク限定ノート一覧（タイトル順。#407）。 */
  listTaskScopePages: (
    taskId: string,
  ): Result.Result<WikiPageRow[], DatabaseError> =>
    run(() =>
      db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(and(eq(wikis.scope, "task"), eq(wikis.scopeTaskId, taskId)))
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row) => row.page),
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
          : inArray(wikiPages.id, input.pageIds);
      const threadPages = db
        .select({ page: wikiPages })
        .from(wikiPages)
        .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
        .where(
          and(
            eq(wikis.scope, "thread"),
            eq(wikis.scopeGroupId, input.groupId),
            pageFilter,
          ),
        )
        .orderBy(asc(wikiPages.title))
        .all()
        .map((row): ScopedWikiPage => ({ ...row.page, scope: "thread" }));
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
                ),
              )
              .orderBy(asc(wikiPages.title))
              .all()
              .map((row): ScopedWikiPage => ({ ...row.page, scope: "task" }));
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
          .where(and(eq(wikiPages.wikiId, wikiId), pageFilter))
          .orderBy(asc(wikiPages.title))
          .all()
          .map(
            (row): ScopedWikiPage => ({
              ...row.page,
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
      run(() =>
        db.select().from(wikiPages).where(eq(wikiPages.id, pageId)).get(),
      ),
      Result.andThen((row) => requirePage(row, pageId)),
    ),

  /** ページと公開範囲（wiki / task / thread）および Wiki の種別を返す（#407、#550）。 */
  getPageWithScope: (
    pageId: string,
  ): Result.Result<ScopedWikiPage, WikiPageNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() => {
        const row = db
          .select({
            page: wikiPages,
            scope: wikis.scope,
            taskPrivate: wikis.taskPrivate,
          })
          .from(wikiPages)
          .innerJoin(wikis, eq(wikis.id, wikiPages.wikiId))
          .where(eq(wikiPages.id, pageId))
          .get();
        return row === undefined
          ? undefined
          : ({
              ...row.page,
              scope: row.scope,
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

  /** ページを作り、版を記録する（#166）。 */
  createPage: (
    input: WikiPageInput & { wikiId: string; id?: string },
    change: WikiChange = USER_CHANGE,
  ): Result.Result<WikiPageRow, DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const now = new Date();
        const row = tx
          .insert(wikiPages)
          .values({
            id: input.id ?? crypto.randomUUID(),
            wikiId: input.wikiId,
            title: input.title,
            aliases: input.aliases,
            body: input.body,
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
            if (
              expectedUpdatedAt !== undefined &&
              previous.updatedAt.getTime() !== expectedUpdatedAt
            ) {
              return { status: "conflict" } as const;
            }
            const row = tx
              .update(wikiPages)
              .set({
                ...input,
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
              batchId: change.batchId ?? crypto.randomUUID(),
            });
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
            .where(eq(wikiPages.wikiId, wikiId))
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
            .where(eq(wikiPages.id, pageId))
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
