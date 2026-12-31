import {
  isTaskStatus,
  statusChangeText,
  type ThreadNoteEntry,
  type ThreadNoteStatusChange,
} from "../../chat/thread-note.ts";
import { TASK_STATUS_LABELS, TASK_STATUS_ORDER } from "./task-status.ts";

export type CosStatusNote = ThreadNoteStatusChange & {
  /** 状態のあとに続く文（だれが変えたか・理由）。 */
  rest: string;
};

const LABEL = TASK_STATUS_ORDER.map((status) => TASK_STATUS_LABELS[status]);
const CHANGE = new RegExp(
  `」 (${LABEL.join("|")}) → (${LABEL.join("|")})(?=（)`,
  "g",
);
const statusOf = (label: string | undefined) =>
  TASK_STATUS_ORDER.find((status) => TASK_STATUS_LABELS[status] === label);

/** 状態の変更を書くときのキー（タスクの ID と、変更ごとの ID）。担当の状況などの記録とは形が違う。 */
const isStatusKey = ({ key, taskId }: ThreadNoteEntry) =>
  taskId !== undefined &&
  key.startsWith(`${taskId}:`) &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(
    key.slice(taskId.length + 1),
  );

/**
 * 文字列だけで保存された記録を読む。タスク名や理由にも「」 進行中 → 完了（」のような並びがあると、
 * どれが実際の変更か決められないので読まない。
 */
const parse = (entry: ThreadNoteEntry): ThreadNoteStatusChange | undefined => {
  if (!isStatusKey(entry) || !entry.text.startsWith("「")) return undefined;
  const [found, ...others] = entry.text.matchAll(CHANGE);
  if (found === undefined || others.length > 0) return undefined;
  const beforeStatus = statusOf(found[1]);
  const afterStatus = statusOf(found[2]);
  return beforeStatus === undefined || afterStatus === undefined
    ? undefined
    : { taskName: entry.text.slice(1, found.index), beforeStatus, afterStatus };
};

/** 保存された値は型どおりとは限らない。 */
const isStatusChange = (
  change: ThreadNoteStatusChange,
): change is ThreadNoteStatusChange =>
  typeof change === "object" &&
  change !== null &&
  typeof change.taskName === "string" &&
  isTaskStatus(change.beforeStatus) &&
  isTaskStatus(change.afterStatus);

/** 状態の変更の記録 1 件を、バッジで出すための値。確実に読み取れなければ undefined（元の文のまま出す）。 */
export const cosStatusOf = (
  entry: ThreadNoteEntry,
): CosStatusNote | undefined => {
  const change = entry.statusChange ?? parse(entry);
  if (change === undefined || !isStatusChange(change)) return undefined;
  const head = statusChangeText(change);
  return entry.text.startsWith(head)
    ? { ...change, rest: entry.text.slice(head.length) }
    : undefined;
};

/** 状態のあとに続く文を、変更元（会話名など）と理由に分ける。分けられなければ、そのまま 1 件で返す。 */
export const cosStatusDetails = ({ rest }: CosStatusNote): string[] => {
  const [, by, reason] = /^（(.*?)）(?: \/ (理由: .*))?$/s.exec(rest) ?? [];
  if (by === undefined) return rest.trim() === "" ? [] : [rest.trim()];
  return [`変更元: ${by}`, ...(reason === undefined ? [] : [reason])];
};
