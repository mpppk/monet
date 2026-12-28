/**
 * 定時更新などの別スレッドからタスクの状態を変更したとき、変更前の状態または進捗メモを
 * 更新していた依頼元スレッドへ自動で記録（`data-thread-note`）を書き込む（#851）。
 *
 * - AI は起動せず、assistant メッセージ（`sdkUuid: null`）を末尾に追記して未読（`unreadToken`）にする
 * - 依頼元スレッド自身からの更新、削除済み・アーカイブ済み・タスク管理スレッドには書き込まない
 * - 書き込みに失敗しても、タスクの保存には影響させない
 */
import { Result } from "@praha/byethrow";
import { and, desc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import {
  THREAD_NOTE_PART,
  type ThreadNoteData,
  threadNoteOf,
} from "../chat/thread-note.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import {
  type ChatRow,
  chats,
  messages,
  routineRuns,
  routines,
  type TaskFieldEdit,
  type TaskRow,
} from "../db/schema.ts";
import type { TaskUpdateOrigin } from "./task-events.ts";

/** 会話が属するスレッド ID（`group_id`、空なら自身の `id`）。 */
const threadIdOf = (chat: Pick<ChatRow, "id" | "groupId">): string =>
  chat.groupId === "" ? chat.id : chat.groupId;

/** 更新元の会話の表示名。ルーティンが作ったスレッドでタイトルが空ならルーティン名を使う。 */
const sourceLabelOf = (db: Db, chat: ChatRow): string => {
  if (chat.title.trim() !== "") return chat.title.trim();
  const routine = db
    .select({ name: routines.name })
    .from(routineRuns)
    .innerJoin(routines, eq(routineRuns.routineId, routines.id))
    .where(
      and(
        eq(routineRuns.chatId, chat.id),
        or(isNull(routines.targetChatId), ne(routines.targetChatId, chat.id)),
      ),
    )
    .get();
  if (routine !== undefined && routine.name.trim() !== "") {
    return routine.name.trim();
  }
  return "別のスレッド";
};

/**
 * 会話の末尾に `data-thread-note` を 1 件追記し、未読（`unreadToken`）にする。
 * 会話の末尾が、まだ AI に渡していない同じ見出しの一覧（`entries`）なら、新しく足さずにまとめる（#1214）。
 * 利用者自身の操作の記録など、知らせる必要がなければ `unread: false` で未読にしない。
 * AI は起動しない。対象が存在しない・アーカイブ済み・タスク管理スレッドなら何もせず `written: false` を返す。
 */
export const appendThreadNote = (
  db: Db,
  targetChatId: string,
  data: ThreadNoteData,
  options?: { now?: () => Date; newId?: () => string; unread?: boolean },
): Result.Result<
  { written: true; messageId: string; chatId: string } | { written: false },
  DatabaseError
> => {
  const now = options?.now ?? (() => new Date());
  const newId = options?.newId ?? (() => crypto.randomUUID());
  return Result.try({
    try: () =>
      db.transaction((tx) => {
        const target = tx
          .select()
          .from(chats)
          .where(eq(chats.id, targetChatId))
          .get();
        if (
          target === undefined ||
          target.archivedAt !== null ||
          target.branchArchivedAt !== null ||
          target.managesTaskId !== null
        ) {
          return { written: false as const };
        }
        const groupId = threadIdOf(target);
        const archivedBranch = tx
          .select({ id: chats.id })
          .from(chats)
          .where(and(eq(chats.groupId, groupId), isNotNull(chats.archivedAt)))
          .get();
        if (archivedBranch !== undefined) {
          return { written: false as const };
        }
        const at = now();
        const tail = data.entries
          ? tx
              .select()
              .from(messages)
              .where(eq(messages.chatId, target.id))
              .orderBy(desc(messages.seq))
              .get()
          : undefined;
        const previous =
          tail?.role === "assistant" && tail.seq >= target.inheritedCount
            ? threadNoteOf(tail.parts)
            : undefined;
        let messageId: string;
        if (
          tail !== undefined &&
          data.entries !== undefined &&
          previous?.entries !== undefined &&
          previous.kind === data.kind &&
          previous.title === data.title
        ) {
          const keys = new Set(data.entries.map(({ key }) => key));
          const entries = [
            ...previous.entries.filter(({ key }) => !keys.has(key)),
            ...data.entries,
          ];
          messageId = tail.id;
          tx.update(messages)
            .set({
              parts: [{ type: THREAD_NOTE_PART, data: { ...data, entries } }],
            })
            .where(eq(messages.id, tail.id))
            .run();
        } else {
          messageId = newId();
          tx.insert(messages)
            .values({
              id: messageId,
              chatId: target.id,
              role: "assistant",
              seq: sql`(SELECT COALESCE(MAX(${messages.seq}) + 1, 0) FROM ${messages} WHERE ${messages.chatId} = ${target.id})`,
              parts: [{ type: THREAD_NOTE_PART, data }],
              metadata: null,
              sdkUuid: null,
              createdAt: at,
            })
            .run();
        }
        tx.update(chats)
          .set({
            ...(options?.unread === false ? {} : { unreadToken: newId() }),
            updatedAt: at,
          })
          .where(eq(chats.id, target.id))
          .run();
        return {
          written: true as const,
          messageId,
          chatId: target.id,
        };
      }),
    catch: (cause) => new DatabaseError({ cause }),
  });
};

/** 変更前の `fieldEdits` から、状態変更を依頼した元の会話（status を優先、無ければ progress_note）を選ぶ。 */
const requesterEditOf = (
  before: TaskRow,
): (TaskFieldEdit & { chat_id: string }) | undefined => {
  const statusEdit = before.fieldEdits?.status;
  if (
    statusEdit?.source === "chat" &&
    typeof statusEdit.chat_id === "string" &&
    statusEdit.chat_id !== ""
  ) {
    return statusEdit as TaskFieldEdit & { chat_id: string };
  }
  const progressEdit = before.fieldEdits?.progress_note;
  if (
    progressEdit?.source === "chat" &&
    typeof progressEdit.chat_id === "string" &&
    progressEdit.chat_id !== ""
  ) {
    return progressEdit as TaskFieldEdit & { chat_id: string };
  }
  return undefined;
};

/**
 * タスクの進捗保存リスナー（`onProgressSaved`）として登録し、別スレッドや MCP からの
 * 状態変更時に依頼元スレッドへ記録カードを自動追記する。
 */
export const createTaskThreadNoteWriterForDb = (
  db: Db,
  options?: {
    now?: () => Date;
    newId?: () => string;
    onError?: (error: unknown) => void;
  },
) => {
  const now = options?.now ?? (() => new Date());
  const onError =
    options?.onError ??
    ((error: unknown) =>
      console.warn(
        "依頼元スレッドへタスク変更の記録を書き込めませんでした:",
        error,
      ));

  return (before: TaskRow, after: TaskRow, origin: TaskUpdateOrigin) => {
    if (before.status === after.status) return;
    if (origin.source !== "chat" && origin.source !== "mcp") return;

    const requester = requesterEditOf(before);
    if (requester === undefined) return;

    try {
      const originChat =
        origin.source === "chat" && origin.chatId !== undefined
          ? db.select().from(chats).where(eq(chats.id, origin.chatId)).get()
          : undefined;
      const originThreadId =
        originChat !== undefined
          ? threadIdOf(originChat)
          : origin.source === "chat"
            ? origin.chatId
            : undefined;
      const requesterThreadId = requester.thread_id ?? requester.chat_id;
      if (
        originThreadId !== undefined &&
        requesterThreadId === originThreadId
      ) {
        return;
      }

      const reason = origin.reason?.trim() ?? "";
      const progressNoteChanged =
        before.progressNote !== after.progressNote &&
        after.progressNote.trim() !== "";
      const data: ThreadNoteData = {
        kind: "task_status_change",
        taskStatusChange: {
          taskId: after.id,
          taskName: after.name,
          beforeStatus: before.status,
          afterStatus: after.status,
          ...(progressNoteChanged ? { progressNote: after.progressNote } : {}),
        },
        ...(reason === "" ? {} : { body: reason }),
        ...(originChat !== undefined
          ? {
              sourceChatId: originChat.id,
              sourceLabel: sourceLabelOf(db, originChat),
            }
          : origin.editedBy
            ? { sourceLabel: origin.editedBy }
            : {}),
        createdAt: (after.progressUpdatedAt ?? now()).toISOString(),
      };
      const result = appendThreadNote(db, requester.chat_id, data, {
        now,
        newId: options?.newId,
      });
      if (Result.isFailure(result)) {
        onError(result.error);
      }
    } catch (error) {
      onError(error);
    }
  };
};
