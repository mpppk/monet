/**
 * 推奨アクションの履歴（#508）。作った候補を上書きせずに残し、どの候補をいつ・どの会話で実行したかを記録する。
 * 今の候補の表示と、作り直すかの判断には使わない（task_recommendations・chat_recommendations を使う）。
 */
import { Result } from "@praha/byethrow";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  type RecommendationHistoryRow,
  type RecommendationHistoryStatus,
  type RecommendationKind,
  type RecommendedAction,
  recommendationHistory,
  recommendationRuns,
} from "./schema.ts";

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

/** 候補を実行した記録。送り先の会話を削除したら chatId は null。 */
export type RecommendationRun = {
  chatId: string | null;
  executedAt: Date;
};

/** 履歴の 1 行と、候補ごとの実行の記録（実行していない候補は空）。 */
export type RecommendationHistoryEntry = RecommendationHistoryRow & {
  runs: Record<string, RecommendationRun[]>;
};

export const createRecommendationHistoryRepository = (db: Db) => ({
  /** 作った候補または失敗の記録を履歴に追記し、履歴 ID を返す（0 件でも残す）。 */
  append: (entry: {
    kind: RecommendationKind;
    taskId: string | null;
    chatId: string | null;
    basis: string;
    actions: RecommendedAction[];
    /** 候補を生成した呼び出しで実際に使ったモデル ID（不明・未記録なら null。#612）。 */
    model?: string | null;
    /** 候補を生成したプロンプトテンプレートのバージョン（不明・未記録なら null。#612）。 */
    promptVersion?: string | null;
    /** 成否（省略時は `succeeded`。#790）。 */
    status?: RecommendationHistoryStatus;
    /** 失敗した理由（成功時は null。#790）。 */
    error?: string | null;
    /** モデルが返した生の出力（読めなかったときの原因調査用。#790）。 */
    rawOutput?: string | null;
    generatedAt: Date;
  }): Result.Result<string, DatabaseError> =>
    run(() => {
      const id = crypto.randomUUID();
      db.insert(recommendationHistory)
        .values({
          id,
          kind: entry.kind,
          taskId: entry.taskId,
          chatId: entry.chatId,
          basis: entry.basis,
          actions: entry.actions,
          model: entry.model ?? null,
          promptVersion: entry.promptVersion ?? null,
          status: entry.status ?? "succeeded",
          error: entry.error ?? null,
          rawOutput: entry.rawOutput ?? null,
          generatedAt: entry.generatedAt,
        })
        .run();
      return id;
    }),

  /** 履歴 ID から 1 件取得する（失敗した行も含む。#790）。 */
  findById: (
    id: string,
  ): Result.Result<RecommendationHistoryRow | undefined, DatabaseError> =>
    run(() =>
      db
        .select()
        .from(recommendationHistory)
        .where(eq(recommendationHistory.id, id))
        .get(),
    ),

  /** 候補 id から、その候補を作った履歴の行を 1 件探す（成功した行のみ。無ければ undefined）。 */
  findByActionId: (
    actionId: string,
  ): Result.Result<RecommendationHistoryRow | undefined, DatabaseError> =>
    run(() =>
      db
        .select()
        .from(recommendationHistory)
        .where(
          and(
            eq(recommendationHistory.status, "succeeded"),
            sql`exists (select 1 from json_each(${recommendationHistory.actions}) where json_extract(value, '$.id') = ${actionId})`,
          ),
        )
        .orderBy(desc(recommendationHistory.generatedAt))
        .limit(1)
        .get(),
    ),

  /**
   * 候補を実行したことを記録する。候補の id から、その候補を作った履歴の行（成功した行のみ）を探して書き込む。
   * 履歴に無い候補（履歴を残す前に作った候補など）なら記録せずに false を返す。
   */
  recordRun: (
    actionId: string,
    chatId: string | null,
    executedAt = new Date(),
  ): Result.Result<boolean, DatabaseError> =>
    run(() => {
      const found = db
        .select({ id: recommendationHistory.id })
        .from(recommendationHistory)
        .where(
          and(
            eq(recommendationHistory.status, "succeeded"),
            sql`exists (select 1 from json_each(${recommendationHistory.actions}) where json_extract(value, '$.id') = ${actionId})`,
          ),
        )
        .orderBy(desc(recommendationHistory.generatedAt))
        .limit(1)
        .get();
      if (found === undefined) return false;
      db.insert(recommendationRuns)
        .values({
          id: crypto.randomUUID(),
          historyId: found.id,
          actionId,
          chatId,
          executedAt,
        })
        .run();
      return true;
    }),

  /**
   * タスク（タスク概要の推奨アクション）か会話（スレッドの推奨アクション）の履歴（成功した行のみ）。古い順。
   */
  list: (
    target: { kind: "task"; taskId: string } | { kind: "chat"; chatId: string },
  ): Result.Result<RecommendationHistoryEntry[], DatabaseError> =>
    run(() => {
      const rows = db
        .select()
        .from(recommendationHistory)
        .where(
          target.kind === "task"
            ? and(
                eq(recommendationHistory.kind, "task"),
                eq(recommendationHistory.taskId, target.taskId),
                eq(recommendationHistory.status, "succeeded"),
              )
            : and(
                eq(recommendationHistory.kind, "chat"),
                eq(recommendationHistory.chatId, target.chatId),
                eq(recommendationHistory.status, "succeeded"),
              ),
        )
        .orderBy(asc(recommendationHistory.generatedAt))
        .all();
      const runs =
        rows.length === 0
          ? []
          : db
              .select()
              .from(recommendationRuns)
              .where(
                inArray(
                  recommendationRuns.historyId,
                  rows.map((row) => row.id),
                ),
              )
              .orderBy(asc(recommendationRuns.executedAt))
              .all();
      return rows.map((row) => {
        const byAction: Record<string, RecommendationRun[]> = {};
        for (const item of runs) {
          if (item.historyId !== row.id) continue;
          const entry = { chatId: item.chatId, executedAt: item.executedAt };
          const existing = byAction[item.actionId];
          if (existing === undefined) byAction[item.actionId] = [entry];
          else existing.push(entry);
        }
        return { ...row, runs: byAction };
      });
    }),
});

export type RecommendationHistoryRepository = ReturnType<
  typeof createRecommendationHistoryRepository
>;
