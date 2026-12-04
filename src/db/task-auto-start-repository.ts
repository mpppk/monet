/**
 * MCP で作ったタスクの、作成時の作業の開始（#503）の永続化。
 * `monet mcp`（別のプロセス）が待ちの行を作り、monet のサーバが拾って始める。
 */
import { Result } from "@praha/byethrow";
import { and, eq, inArray } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  type TaskAutoStartRow,
  type TaskAutoStartVia,
  taskAutoStarts,
} from "./schema.ts";

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

export const createTaskAutoStartRepository = (db: Db) => ({
  /**
   * 作業の開始を待ちに入れる。すでに行があれば（送り直し・再試行）作り直さずにそれを返す。
   */
  request: (taskId: string): Result.Result<TaskAutoStartRow, DatabaseError> =>
    run(() => {
      const now = new Date();
      db.insert(taskAutoStarts)
        .values({ taskId, state: "pending", createdAt: now, updatedAt: now })
        .onConflictDoNothing()
        .run();
      const row = db
        .select()
        .from(taskAutoStarts)
        .where(eq(taskAutoStarts.taskId, taskId))
        .get();
      if (row === undefined) throw new Error(`task_auto_starts: ${taskId}`);
      return row;
    }),

  get: (
    taskId: string,
  ): Result.Result<TaskAutoStartRow | undefined, DatabaseError> =>
    run(() =>
      db
        .select()
        .from(taskAutoStarts)
        .where(eq(taskAutoStarts.taskId, taskId))
        .get(),
    ),

  /** すべての行（タスクの一覧に添える）。 */
  list: (): Result.Result<TaskAutoStartRow[], DatabaseError> =>
    run(() => db.select().from(taskAutoStarts).all()),

  /** 始めるのを待っているタスク（古い順）。 */
  listPending: (): Result.Result<string[], DatabaseError> =>
    run(() =>
      db
        .select({ taskId: taskAutoStarts.taskId })
        .from(taskAutoStarts)
        .where(eq(taskAutoStarts.state, "pending"))
        .orderBy(taskAutoStarts.createdAt)
        .all()
        .map((row) => row.taskId),
    ),

  /**
   * 待ちの行を「始めている」にする。ほかが先に取っていたら（待ちでなければ）undefined。
   * 条件付きの更新なので、同じタスクを 2 回始めない。
   */
  claim: (
    taskId: string,
    via: TaskAutoStartVia,
  ): Result.Result<TaskAutoStartRow | undefined, DatabaseError> =>
    run(() =>
      db
        .update(taskAutoStarts)
        .set({ state: "starting", via, updatedAt: new Date() })
        .where(
          and(
            eq(taskAutoStarts.taskId, taskId),
            eq(taskAutoStarts.state, "pending"),
          ),
        )
        .returning()
        .get(),
    ),

  /** 同時生成の上限などで、今は始められなかった。待ちに戻して、あとで始め直す。 */
  release: (taskId: string): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(taskAutoStarts)
        .set({ state: "pending", updatedAt: new Date() })
        .where(
          and(
            eq(taskAutoStarts.taskId, taskId),
            eq(taskAutoStarts.state, "starting"),
          ),
        )
        .run();
    }),

  started: (
    taskId: string,
    result: { chatId: string; actionTitle?: string | undefined },
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(taskAutoStarts)
        .set({
          state: "started",
          chatId: result.chatId,
          actionTitle: result.actionTitle ?? null,
          reason: null,
          updatedAt: new Date(),
        })
        .where(eq(taskAutoStarts.taskId, taskId))
        .run();
    }),

  failed: (
    taskId: string,
    reason: string,
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(taskAutoStarts)
        .set({ state: "failed", reason, updatedAt: new Date() })
        .where(eq(taskAutoStarts.taskId, taskId))
        .run();
    }),

  /**
   * サーバの起動時に、前のサーバが始めている途中で止まった行を待ちに戻す（始め直す）。
   */
  resetStarting: (): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(taskAutoStarts)
        .set({ state: "pending", updatedAt: new Date() })
        .where(eq(taskAutoStarts.state, "starting"))
        .run();
    }),

  /** 結果の知らせを閉じる（始めた・始められなかった行だけ消す）。 */
  dismiss: (taskId: string): Result.Result<void, DatabaseError> =>
    run(() => {
      db.delete(taskAutoStarts)
        .where(
          and(
            eq(taskAutoStarts.taskId, taskId),
            inArray(taskAutoStarts.state, ["started", "failed"]),
          ),
        )
        .run();
    }),
});

export type TaskAutoStartRepository = ReturnType<
  typeof createTaskAutoStartRepository
>;
