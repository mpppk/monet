/**
 * 推奨アクションへのフィードバック（#611）。
 * 各候補に対して「どう提案してほしかったか」を保存し、既存の提案履歴（#508・#612）とひも付けて
 * 対象タスク・スレッド・当時の提案内容・モデル ID・プロンプトバージョンを並べて振り返られるようにする。
 * 履歴が無い既存候補でも、送信時の提案内容をそのまま保存する。
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, desc, eq, type SQL } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { createRecommendationHistoryRepository } from "./recommendation-history-repository.ts";
import {
  chats,
  type RecommendationKind,
  type RecommendedAction,
  recommendationFeedback,
  recommendationHistory,
  tasks,
} from "./schema.ts";

export class EmptyFeedbackCommentError extends ErrorFactory({
  name: "EmptyFeedbackCommentError",
  message: "フィードバックの内容を入力してください。",
}) {}

export type RecommendationFeedbackError =
  | EmptyFeedbackCommentError
  | DatabaseError;

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

/** 振り返り画面に返すフィードバック 1 件分（元の提案内容・対象・履歴メタデータ付き）。 */
export type RecommendationFeedbackEntry = {
  id: string;
  kind: RecommendationKind;
  historyId: string | null;
  actionId: string;
  taskId: string | null;
  taskName: string | null;
  chatId: string | null;
  chatTitle: string | null;
  actionTitle: string;
  actionPrompt: string;
  actionReason: string | null;
  comment: string;
  createdAt: Date;
  generatedAt: Date | null;
  /** 対応する提案履歴に記録されたモデル ID（履歴なし・未記録なら null。#612）。 */
  model: string | null;
  /** 対応する提案履歴に記録されたプロンプトバージョン（履歴なし・未記録なら null。#612）。 */
  promptVersion: string | null;
};

export type SubmitRecommendationFeedbackInput = {
  kind: RecommendationKind;
  taskId?: string | null;
  chatId?: string | null;
  action: RecommendedAction;
  comment: string;
  createdAt?: Date;
};

export type ListRecommendationFeedbackFilter = {
  kind?: RecommendationKind;
  taskId?: string;
  chatId?: string;
};

export const createRecommendationFeedbackRepository = (db: Db) => {
  const historyRepo = createRecommendationHistoryRepository(db);

  const selectJoined = (conditions: SQL[]) =>
    db
      .select({
        id: recommendationFeedback.id,
        kind: recommendationFeedback.kind,
        historyId: recommendationFeedback.historyId,
        actionId: recommendationFeedback.actionId,
        taskId: recommendationFeedback.taskId,
        taskName: tasks.name,
        chatId: recommendationFeedback.chatId,
        chatTitle: chats.title,
        actionTitle: recommendationFeedback.actionTitle,
        actionPrompt: recommendationFeedback.actionPrompt,
        actionReason: recommendationFeedback.actionReason,
        comment: recommendationFeedback.comment,
        createdAt: recommendationFeedback.createdAt,
        generatedAt: recommendationHistory.generatedAt,
        model: recommendationHistory.model,
        promptVersion: recommendationHistory.promptVersion,
      })
      .from(recommendationFeedback)
      .leftJoin(
        recommendationHistory,
        eq(recommendationFeedback.historyId, recommendationHistory.id),
      )
      .leftJoin(tasks, eq(recommendationFeedback.taskId, tasks.id))
      .leftJoin(chats, eq(recommendationFeedback.chatId, chats.id))
      .where(conditions.length === 0 ? undefined : and(...conditions))
      .orderBy(desc(recommendationFeedback.createdAt));

  return {
    /**
     * 推奨アクションの候補にフィードバックを保存する。
     * 同じ actionId を持つ提案履歴があればひも付け、当時の提案タイトル・依頼本文・理由を引き継ぐ。
     * 履歴が無い既存候補でも、送信された提案内容を記録する。
     */
    submit: (
      input: SubmitRecommendationFeedbackInput,
    ): Result.Result<
      RecommendationFeedbackEntry,
      RecommendationFeedbackError
    > => {
      const comment = input.comment.trim();
      if (comment === "") {
        return Result.fail(new EmptyFeedbackCommentError());
      }
      return Result.pipe(
        historyRepo.findByActionId(input.action.id),
        Result.andThen((history) =>
          run(() => {
            const historyAction = history?.actions.find(
              (item) => item.id === input.action.id,
            );
            const chatId = input.chatId ?? history?.chatId ?? null;
            let taskId = input.taskId ?? history?.taskId ?? null;
            if (taskId === null && chatId !== null) {
              const chat = db
                .select({ taskId: chats.taskId })
                .from(chats)
                .where(eq(chats.id, chatId))
                .get();
              taskId = chat?.taskId ?? null;
            }
            const id = crypto.randomUUID();
            const createdAt = input.createdAt ?? new Date();
            const actionTitle =
              historyAction?.title ?? input.action.title.trim();
            const actionPrompt =
              historyAction?.prompt ?? input.action.prompt.trim();
            const rawReason =
              historyAction?.reason ?? input.action.reason ?? null;
            const actionReason =
              rawReason === null || rawReason.trim() === ""
                ? null
                : rawReason.trim();

            db.insert(recommendationFeedback)
              .values({
                id,
                kind: input.kind,
                historyId: history?.id ?? null,
                actionId: input.action.id,
                taskId,
                chatId,
                actionTitle,
                actionPrompt,
                actionReason,
                comment,
                createdAt,
              })
              .run();

            const saved = selectJoined([
              eq(recommendationFeedback.id, id),
            ]).get();
            if (saved === undefined) {
              throw new Error("保存したフィードバックを読み出せませんでした。");
            }
            return saved;
          }),
        ),
      );
    },

    /** フィードバック一覧（新しい順）。種別・タスク・会話で絞り込める。 */
    list: (
      filter: ListRecommendationFeedbackFilter = {},
    ): Result.Result<RecommendationFeedbackEntry[], DatabaseError> =>
      run(() => {
        const conditions: SQL[] = [];
        if (filter.kind !== undefined) {
          conditions.push(eq(recommendationFeedback.kind, filter.kind));
        }
        if (filter.taskId !== undefined) {
          conditions.push(eq(recommendationFeedback.taskId, filter.taskId));
        }
        if (filter.chatId !== undefined) {
          conditions.push(eq(recommendationFeedback.chatId, filter.chatId));
        }
        return selectJoined(conditions).all();
      }),
  };
};

export type RecommendationFeedbackRepository = ReturnType<
  typeof createRecommendationFeedbackRepository
>;
