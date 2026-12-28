/**
 * 使用量の記録（#489）の読み書き。
 */
import { Result } from "@praha/byethrow";
import { and, desc, eq, gte, isNotNull, lt, sql } from "drizzle-orm";
import type { UsageKind } from "../usage/kinds.ts";
import {
  summarizeToolUsage,
  type ToolUsageRecord,
} from "../usage/tool-usage.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  chats,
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
  // 所属元はサイドバーと同じ。分岐が引き継いだメッセージは分岐元だけで数える。
  toolUsage: (since: Date) =>
    run(() =>
      summarizeToolUsage(
        db.all<ToolUsageRecord>(sql`
    WITH active AS (
      SELECT m.chat_id, m.parts, c.task_id, c.group_id
      FROM messages m JOIN chats c ON c.id = m.chat_id
      WHERE m.role = 'assistant' AND m.seq >= c.inherited_count AND m.created_at >= ${since.getTime()}
    ), routine_groups AS (
      SELECT DISTINCT rr.chat_id FROM routine_runs rr JOIN routines r ON r.id = rr.routine_id
      WHERE r.target_chat_id IS NULL OR r.target_chat_id != rr.chat_id
    )
    SELECT a.chat_id AS chatId,
      CASE WHEN a.task_id IS NOT NULL THEN 'task' WHEN rg.chat_id IS NOT NULL THEN 'routine' ELSE 'unassigned' END AS origin,
      json_extract(p.value, '$.toolName') AS tool,
      CASE WHEN json_extract(p.value, '$.toolName') = 'ToolSearch'
        AND json_extract(p.value, '$.state') = 'output-available'
        AND json_type(p.value, '$.output') = 'text' THEN json_extract(p.value, '$.output') END AS output
    FROM active a LEFT JOIN routine_groups rg ON rg.chat_id = a.group_id
    LEFT JOIN json_each(a.parts) p ON json_extract(p.value, '$.type') = 'dynamic-tool'
      AND json_type(p.value, '$.toolName') = 'text'
      AND json_extract(p.value, '$.state') != 'input-streaming'
  `),
      ),
    ),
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
   * 会話の回答の処理の種類。タスク管理スレッドか、ふつうの会話か。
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
      return {
        kind: "chat" as const,
        taskId: chat.taskId,
      };
    }),
});

export type UsageRepository = ReturnType<typeof createUsageRepository>;
