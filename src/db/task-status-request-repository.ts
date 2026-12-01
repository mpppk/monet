import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  type TaskStatus,
  type TaskStatusRequestRow,
  type TaskStatusRequestState,
  taskStatusRequests,
} from "./schema.ts";

/** 同じタスクに、処理中（予約・送信済み）の変更の依頼がすでにある（#372）。 */
export class TaskStatusRequestPendingError extends ErrorFactory({
  name: "TaskStatusRequestPendingError",
  message:
    "このタスクの進捗の状態は、すでに変更を依頼しています。結果が出るか、取り消してから依頼してください。",
}) {}

export class TaskStatusRequestNotFoundError extends ErrorFactory({
  name: "TaskStatusRequestNotFoundError",
  message: (fields) => `Task status request not found: ${fields.requestId}`,
  fields: ErrorFactory.fields<{ requestId: string }>(),
}) {}

/** 処理中（結果が出ていない）の依頼の状態。 */
export const ACTIVE_STATUS_REQUEST_STATES: readonly TaskStatusRequestState[] = [
  "queued",
  "sent",
];

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

const isUniqueViolation = (cause: unknown): boolean =>
  cause instanceof Error &&
  /UNIQUE constraint failed: task_status_requests\.task_id/.test(cause.message);

/** 進捗の状態の変更の依頼（#372）の永続化。 */
export const createTaskStatusRequestRepository = (db: Db) => {
  /**
   * 状態を変える。from の状態のときだけ変え、変えた行を返す（変わらなければ undefined）。
   * 同じ依頼に結果を二度付けないため。
   */
  const transition = (
    id: string,
    from: readonly TaskStatusRequestState[],
    to: TaskStatusRequestState,
    now: Date,
  ): Result.Result<TaskStatusRequestRow | undefined, DatabaseError> =>
    run(() =>
      db
        .update(taskStatusRequests)
        .set({
          state: to,
          ...(to === "applied" || to === "failed" || to === "cancelled"
            ? { resolvedAt: now }
            : {}),
        })
        .where(
          and(
            eq(taskStatusRequests.id, id),
            inArray(taskStatusRequests.state, [...from]),
          ),
        )
        .returning()
        .get(),
    );

  return {
    /** 依頼を作る（予約に積んだ状態）。同じタスクに処理中の依頼があれば TaskStatusRequestPendingError。 */
    create: (input: {
      id: string;
      taskId: string;
      fromStatus: TaskStatus;
      toStatus: TaskStatus;
      reason: string;
      chatId: string;
      now?: Date;
    }): Result.Result<
      TaskStatusRequestRow,
      TaskStatusRequestPendingError | DatabaseError
    > => {
      try {
        const { now = new Date(), ...values } = input;
        return Result.succeed(
          db.transaction((tx) => {
            // 前の失敗の表示は、新しく依頼したら閉じる
            tx.update(taskStatusRequests)
              .set({ dismissedAt: now })
              .where(
                and(
                  eq(taskStatusRequests.taskId, input.taskId),
                  eq(taskStatusRequests.state, "failed"),
                  isNull(taskStatusRequests.dismissedAt),
                ),
              )
              .run();
            return tx
              .insert(taskStatusRequests)
              .values({ ...values, state: "queued", createdAt: now })
              .returning()
              .get();
          }),
        );
      } catch (cause) {
        return Result.fail(
          isUniqueViolation(cause)
            ? new TaskStatusRequestPendingError({ cause })
            : new DatabaseError({ cause }),
        );
      }
    },

    get: (
      id: string,
    ): Result.Result<
      TaskStatusRequestRow,
      TaskStatusRequestNotFoundError | DatabaseError
    > =>
      Result.pipe(
        run(() =>
          db
            .select()
            .from(taskStatusRequests)
            .where(eq(taskStatusRequests.id, id))
            .get(),
        ),
        Result.andThen((row) =>
          row === undefined
            ? Result.fail(new TaskStatusRequestNotFoundError({ requestId: id }))
            : Result.succeed(row),
        ),
      ),

    /** タスクの処理中の依頼（無ければ undefined）。 */
    activeForTask: (
      taskId: string,
    ): Result.Result<TaskStatusRequestRow | undefined, DatabaseError> =>
      run(() =>
        db
          .select()
          .from(taskStatusRequests)
          .where(
            and(
              eq(taskStatusRequests.taskId, taskId),
              inArray(taskStatusRequests.state, [
                ...ACTIVE_STATUS_REQUEST_STATES,
              ]),
            ),
          )
          .get(),
      ),

    /**
     * 画面に出す依頼（タスクごとに 1 件）。処理中の依頼か、閉じていない失敗。
     * 新しく依頼すると前の失敗は閉じるので、タスクごとに多くても 1 件ずつになる。
     */
    listShown: (): Result.Result<TaskStatusRequestRow[], DatabaseError> =>
      run(() =>
        db
          .select()
          .from(taskStatusRequests)
          .where(
            or(
              inArray(taskStatusRequests.state, [
                ...ACTIVE_STATUS_REQUEST_STATES,
              ]),
              and(
                eq(taskStatusRequests.state, "failed"),
                isNull(taskStatusRequests.dismissedAt),
              ),
            ),
          )
          .orderBy(desc(taskStatusRequests.createdAt))
          .all(),
      ),

    /** 会話（タスク管理スレッド）に送った依頼のうち、指定の状態のもの。 */
    listForChat: (
      chatId: string,
      states: readonly TaskStatusRequestState[],
    ): Result.Result<TaskStatusRequestRow[], DatabaseError> =>
      run(() =>
        db
          .select()
          .from(taskStatusRequests)
          .where(
            and(
              eq(taskStatusRequests.chatId, chatId),
              inArray(taskStatusRequests.state, [...states]),
            ),
          )
          .orderBy(desc(taskStatusRequests.createdAt))
          .all(),
      ),

    /** 指定の状態の依頼（起動時の復元に使う）。 */
    listByState: (
      states: readonly TaskStatusRequestState[],
    ): Result.Result<TaskStatusRequestRow[], DatabaseError> =>
      run(() =>
        db
          .select()
          .from(taskStatusRequests)
          .where(inArray(taskStatusRequests.state, [...states]))
          .all(),
      ),

    transition: (
      id: string,
      from: readonly TaskStatusRequestState[],
      to: TaskStatusRequestState,
      now: Date = new Date(),
    ) => transition(id, from, to, now),

    /** 失敗の表示を閉じる。 */
    dismiss: (
      id: string,
      now: Date = new Date(),
    ): Result.Result<TaskStatusRequestRow | undefined, DatabaseError> =>
      run(() =>
        db
          .update(taskStatusRequests)
          .set({ dismissedAt: now })
          .where(
            and(
              eq(taskStatusRequests.id, id),
              eq(taskStatusRequests.state, "failed"),
            ),
          )
          .returning()
          .get(),
      ),
  };
};

export type TaskStatusRequestRepository = ReturnType<
  typeof createTaskStatusRequestRepository
>;
