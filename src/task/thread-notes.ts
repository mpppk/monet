/**
 * タスクの状態が変わったとき、会話の末尾へ自動で記録（`data-thread-note`）を書き込む。
 *
 * - 環境の CoS の会話へ、状態の変更をタスクイベントとして書く（#1243）。CoS 自身の変更は書かない
 * - そのうち利用者以外の操作で「要確認」になったものは、CoS の AI を起動する対象にする（#1244。cos-events.ts が送る）
 * - 定時更新などの別スレッドからの変更は、変更前の状態または進捗メモを更新していた依頼元スレッドへも書く（#851）。
 *   依頼元が CoS なら、上の記録だけにする
 * - AI は起動せず、assistant メッセージ（`sdkUuid: null`）を末尾に追記して未読（`unreadToken`）にする
 * - 依頼元スレッド自身からの更新、削除済み・アーカイブ済み・タスク管理スレッドには書き込まない
 * - 書き込みに失敗しても、タスクの保存には影響させない
 */
import { Result } from "@praha/byethrow";
import { and, desc, eq, gt, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { cosChatId } from "../chat/cos.ts";
import {
  statusChangeText,
  TASK_EVENT_TITLE,
  THREAD_NOTE_PART,
  type ThreadNoteData,
  type ThreadNoteEntry,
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
import { recordDailyChange } from "./cos-daily.ts";
import { queueReviewEvent } from "./cos-event-store.ts";
import { oneLine } from "./one-line.ts";
import {
  isUserUpdate,
  type TaskUpdateOrigin,
  type TaskUpdateSource,
} from "./update-origin.ts";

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
 * まだ AI に渡していない同じ見出しの一覧（`entries`）が末尾にあれば、新しく足さずにまとめる（#1214）。
 * 末尾との間にほかの見出しの記録だけがあるときも同じ。
 * `batch` があれば、間に別の記録が入っていても、同じ操作の一覧にまとめる（#1278）。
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
      db.transaction(
        (tx) => {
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
          let tail = data.entries
            ? tx
                .select()
                .from(messages)
                .where(eq(messages.chatId, target.id))
                .orderBy(desc(messages.seq))
                .get()
            : undefined;
          if (tail !== undefined) {
            const lastUser = tx
              .select({ seq: messages.seq })
              .from(messages)
              .where(
                and(eq(messages.chatId, target.id), eq(messages.role, "user")),
              )
              .orderBy(desc(messages.seq))
              .get();
            // 質問より前の記録は AI に渡したあとなので、足さない
            const undelivered = tx
              .select()
              .from(messages)
              .where(
                and(
                  eq(messages.chatId, target.id),
                  gt(messages.seq, lastUser?.seq ?? -1),
                ),
              )
              .orderBy(desc(messages.seq))
              .all();
            // 開始と回答の終了のように、違う見出しの記録が交互に起きても細切れにしない。回答はまたがない
            const answer = undelivered.findIndex(
              ({ parts }) => threadNoteOf(parts) === undefined,
            );
            const recent =
              answer === -1 ? undelivered : undelivered.slice(0, answer);
            tail =
              data.batch === undefined
                ? recent.find(({ parts }) => {
                    const note = threadNoteOf(parts);
                    return note?.title === data.title && note?.entries;
                  })
                : (undelivered.find(({ parts }) => {
                    const note = threadNoteOf(parts);
                    return (
                      note?.batch === data.batch && note?.title === data.title
                    );
                  }) ?? recent[0]);
          }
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
          // 別のプロセス（monet mcp）の書き込みと重なっても、読んでから書くまでに割り込まれないようにする
        },
        { behavior: "immediate" },
      ),
    catch: (cause) => new DatabaseError({ cause }),
  });
};

/**
 * 会話の記録にある key の出来事を、next に書き換える。同じ記録に next と同じ key の古い出来事があれば置き換える。
 * 記録より後に利用者が質問していれば、もう見ているので未読にしない。
 * 記録に無いときと、自動の報告の知らせに書いて会話に送ったあとは、何もせず false を返す。
 */
export const amendThreadNoteEntry = (
  db: Db,
  chatId: string,
  key: string,
  next: ThreadNoteEntry,
  options: { unread: boolean; now?: () => Date },
): Result.Result<boolean, DatabaseError> =>
  Result.try({
    try: () =>
      db.transaction(
        (tx) => {
          const rows = tx
            .select()
            .from(messages)
            .where(
              and(
                eq(messages.chatId, chatId),
                sql`instr(${messages.parts}, ${key}) > 0`,
              ),
            )
            .orderBy(desc(messages.seq))
            .all();
          if (rows.some(({ role }) => role === "user")) return false;
          for (const { id, seq, parts } of rows) {
            const note = threadNoteOf(parts);
            if (!note?.entries?.some((entry) => entry.key === key)) continue;
            const entries = note.entries
              .filter((entry) => entry.key === key || entry.key !== next.key)
              .map((entry) => (entry.key === key ? next : entry));
            tx.update(messages)
              .set({
                parts: [{ type: THREAD_NOTE_PART, data: { ...note, entries } }],
              })
              .where(eq(messages.id, id))
              .run();
            const asked = tx
              .select({ id: messages.id })
              .from(messages)
              .where(
                and(
                  eq(messages.chatId, chatId),
                  eq(messages.role, "user"),
                  gt(messages.seq, seq),
                ),
              )
              .get();
            tx.update(chats)
              .set({
                ...(options.unread && asked === undefined
                  ? { unreadToken: crypto.randomUUID() }
                  : {}),
                updatedAt: options.now?.() ?? new Date(),
              })
              .where(eq(chats.id, chatId))
              .run();
            return true;
          }
          return false;
        },
        { behavior: "immediate" },
      ),
    catch: (cause) => new DatabaseError({ cause }),
  });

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

const SOURCE_LABELS: Record<TaskUpdateSource, string> = {
  task_screen: "タスク画面",
  kanban: "カンバン",
  command_palette: "コマンドパレット",
  mcp: "MCP",
  chat: "会話",
  snooze: "スヌーズの終了",
  auto: "自動",
};

/**
 * 環境の CoS の会話に、タスクの状態の変更を記録する（#1243）。AI は起動しない。
 * CoS を開いたことがない環境には書かない（会話を作らない）。書いた出来事を返す。
 */
const recordInCos = (
  db: Db,
  before: TaskRow,
  after: TaskRow,
  origin: TaskUpdateOrigin,
  originChat: ChatRow | undefined,
  options: { now: () => Date; newId: () => string },
): Result.Result<ThreadNoteEntry | undefined, DatabaseError> => {
  if (after.environmentId === null) return Result.succeed(undefined);
  const cosId = cosChatId(after.environmentId);
  // CoS 自身（分岐した会話を含む）の変更は、その会話のやり取りに残っている
  if (originChat !== undefined && threadIdOf(originChat) === cosId)
    return Result.succeed(undefined);
  const by = [
    originChat === undefined
      ? SOURCE_LABELS[origin.source]
      : `会話「${oneLine(sourceLabelOf(db, originChat), 60)}」`,
    ...(origin.editedBy ? [oneLine(origin.editedBy, 60)] : []),
  ].join("・");
  const reason = oneLine(origin.reason ?? "", 300);
  const statusChange = {
    taskName: oneLine(after.name, 100),
    beforeStatus: before.status,
    afterStatus: after.status,
  };
  const entry: ThreadNoteEntry = {
    // 同じタスクが続けて変わっても、途中の変更と理由を残す
    key: `${after.id}:${options.newId()}`,
    text: [
      `${statusChangeText(statusChange)}（${by}）`,
      ...(reason === "" ? [] : [`理由: ${reason}`]),
    ].join(" / "),
    taskId: after.id,
    ...(originChat === undefined ? {} : { chatId: originChat.id }),
    statusChange,
  };
  return Result.pipe(
    appendThreadNote(
      db,
      cosId,
      {
        kind: "note",
        title: TASK_EVENT_TITLE,
        entries: [entry],
        createdAt: (after.progressUpdatedAt ?? options.now()).toISOString(),
      },
      // 利用者が画面で変えたものは、未読として知らせない
      { ...options, unread: !isUserUpdate(origin) },
    ),
    Result.map(({ written }) => (written ? entry : undefined)),
  );
};

/**
 * タスクの進捗保存リスナー（`onProgressSaved`）として登録し、状態の変更を CoS の会話と、
 * 別スレッドや MCP からの変更なら依頼元スレッドにも記録する。
 * 1 日 1 回の報告の材料（#1261）は、会話には書かずに残す。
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
      console.warn("タスクの状態の変更を会話に記録できませんでした:", error));

  return (before: TaskRow, after: TaskRow, origin: TaskUpdateOrigin) => {
    try {
      recordDailyChange(db, before, after, origin);
    } catch (error) {
      onError(error);
    }
    if (before.status === after.status) return;
    try {
      const originChat =
        (origin.source === "chat" || origin.source === "auto") &&
        origin.chatId !== undefined
          ? db.select().from(chats).where(eq(chats.id, origin.chatId)).get()
          : undefined;
      const recorded = recordInCos(db, before, after, origin, originChat, {
        now,
        newId: options?.newId ?? (() => crypto.randomUUID()),
      });
      if (Result.isFailure(recorded)) onError(recorded.error);
      if (
        after.status === "needs_review" &&
        after.environmentId !== null &&
        !isUserUpdate(origin) &&
        (originChat === undefined ||
          threadIdOf(originChat) !== cosChatId(after.environmentId))
      )
        queueReviewEvent(db, after.environmentId, {
          taskId: after.id,
          chatId: originChat?.id,
          external: origin.source === "mcp",
          entry: Result.isSuccess(recorded) ? recorded.value : undefined,
          at: now().getTime(),
        });

      if (origin.source !== "chat" && origin.source !== "mcp") return;
      const requester = requesterEditOf(before);
      if (requester === undefined) return;
      const originThreadId =
        originChat !== undefined
          ? threadIdOf(originChat)
          : origin.source === "chat"
            ? origin.chatId
            : undefined;
      const requesterThreadId = requester.thread_id ?? requester.chat_id;
      // 依頼元がこの環境の CoS なら、上で記録した
      if (
        after.environmentId !== null &&
        requesterThreadId === cosChatId(after.environmentId)
      )
        return;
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
