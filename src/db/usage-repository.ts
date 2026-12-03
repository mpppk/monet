/**
 * 使用量の記録（#489）の読み書き。
 */
import { Result } from "@praha/byethrow";
import { and, desc, eq, gte, isNotNull, lt } from "drizzle-orm";
import type { UsageKind } from "../usage/kinds.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  chats,
  goalRuns,
  type UsageAmount,
  type UsageRecordRow,
  usageRecords,
} from "./schema.ts";

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

export type NewUsageRecord = {
  kind: UsageKind;
  agent: string;
  taskId: string | null;
  chatId: string | null;
  models: Record<string, UsageAmount>;
  sessionId?: string | null | undefined;
  assistantUuid?: string | null | undefined;
  totals?: Record<string, UsageAmount> | null | undefined;
  createdAt?: Date | undefined;
};

export const createUsageRepository = (db: Db) => ({
  record: (
    input: NewUsageRecord,
  ): Result.Result<UsageRecordRow, DatabaseError> =>
    run(() =>
      db
        .insert(usageRecords)
        .values({
          id: crypto.randomUUID(),
          createdAt: input.createdAt ?? new Date(),
          kind: input.kind,
          agent: input.agent,
          taskId: input.taskId,
          chatId: input.chatId,
          models: input.models,
          sessionId: input.sessionId ?? null,
          assistantUuid: input.assistantUuid ?? null,
          totals: input.totals ?? null,
        })
        .returning()
        .get(),
    ),

  /**
   * セッションの累計（resume・fork したときの差の基準）。assistantUuid があれば、その回答を終えた時点の累計
   * （fork の分岐点）。無ければ最後に記録した累計。記録が無ければ undefined。
   */
  totalsOf: (
    sessionId: string,
    assistantUuid?: string | undefined,
  ): Result.Result<Record<string, UsageAmount> | undefined, DatabaseError> =>
    run(
      () =>
        db
          .select({ totals: usageRecords.totals })
          .from(usageRecords)
          .where(
            and(
              eq(usageRecords.sessionId, sessionId),
              isNotNull(usageRecords.totals),
              ...(assistantUuid === undefined
                ? []
                : [eq(usageRecords.assistantUuid, assistantUuid)]),
            ),
          )
          .orderBy(desc(usageRecords.createdAt))
          .limit(1)
          .get()?.totals ?? undefined,
    ),

  /** since 以降の記録（古い順）。 */
  listSince: (since: Date): Result.Result<UsageRecordRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(usageRecords)
        .where(gte(usageRecords.createdAt, since))
        .orderBy(usageRecords.createdAt)
        .all(),
    ),

  /** before より古い記録を消す。消した数を返す。 */
  pruneBefore: (before: Date): Result.Result<number, DatabaseError> =>
    run(
      () =>
        db
          .delete(usageRecords)
          .where(lt(usageRecords.createdAt, before))
          .returning({ id: usageRecords.id })
          .all().length,
    ),

  /**
   * 会話の回答の処理の種類。タスク管理スレッドか、ゴールの実行のスレッドか、ふつうの会話か。
   * あわせて、会話の属するタスクを返す。
   */
  conversationOf: (
    chatId: string,
  ): Result.Result<
    { kind: UsageKind; taskId: string | null } | undefined,
    DatabaseError
  > =>
    run(() => {
      const chat = db
        .select({ taskId: chats.taskId, managesTaskId: chats.managesTaskId })
        .from(chats)
        .where(eq(chats.id, chatId))
        .get();
      if (chat === undefined) return undefined;
      if (chat.managesTaskId !== null) {
        return { kind: "task-manager" as const, taskId: chat.taskId };
      }
      const goal = db
        .select({ id: goalRuns.id })
        .from(goalRuns)
        .where(eq(goalRuns.chatId, chatId))
        .limit(1)
        .get();
      return {
        kind: goal === undefined ? ("chat" as const) : ("goal" as const),
        taskId: chat.taskId,
      };
    }),
});

export type UsageRepository = ReturnType<typeof createUsageRepository>;
