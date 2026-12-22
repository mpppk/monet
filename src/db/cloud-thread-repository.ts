import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, asc, desc, eq, isNull, or } from "drizzle-orm";
import type { CloudSendResult } from "../claude/cloud-thread.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { cloudThreadSends, cloudThreads, tasks } from "./schema.ts";

export class CloudThreadError extends ErrorFactory({
  name: "CloudThreadError",
  message: ({ reason }) => reason,
  fields: ErrorFactory.fields<{ reason: string }>(),
}) {}
const error = (reason: string) => new CloudThreadError({ reason });
const attempt = <T>(fn: () => T) =>
  Result.try({
    try: fn,
    catch: (cause) =>
      cause instanceof CloudThreadError ? cause : new DatabaseError({ cause }),
  });
export type CloudThreadScope = { environmentId: string; taskId: string | null };
const scopeWhere = (scope: CloudThreadScope) =>
  and(
    eq(cloudThreads.environmentId, scope.environmentId),
    scope.taskId === null
      ? isNull(cloudThreads.taskId)
      : eq(cloudThreads.taskId, scope.taskId),
  );
type QueryDb = Pick<Db, "select">;
const validateScope = (db: QueryDb, scope: CloudThreadScope) => {
  if (
    scope.taskId !== null &&
    !db
      .select({ id: tasks.id })
      .from(tasks)
      .where(
        and(
          eq(tasks.id, scope.taskId),
          eq(tasks.environmentId, scope.environmentId),
        ),
      )
      .get()
  )
    throw error("タスクの所属環境が変更されました。画面を開き直してください。");
};
const findThread = (db: QueryDb, scope: CloudThreadScope, id: string) => {
  validateScope(db, scope);
  const thread = db
    .select()
    .from(cloudThreads)
    .where(and(scopeWhere(scope), eq(cloudThreads.id, id)))
    .get();
  if (!thread) throw error("この所属範囲にクラウドスレッドがありません。");
  return thread;
};

export const createCloudThreadRepository = (db: Db) => ({
  /** サイドバーの所有者向け一覧。外部ID・質問・送信結果は返さない。 */
  index: () =>
    attempt(() =>
      db
        .select({
          id: cloudThreads.id,
          environmentId: cloudThreads.environmentId,
          taskId: cloudThreads.taskId,
          title: cloudThreads.title,
          updatedAt: cloudThreads.updatedAt,
        })
        .from(cloudThreads)
        .orderBy(desc(cloudThreads.updatedAt))
        .all(),
    ),

  list: (scope: CloudThreadScope) =>
    attempt(() => {
      validateScope(db, scope);
      return db
        .select()
        .from(cloudThreads)
        .where(scopeWhere(scope))
        .orderBy(desc(cloudThreads.updatedAt))
        .all();
    }),
  register: (scope: CloudThreadScope, sessionId: string, title: string) =>
    attempt(() =>
      db.transaction(
        (tx) => {
          validateScope(tx, scope);
          const existing = tx
            .select()
            .from(cloudThreads)
            .where(
              and(
                scopeWhere(scope),
                or(
                  eq(cloudThreads.sessionId, sessionId),
                  eq(cloudThreads.canonicalId, sessionId),
                ),
              ),
            )
            .orderBy(desc(cloudThreads.updatedAt), asc(cloudThreads.id))
            .get();
          if (existing) return existing;
          const now = new Date();
          return tx
            .insert(cloudThreads)
            .values({
              id: crypto.randomUUID(),
              ...scope,
              sessionId,
              title,
              canonicalId: sessionId.startsWith("session_") ? sessionId : null,
              createdAt: now,
              updatedAt: now,
            })
            .returning()
            .get();
        },
        { behavior: "immediate" },
      ),
    ),
  get: (scope: CloudThreadScope, id: string) =>
    attempt(() => {
      const thread = findThread(db, scope, id);
      const sends = db
        .select()
        .from(cloudThreadSends)
        .where(eq(cloudThreadSends.threadId, id))
        .orderBy(asc(cloudThreadSends.createdAt), asc(cloudThreadSends.id))
        .all();
      return { thread, sends };
    }),
  beginSend: (
    scope: CloudThreadScope,
    id: string,
    requestId: string,
    question: string,
  ) =>
    attempt(() =>
      db.transaction((tx) => {
        const thread = findThread(tx, scope, id);
        const prior = tx
          .select()
          .from(cloudThreadSends)
          .where(eq(cloudThreadSends.id, requestId))
          .get();
        if (prior) {
          if (prior.threadId !== id || prior.question !== question)
            throw error("送信IDが既に使われています。");
          return { thread, send: prior, started: false };
        }
        if (
          tx
            .select()
            .from(cloudThreadSends)
            .where(
              and(
                eq(cloudThreadSends.threadId, id),
                eq(cloudThreadSends.status, "pending"),
              ),
            )
            .get()
        )
          throw error("送信確認中です。完了するまでお待ちください。");
        const now = new Date();
        const send = tx
          .insert(cloudThreadSends)
          .values({
            id: requestId,
            threadId: id,
            question,
            status: "pending",
            createdAt: now,
          })
          .returning()
          .get();
        tx.update(cloudThreads)
          .set({ updatedAt: now })
          .where(eq(cloudThreads.id, id))
          .run();
        return { thread, send, started: true };
      }),
    ),
  finishSend: (id: string, requestId: string, result: CloudSendResult) =>
    attempt(() =>
      db.transaction((tx) => {
        const send = tx
          .update(cloudThreadSends)
          .set({
            status: result.status,
            reason: result.status === "submitted" ? null : result.reason,
          })
          .where(
            and(
              eq(cloudThreadSends.id, requestId),
              eq(cloudThreadSends.threadId, id),
              eq(cloudThreadSends.status, "pending"),
            ),
          )
          .returning()
          .get();
        if (!send)
          throw error(
            "送信記録を更新できませんでした。クラウド側を確認してください。",
          );
        if (result.status === "submitted")
          tx.update(cloudThreads)
            .set({ canonicalId: result.canonicalId, updatedAt: new Date() })
            .where(eq(cloudThreads.id, id))
            .run();
        return send;
      }),
    ),
  /** 再起動しても送信結果を偽らず、絶対に自動再送しない。 */
  recover: () =>
    attempt(() =>
      db
        .update(cloudThreadSends)
        .set({
          status: "unknown",
          reason:
            "monetが送信確認中に終了しました。再送前にクラウド側を確認してください。",
        })
        .where(eq(cloudThreadSends.status, "pending"))
        .run(),
    ),
  remove: (scope: CloudThreadScope, id: string) =>
    attempt(() =>
      db.transaction((tx) => {
        findThread(tx, scope, id);
        if (
          tx
            .select()
            .from(cloudThreadSends)
            .where(
              and(
                eq(cloudThreadSends.threadId, id),
                eq(cloudThreadSends.status, "pending"),
              ),
            )
            .get()
        )
          throw error("送信確認中は登録を解除できません。");
        tx.delete(cloudThreads)
          .where(and(scopeWhere(scope), eq(cloudThreads.id, id)))
          .run();
        return true;
      }),
    ),
});
export type CloudThreadRepository = ReturnType<
  typeof createCloudThreadRepository
>;
