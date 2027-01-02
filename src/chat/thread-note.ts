/**
 * スレッド末尾へ自動で書き込む「記録」（#851）。
 * 定時更新ルーティンや別の会話からタスクの状態を変更したときなどに、AI の生成を始めずに
 * `data-thread-note` パーツだけを持つ assistant メッセージ（sdkUuid: null）として追記する。
 * サーバと Web UI の両方で使うので、ブラウザで使えないモジュールには依存しない。
 */
import type { TaskStatus } from "../db/schema.ts";
import { TASK_STATUS_LABELS } from "../web/lib/task-status.ts";

/** スレッド末尾の記録のパーツの種類。 */
export const THREAD_NOTE_PART = "data-thread-note";

export type ThreadNoteKind = "task_status_change" | "watch_routine" | "note";

export type ThreadNoteTaskStatusChange = {
  taskId: string;
  taskName: string;
  beforeStatus: TaskStatus;
  afterStatus: TaskStatus;
  /** 状態変更と同時に進捗メモも変わった場合の新しい進捗メモ。 */
  progressNote?: string;
};

/**
 * CoS の会話に、タスクの状態の変更と担当の状況を書く見出し。AI を起動しない記録と、自動の報告を始めた知らせに
 * 共通で使う（task-events.ts）。v0.74.0 以前の記録は「タスクと担当の記録」のまま残っている。
 */
export const TASK_EVENT_TITLE = "タスクイベント";
const OLD_TASK_EVENT_TITLE = "タスクと担当の記録";

/** タスクイベントの記録か。以前の見出しで残っているものも含める。 */
export const isTaskEventTitle = (title: string | undefined): boolean =>
  title === TASK_EVENT_TITLE || title === OLD_TASK_EVENT_TITLE;

/** CoS の会話に、推奨アクションの開始・見送りなどを 1 件にまとめて書く記録の見出し（#1214）。 */
export const COS_ACTION_NOTE_TITLE = "推奨アクションの記録";

/** 推奨アクションに起きたこと。 */
export const THREAD_NOTE_ACTION_KINDS = [
  "started",
  "failed",
  "dismissed",
  "restored",
  "held",
  /** 担当が、前提の完了を待ち始めた。 */
  "waiting",
  /** 前提がそろい、待っていた担当に続きを送った。 */
  "resumed",
  /** 前提待ちをやめ、自動では続きを送らない。 */
  "unwaited",
  /** 別の会話で目的が達成されたので、始める前に一覧から外した（#1347）。 */
  "achieved",
] as const;
/** 推奨アクションの記録を、画面に短く出すための値（#1274）。AI には text だけを渡す。 */
export type ThreadNoteAction = {
  kind: (typeof THREAD_NOTE_ACTION_KINDS)[number];
  /** アクション名。 */
  title: string;
  taskName?: string;
  /** 失敗した・確認待ちに戻した・前提待ちをやめた理由。前提待ちでは、待つ前提。一覧から外したときは、達成の理由。 */
  reason?: string;
};

/** CoS の画面から担当の確認事項に答えた内容を、CoS の会話に残す記録の見出し（#1278）。 */
export const COS_REPLY_NOTE_TITLE = "確認事項への回答";

/** 確認事項への回答の記録を、画面に出すための値（#1278）。省略しない文を持つ。AI には text だけを渡す。 */
export type ThreadNoteReply = {
  question: string;
  answer: string;
  /** タスク名。タスクに属さない担当なら会話のタイトル。 */
  name: string;
};

/** 状態の変更の記録を、画面にバッジで出すための値。AI には text だけを渡す。 */
export type ThreadNoteStatusChange = {
  /** 記録に書いたとおりのタスク名（長ければ省略したもの）。 */
  taskName: string;
  beforeStatus: TaskStatus;
  afterStatus: TaskStatus;
};

/** 状態の変更の記録の、text の始まり。 */
export const statusChangeText = ({
  taskName,
  beforeStatus,
  afterStatus,
}: ThreadNoteStatusChange): string =>
  `「${taskName}」 ${TASK_STATUS_LABELS[beforeStatus]} → ${TASK_STATUS_LABELS[afterStatus]}`;

/** 記録 1 件にまとめた出来事（#1214）。同じ key の出来事は最新のものだけを残す。 */
export type ThreadNoteEntry = {
  key: string;
  text: string;
  taskId?: string;
  /** 関係する会話。カードから開ける。 */
  chatId?: string;
  /** 推奨アクションの記録だけが持つ。#1274 より前の記録には無い。 */
  action?: ThreadNoteAction;
  /** 確認事項への回答の記録だけが持つ。 */
  reply?: ThreadNoteReply;
  /** 状態の変更の記録だけが持つ。v0.74.0 以前の記録には無い。 */
  statusChange?: ThreadNoteStatusChange;
};

export type ThreadNoteData = {
  kind: ThreadNoteKind;
  /** カードの見出し（省略時は kind に応じた既定の見出しを表示）。 */
  title?: string;
  /** 変更理由・根拠・詳細本文（任意）。 */
  body?: string;
  /** タスクの状態変更の詳細（kind === "task_status_change" のとき）。 */
  taskStatusChange?: ThreadNoteTaskStatusChange;
  /** 続けて起きた出来事の一覧。AI に渡す前に続きが起きたら、同じ記録に足す。 */
  entries?: ThreadNoteEntry[];
  /** 1 回の操作の印（#1278）。間に別の記録が入っても、同じ操作の出来事を 1 件にまとめる。 */
  batch?: string;
  /** 更新元の会話 ID（会話・ルーティンから更新されたとき）。 */
  sourceChatId?: string;
  /** 更新元の表示名（更新元の会話が削除されたあとも表示できるように）。 */
  sourceLabel?: string;
  /** 記録した日時（ISO 8601）。 */
  createdAt: string;
};

type PartLike = { type?: unknown; data?: unknown };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isTaskStatus = (value: unknown): value is TaskStatus =>
  typeof value === "string" && Object.hasOwn(TASK_STATUS_LABELS, value);

export const isThreadNoteEntry = (value: unknown): value is ThreadNoteEntry =>
  isRecord(value) &&
  typeof value.key === "string" &&
  typeof value.text === "string" &&
  (value.taskId === undefined || typeof value.taskId === "string") &&
  (value.chatId === undefined || typeof value.chatId === "string");

/** メッセージのパーツから、スレッド末尾の記録を読む。記録のメッセージでなければ undefined。 */
export const threadNoteOf = (
  parts: readonly unknown[],
): ThreadNoteData | undefined => {
  for (const part of parts) {
    if (!isRecord(part) || (part as PartLike).type !== THREAD_NOTE_PART) {
      continue;
    }
    const data = (part as PartLike).data;
    if (
      !isRecord(data) ||
      (data.kind !== "task_status_change" &&
        data.kind !== "watch_routine" &&
        data.kind !== "note") ||
      typeof data.createdAt !== "string"
    ) {
      continue;
    }
    if (
      data.entries !== undefined &&
      !(Array.isArray(data.entries) && data.entries.every(isThreadNoteEntry))
    ) {
      continue;
    }
    if (data.taskStatusChange !== undefined) {
      const change = data.taskStatusChange;
      if (
        !isRecord(change) ||
        typeof change.taskId !== "string" ||
        typeof change.taskName !== "string" ||
        !isTaskStatus(change.beforeStatus) ||
        !isTaskStatus(change.afterStatus)
      ) {
        continue;
      }
    }
    return data as ThreadNoteData;
  }
  return undefined;
};

/** スレッド末尾の記録のメッセージか。 */
export const isThreadNoteMessage = (message: {
  parts: readonly unknown[];
}): boolean => threadNoteOf(message.parts) !== undefined;

const stripTags = (text: string): string =>
  text.replace(/<\/?thread-note[^>]*>/gi, "");

/** AI に渡す出来事の件数の上限。長く開いていない CoS などで、次の質問の入力が際限なく増えないようにする。 */
const MAX_ENTRIES_FOR_AI = 50;

/** 記録の本文（履歴引き継ぎや次ターンの背景情報に使う中身）。 */
export const threadNoteSummary = (data: ThreadNoteData): string => {
  const lines: string[] = [];
  if (data.taskStatusChange !== undefined) {
    const { taskName, beforeStatus, afterStatus, progressNote } =
      data.taskStatusChange;
    lines.push(
      `タスク「${stripTags(taskName)}」の状態が「${TASK_STATUS_LABELS[beforeStatus]} → ${TASK_STATUS_LABELS[afterStatus]}」に変更されました。`,
    );
    if (progressNote !== undefined && progressNote.trim() !== "") {
      lines.push(`進捗メモ: ${stripTags(progressNote.trim())}`);
    }
  } else if (data.title !== undefined && data.title.trim() !== "") {
    lines.push(stripTags(data.title.trim()));
  }
  const entries = data.entries ?? [];
  const omitted = entries.length - MAX_ENTRIES_FOR_AI;
  if (omitted > 0) lines.push(`- （これより古い ${omitted} 件は省略）`);
  for (const { text, taskId, chatId } of entries.slice(-MAX_ENTRIES_FOR_AI)) {
    const ids = [
      ...(taskId === undefined ? [] : [`task_id: ${taskId}`]),
      ...(chatId === undefined ? [] : [`chat_id: ${chatId}`]),
    ].join(", ");
    lines.push(`- ${stripTags(text)}${ids === "" ? "" : ` (${ids})`}`);
  }
  if (data.body !== undefined && data.body.trim() !== "") {
    lines.push(`理由・詳細: ${stripTags(data.body.trim())}`);
  }
  if (data.sourceLabel !== undefined && data.sourceLabel.trim() !== "") {
    lines.push(`更新元: ${stripTags(data.sourceLabel.trim())}`);
  }
  lines.push(`記録日時: ${stripTags(data.createdAt)}`);
  return lines.join("\n");
};

/** 記録を、利用者の新しい指示とは区別してモデルへ背景情報として渡すテキスト。 */
export const threadNoteText = (data: ThreadNoteData): string =>
  [
    "以下は、このスレッドに自動で記録された状況の変化です（利用者の画面操作、別のスレッド、ルーティンなどによるもの）。利用者の新しい指示ではありません。この会話の続きを話すための背景情報として踏まえてください。",
    "<thread-note>",
    threadNoteSummary(data),
    "</thread-note>",
  ].join("\n");
