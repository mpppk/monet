import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { mergeQueuedParts, QueueMergeError } from "../chat/queue-merge.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  chats,
  messages,
  type QueuedMessageRow,
  type QueueStatus,
  queuedMessages,
} from "./schema.ts";

export class QueuedMessageNotFoundError extends ErrorFactory({
  name: "QueuedMessageNotFoundError",
  message: (fields) => `Queued message not found: ${fields.id}`,
  fields: ErrorFactory.fields<{ id: string }>(),
}) {}

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

const requireItem = (
  row: QueuedMessageRow | undefined,
  id: string,
): Result.Result<QueuedMessageRow, QueuedMessageNotFoundError> =>
  row === undefined
    ? Result.fail(new QueuedMessageNotFoundError({ id }))
    : Result.succeed(row);

const sentMessage = (chatId: string, id: string) =>
  and(
    eq(messages.chatId, chatId),
    sql`(${messages.id} = ${id} OR EXISTS (
      SELECT 1 FROM json_each(${messages.parts}) AS part
      WHERE json_extract(part.value, '$.type') = 'data-steer'
        AND json_extract(part.value, '$.data.id') = ${id}
    ))`,
  );

/** 予約したメッセージ（#102）の永続化。 */
export const createQueueRepository = (db: Db) => ({
  /** 会話の予約（送る順）。 */
  list: (chatId: string): Result.Result<QueuedMessageRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(queuedMessages)
        .where(eq(queuedMessages.chatId, chatId))
        .orderBy(asc(queuedMessages.position))
        .all(),
    ),

  get: (
    id: string,
  ): Result.Result<
    QueuedMessageRow,
    QueuedMessageNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.select().from(queuedMessages).where(eq(queuedMessages.id, id)).get(),
      ),
      Result.andThen((row) => requireItem(row, id)),
    ),

  /** 末尾に追加する。 */
  add: (input: {
    id: string;
    chatId: string;
    parts: unknown[];
  }): Result.Result<QueuedMessageRow, DatabaseError> =>
    run(() => {
      const now = new Date();
      return db
        .insert(queuedMessages)
        .values({
          id: input.id,
          chatId: input.chatId,
          parts: input.parts,
          position: sql`(SELECT COALESCE(MAX(${queuedMessages.position}) + 1, 0) FROM ${queuedMessages} WHERE ${queuedMessages.chatId} = ${input.chatId})`,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
    }),

  /** 先頭に追加する（「すぐに送る」。#444）。 */
  addFirst: (input: {
    id: string;
    chatId: string;
    parts: unknown[];
  }): Result.Result<QueuedMessageRow, DatabaseError> =>
    run(() => {
      const now = new Date();
      return db
        .insert(queuedMessages)
        .values({
          id: input.id,
          chatId: input.chatId,
          parts: input.parts,
          position: sql`(SELECT COALESCE(MIN(${queuedMessages.position}) - 1, 0) FROM ${queuedMessages} WHERE ${queuedMessages.chatId} = ${input.chatId})`,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
    }),

  /**
   * 送信待ちの予約をマージする（#444）。選んだ予約のうち最初のもの（送る順）の位置に、
   * 本文を空行でつなぎ、画像・引用をすべて引き継いだ 1 件を残し、ほかは消す。
   * 送信中・保留の予約や、ほかの会話の予約が含まれていればマージしない。
   */
  merge: (
    chatId: string,
    ids: readonly string[],
  ): Result.Result<
    QueuedMessageRow,
    QueuedMessageNotFoundError | QueueMergeError | DatabaseError
  > => {
    const unique = [...new Set(ids)];
    if (unique.length < 2) {
      return Result.fail(
        new QueueMergeError({
          detail: "マージする予約を 2 件以上選んでください。",
        }),
      );
    }
    const loaded = run(() =>
      db
        .select()
        .from(queuedMessages)
        .where(inArray(queuedMessages.id, unique))
        .orderBy(asc(queuedMessages.position))
        .all(),
    );
    if (Result.isFailure(loaded)) return loaded;
    const rows = loaded.value;
    const missing = unique.find(
      (id) => !rows.some((row) => row.id === id && row.chatId === chatId),
    );
    if (missing !== undefined) {
      return Result.fail(new QueuedMessageNotFoundError({ id: missing }));
    }
    if (rows.some((row) => row.status !== "pending")) {
      return Result.fail(
        new QueueMergeError({
          detail:
            "送信中の予約と、送信済みか確認できない予約はマージできません。",
        }),
      );
    }
    const merged = mergeQueuedParts(rows.map((row) => row.parts as unknown[]));
    if (Result.isFailure(merged)) return merged;
    const [first, ...rest] = rows as [QueuedMessageRow, ...QueuedMessageRow[]];
    return Result.pipe(
      run(() =>
        db.transaction((tx) => {
          // 読んでから書くまでに送られ始めていないか、書く直前に確かめる
          const still = tx
            .select({ id: queuedMessages.id })
            .from(queuedMessages)
            .where(
              and(
                inArray(queuedMessages.id, unique),
                eq(queuedMessages.status, "pending"),
              ),
            )
            .all();
          if (still.length !== unique.length) return undefined;
          tx.delete(queuedMessages)
            .where(
              inArray(
                queuedMessages.id,
                rest.map((row) => row.id),
              ),
            )
            .run();
          return tx
            .update(queuedMessages)
            .set({ parts: merged.value, updatedAt: new Date() })
            .where(eq(queuedMessages.id, first.id))
            .returning()
            .get();
        }),
      ),
      Result.andThen((row) =>
        row === undefined
          ? Result.fail(
              new QueueMergeError({
                detail:
                  "マージする前に予約の送信が始まりました。予約を確かめてください。",
              }),
            )
          : Result.succeed(row),
      ),
    );
  },

  /** 本文などを書き換える（送信待ち・保留のものだけ）。 */
  updateParts: (
    id: string,
    parts: unknown[],
  ): Result.Result<
    QueuedMessageRow,
    QueuedMessageNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db
          .update(queuedMessages)
          .set({ parts, updatedAt: new Date() })
          .where(
            and(
              eq(queuedMessages.id, id),
              inArray(queuedMessages.status, ["pending", "held"]),
            ),
          )
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireItem(row, id)),
    ),

  claimPending: (id: string): Result.Result<boolean, DatabaseError> =>
    run(
      () =>
        db
          .update(queuedMessages)
          .set({ status: "sending", updatedAt: new Date() })
          .where(
            and(
              eq(queuedMessages.id, id),
              eq(queuedMessages.status, "pending"),
            ),
          )
          .returning({ id: queuedMessages.id })
          .get() !== undefined,
    ),

  setStatus: (
    id: string,
    status: QueueStatus,
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(queuedMessages)
        .set({ status, updatedAt: new Date() })
        .where(eq(queuedMessages.id, id))
        .run();
    }),

  remove: (
    id: string,
    unlessSending = false,
  ): Result.Result<
    QueuedMessageRow,
    QueuedMessageNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db
          .delete(queuedMessages)
          .where(
            and(
              eq(queuedMessages.id, id),
              unlessSending
                ? inArray(queuedMessages.status, ["pending", "held"])
                : undefined,
            ),
          )
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireItem(row, id)),
    ),

  /** 予約の送信を止める・再開する。 */
  setPaused: (
    chatId: string,
    paused: boolean,
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(chats)
        .set({ queuePaused: paused })
        .where(eq(chats.id, chatId))
        .run();
    }),

  isPaused: (chatId: string): Result.Result<boolean, DatabaseError> =>
    run(
      () =>
        db
          .select({ paused: chats.queuePaused })
          .from(chats)
          .where(eq(chats.id, chatId))
          .get()?.paused ?? false,
    ),

  /** 送信待ちの予約がある会話。 */
  chatsWithPending: (): Result.Result<string[], DatabaseError> =>
    run(() =>
      db
        .selectDistinct({ chatId: queuedMessages.chatId })
        .from(queuedMessages)
        .where(eq(queuedMessages.status, "pending"))
        .all()
        .map((row) => row.chatId),
    ),

  /** その id の発話がもう保存されているか（送信済みか）。 */
  isSent: (chatId: string, id: string): Result.Result<boolean, DatabaseError> =>
    run(
      () =>
        db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.chatId, chatId), eq(messages.id, id)))
          .get() !== undefined,
    ),

  /** 会話が未読なら、最後の回答の質問と未読のトークン。 */
  unreadAnswer: (
    chatId: string,
  ): Result.Result<
    { questionId: string; token: string } | undefined,
    DatabaseError
  > =>
    run(() => {
      const row = db
        .select({ questionId: messages.id, token: chats.unreadToken })
        .from(messages)
        .innerJoin(chats, eq(chats.id, messages.chatId))
        .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
        .orderBy(desc(messages.seq))
        .limit(1)
        .get();
      return row === undefined || row.token === null
        ? undefined
        : { questionId: row.questionId, token: row.token };
    }),

  /** 未読のまま折りたたまれる回答の質問に、印を付ける（会話が既読になっても残る）。 */
  markAnswerUnread: (answer: {
    questionId: string;
    token: string;
  }): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(messages)
        .set({
          metadata: sql`json_set(coalesce(${messages.metadata}, '{}'), '$.unreadAnswerToken', ${answer.token})`,
        })
        .where(eq(messages.id, answer.questionId))
        .run();
    }),

  /**
   * サーバ起動時の復元。送信中だった予約は、発話が保存されていれば送信済みとして消し、
   * そうでなければ保留にする（送ったか分からないので利用者に確かめてもらう）。
   * 予約が残っている会話は、勝手に送らないよう一時停止にする。
   */
  recover: (): Result.Result<void, DatabaseError> =>
    run(() =>
      db.transaction((tx) => {
        const sending = tx
          .select()
          .from(queuedMessages)
          .where(eq(queuedMessages.status, "sending"))
          .all();
        for (const item of sending) {
          const sent =
            tx
              .select({ id: messages.id })
              .from(messages)
              .where(sentMessage(item.chatId, item.id))
              .get() !== undefined;
          if (sent) {
            tx.delete(queuedMessages)
              .where(eq(queuedMessages.id, item.id))
              .run();
          } else {
            tx.update(queuedMessages)
              .set({ status: "held", updatedAt: new Date() })
              .where(eq(queuedMessages.id, item.id))
              .run();
          }
        }
        const remaining = tx
          .selectDistinct({ chatId: queuedMessages.chatId })
          .from(queuedMessages)
          .all()
          .map((row) => row.chatId);
        if (remaining.length > 0) {
          tx.update(chats)
            .set({ queuePaused: true })
            .where(inArray(chats.id, remaining))
            .run();
        }
      }),
    ),
});

export type QueueRepository = ReturnType<typeof createQueueRepository>;
