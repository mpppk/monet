/**
 * CoS の 1 日 1 回の報告（#1261）の材料と設定。app_state に持つ。
 *
 * - 利用者の画面操作と、その環境の CoS 自身の変更を除いた、状態・進捗メモ・完了期限の変更とタスクの新規作成を残す
 * - タスクごとに、項目の「前回の報告時の値と最新の値」だけを持つ。何度変わっても増えない
 * - 環境は記録せず、報告するときのタスクの環境で分ける。別の環境へ移ったタスクを、元の環境の CoS に見せない
 * - 記録を消すのは、報告が最後まで終わったとき。途切れた・失敗した報告の分は、次の報告に残る
 */
import { eq, like } from "drizzle-orm";
import * as z from "zod";
import { cosChatId } from "../chat/cos.ts";
import { readAppState } from "../db/app-state.ts";
import type { Db } from "../db/index.ts";
import { appState, chats, type TaskRow, tasks } from "../db/schema.ts";
import { nextRoutineOccurrence } from "../routine/schedule.ts";
import { TASK_STATUS_LABELS } from "../web/lib/task-status.ts";
import { readAuto } from "./cos-auto-entries.ts";
import {
  activeCosOf,
  type CosEvent,
  type DailyTold,
} from "./cos-event-store.ts";
import { oneLine } from "./one-line.ts";
import { isUserUpdate, type TaskUpdateOrigin } from "./update-origin.ts";

const SETTINGS_KEY = "cos-daily-report";
const RUN_KEY = "cos-daily-run";
const CHANGE_PREFIX = "cos-daily-change:";

export const cosDailyReportSchema = z.object({
  enabled: z.boolean(),
  /** 報告する時刻（monet が動く Mac の現地時刻。HH:mm）。 */
  time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/),
});
export type CosDailyReport = z.infer<typeof cosDailyReportSchema>;

const write = (db: Db, key: string, value: unknown) => {
  const row = { key, value, updatedAt: new Date() };
  db.insert(appState)
    .values(row)
    .onConflictDoUpdate({ target: appState.key, set: row })
    .run();
};
const remove = (db: Db, taskId: string) =>
  db
    .delete(appState)
    .where(eq(appState.key, CHANGE_PREFIX + taskId))
    .run();

export const readCosDailyReport = (db: Db): CosDailyReport => {
  const saved = cosDailyReportSchema.safeParse(readAppState(db, SETTINGS_KEY));
  return saved.success ? saved.data : { enabled: true, time: "09:00" };
};
export const saveCosDailyReport = (db: Db, value: CosDailyReport) =>
  write(db, SETTINGS_KEY, value);

const FIELDS = ["status", "dueDate", "progressNote"] as const;
type Field = (typeof FIELDS)[number];
const FIELD_LABELS: Record<Field, string> = {
  status: "状態",
  dueDate: "完了期限",
  progressNote: "進捗メモ",
};
type Value = string | null;
const taskChange = z.object({
  /** 前回の報告のあとに作られたタスク。 */
  created: z.boolean().default(false),
  fields: z
    .partialRecord(
      z.enum(FIELDS),
      z.object({
        /** 前回の報告時の値。 */
        before: z.string().nullable(),
        /** 最新の値。利用者の変更と、報告がオフの間の変更は含まない。 */
        after: z.string().nullable(),
        /** 最後の変更の ID。使い回さず、報告のあとに変わったことを見分ける。 */
        rev: z.string(),
      }),
    )
    .default({}),
  /** 担当の状況の自動の報告（#1244）で、このタスクを扱った環境の CoS と日時。 */
  told: z
    .object({
      env: z.string(),
      at: z.number(),
      /** その報告のあとに変わった項目。 */
      later: z.array(z.enum(FIELDS)).default([]),
    })
    .optional(),
});
type TaskChange = z.infer<typeof taskChange>;

const readChange = (db: Db, taskId: string): TaskChange | undefined => {
  const saved = taskChange.safeParse(readAppState(db, CHANGE_PREFIX + taskId));
  return saved.success ? saved.data : undefined;
};
const saveChange = (db: Db, taskId: string, change: TaskChange) => {
  if (change.created || Object.keys(change.fields).length > 0)
    write(db, CHANGE_PREFIX + taskId, change);
  else remove(db, taskId);
};

/** この環境の CoS が 1 日 1 回の報告をするか。CoS を開いたことがない環境では報告しない。 */
const reportsDaily = (db: Db, env: string) =>
  readAuto(db, env).daily && activeCosOf(db, env) !== undefined;

/** タスクの変更（before が無ければ新規作成）を、報告の材料として残す。AI は起動しない。 */
export const recordDailyChange = (
  db: Db,
  before: TaskRow | undefined,
  after: TaskRow,
  origin: TaskUpdateOrigin,
) => {
  const env = after.environmentId;
  const changed = FIELDS.filter(
    (field) => before !== undefined && before[field] !== after[field],
  );
  if (
    env === null ||
    isUserUpdate(origin) ||
    (before !== undefined && changed.length === 0) ||
    !readCosDailyReport(db).enabled ||
    !reportsDaily(db, env)
  )
    return;
  if (origin.chatId !== undefined) {
    const chat = db
      .select({ id: chats.id, groupId: chats.groupId })
      .from(chats)
      .where(eq(chats.id, origin.chatId))
      .get();
    // CoS 自身（分岐した会話を含む）の変更は、その会話のやり取りに残っている
    if (chat && (chat.groupId || chat.id) === cosChatId(env)) return;
  }
  db.transaction(
    (tx) => {
      const change = readChange(tx, after.id) ?? { created: false, fields: {} };
      if (before === undefined) change.created = true;
      else {
        const live = tx
          .select()
          .from(tasks)
          .where(eq(tasks.id, after.id))
          .get();
        for (const field of changed) {
          const saved = change.fields[field];
          // 別のプロセスの続きの変更が先に記録されていたら、最新の値を古い値に戻さない
          const late =
            saved !== undefined &&
            saved.before === after[field] &&
            live?.[field] === saved.after;
          change.fields[field] = {
            before: late || !saved ? before[field] : saved.before,
            after: late ? saved.after : after[field],
            rev: crypto.randomUUID(),
          };
          if (change.told && !change.told.later.includes(field))
            change.told.later.push(field);
        }
      }
      saveChange(tx, after.id, change);
    },
    { behavior: "immediate" },
  );
};

const localDay = (at: number, timeZone: string) =>
  Temporal.Instant.fromEpochMilliseconds(at)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
export const isSameLocalDay = (a: number, b: number, timeZone: string) =>
  localDay(a, timeZone).equals(localDay(b, timeZone));

/**
 * 決めた時刻を過ぎていて、まだ始めていない日。無ければ undefined。
 * スリープや終了で何日過ぎても、いちばん新しい日の 1 回だけになる。
 */
export const dueDailyRun = (
  db: Db,
  time: string,
  now: number,
  timeZone: string,
): string | undefined => {
  const next = localDay(
    nextRoutineOccurrence(
      { frequency: "daily", localStart: `2000-01-01T${time}`, timeZone },
      now,
    ) ?? now,
    timeZone,
  );
  const day = next.subtract({ days: 1 }).toString();
  const last = readAppState(db, RUN_KEY);
  // 時計が進んでいた間に記録した先の日付では、止めない
  return typeof last === "string" && last >= day && last <= next.toString()
    ? undefined
    : day;
};
export const startDailyRun = (db: Db, day: string) => write(db, RUN_KEY, day);

/** 報告する違い。元に戻ったものは含めない。 */
const differencesOf = (change: TaskChange, task: TaskRow) =>
  FIELDS.flatMap((field) => {
    const saved = change.fields[field];
    return saved !== undefined &&
      saved.before !== saved.after &&
      saved.before !== task[field]
      ? [{ field, before: saved.before, after: saved.after }]
      : [];
  });

const listChanges = (db: Db) =>
  db
    .select({ key: appState.key, value: appState.value })
    .from(appState)
    .where(like(appState.key, `${CHANGE_PREFIX}%`))
    .all()
    .map(({ key, value }) => {
      const taskId = key.slice(CHANGE_PREFIX.length);
      const parsed = taskChange.safeParse(value);
      const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
      return {
        taskId,
        change: parsed.success ? parsed.data : undefined,
        task: task?.archivedAt === null ? task : undefined,
      };
    });

/** 報告する変化がある環境。報告しないタスク・環境の記録は片付ける。 */
export const environmentsToReport = (db: Db): Set<string> => {
  const found = new Set<string>();
  for (const { taskId, change, task } of listChanges(db)) {
    const env = task?.environmentId;
    if (!change || !task || !env || !reportsDaily(db, env)) remove(db, taskId);
    else if (change.created || differencesOf(change, task).length > 0)
      found.add(env);
    else remove(db, taskId);
  }
  return found;
};

/** 進捗メモの変更を詳しく載せるタスクの数。超えた分は、変わったことだけを載せる。 */
const MAX_DETAILED = 30;
/** 記録の囲みを、進捗メモなどの文章から閉じられないようにする。 */
const plain = (text: string, max: number) =>
  oneLine(text.replace(/<(?=\s*\/?\s*task-changes)/gi, "＜"), max);

const noteLines = (before: Value, after: Value): string[] => {
  const split = (value: Value) =>
    (value ?? "").split("\n").filter((line) => line.trim() !== "");
  const [old, latest] = [split(before), split(after)];
  const added = latest.filter((line) => !old.includes(line)).join(" / ");
  const removed = old.filter((line) => !latest.includes(line)).join(" / ");
  return [
    ...(added === "" ? [] : [`  進捗メモに増えた行: ${plain(added, 400)}`]),
    ...(removed === ""
      ? []
      : [`  進捗メモから消えた行: ${plain(removed, 200)}`]),
    ...(added === "" && removed === "" ? ["  進捗メモの並びが変わった"] : []),
  ];
};
const labelOf = (field: Field, value: Value) =>
  field === "status"
    ? TASK_STATUS_LABELS[value as TaskRow["status"]]
    : (value ?? "なし");

const describeTask = (
  task: TaskRow,
  change: TaskChange,
  detailed: boolean,
  timeZone: string,
): string => {
  const lines: string[] = [];
  const summary: string[] = [];
  if (change.created) {
    summary.push(
      "新しいタスク",
      `状態: ${labelOf("status", task.status)}`,
      `完了期限: ${labelOf("dueDate", task.dueDate)}`,
    );
    if (detailed && task.progressNote.trim() !== "")
      lines.push(`  進捗メモ: ${plain(task.progressNote, 400)}`);
  } else
    for (const { field, before, after } of differencesOf(change, task)) {
      const later = task[field] !== after;
      if (field === "progressNote") {
        if (detailed) lines.push(...noteLines(before, after));
        else summary.push("進捗メモの変更");
        if (later)
          summary.push(
            "進捗メモはそのあとさらに変わった（今の全文は cos_tasks に task_id を指定して読む）",
          );
      } else
        summary.push(
          `${FIELD_LABELS[field]}: ${labelOf(field, before)} → ${labelOf(field, after)}${later ? `（今は ${labelOf(field, task[field])}）` : ""}`,
        );
    }
  if (change.told?.env === task.environmentId && change.told !== undefined)
    summary.push(
      `${Temporal.Instant.fromEpochMilliseconds(change.told.at).toZonedDateTimeISO(timeZone).toPlainDateTime().toString().slice(0, 16)} の自動の報告で扱った${change.told.later.length === 0 ? "" : `（そのあと変わった項目: ${change.told.later.map((field) => FIELD_LABELS[field]).join("・")}）`}`,
    );
  return [
    `- 「${plain(task.name, 100)}」 (task_id: ${task.id}) ${summary.join("、")}`.trimEnd(),
    ...lines,
  ].join("\n");
};

const valuesOf = (
  task: TaskRow,
  change: TaskChange | undefined,
): DailyTold[string] =>
  Object.fromEntries(
    FIELDS.map((field) => [
      field,
      { value: task[field], rev: change?.fields[field]?.rev },
    ]),
  );

/** 担当の状況の自動の報告を送るときの、対象のタスクの値。 */
export const seenByEvents = (db: Db, events: readonly CosEvent[]): DailyTold =>
  Object.fromEntries(
    events.flatMap(({ taskId }) => {
      const task = db.select().from(tasks).where(eq(tasks.id, taskId)).get();
      return task ? [[taskId, valuesOf(task, readChange(db, taskId))]] : [];
    }),
  );

/** 報告した環境に今もあるタスクの記録。移ったタスクの分は、移った先の報告に残す。 */
const readChangeIn = (db: Db, env: string, taskId: string) =>
  db
    .select({ env: tasks.environmentId })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .get()?.env === env
    ? readChange(db, taskId)
    : undefined;

/** 環境の報告に載せる変化と、伝えたことになる値。変化が無ければ undefined。 */
export const dailyReportOf = (
  db: Db,
  env: string,
  timeZone: string,
): { count: number; text: string; told: DailyTold } | undefined => {
  if (!readCosDailyReport(db).enabled || !readAuto(db, env).daily)
    return undefined;
  const items = listChanges(db).flatMap(({ change, task }) =>
    change !== undefined &&
    task?.environmentId === env &&
    (change.created || differencesOf(change, task).length > 0)
      ? [{ change, task }]
      : [],
  );
  if (items.length === 0) return undefined;
  return {
    count: items.length,
    text: items
      .map(({ change, task }, i) =>
        describeTask(task, change, i < MAX_DETAILED, timeZone),
      )
      .join("\n"),
    told: Object.fromEntries(
      items.map(({ change, task }) => [task.id, valuesOf(task, change)]),
    ),
  };
};

/** 報告が終わった。伝えた値を、次の報告の「前回の報告時の値」にする。 */
export const finishDailyReport = (db: Db, env: string, told: DailyTold) => {
  for (const [taskId, values] of Object.entries(told)) {
    const change = readChangeIn(db, env, taskId);
    if (change === undefined) continue;
    const fields: TaskChange["fields"] = {};
    for (const field of FIELDS) {
      const saved = change.fields[field];
      const value = values[field];
      // 報告の途中に変わった項目だけを、次の報告に残す
      if (saved && value && saved.rev !== value.rev)
        fields[field] = { ...saved, before: value.value };
    }
    saveChange(db, taskId, { created: false, fields });
  }
};

/**
 * 担当の状況の自動の報告（#1244）が終わった。伝えた「要確認」は報告の材料から外し、
 * ほかの変化には、扱ったことを添える。
 */
export const markToldByEvents = (
  db: Db,
  env: string,
  events: readonly CosEvent[],
  seen: DailyTold,
  now: number,
) => {
  for (const taskId of new Set(events.map((event) => event.taskId))) {
    const change = readChangeIn(db, env, taskId);
    if (change === undefined) continue;
    const later = FIELDS.filter(
      (field) => change.fields[field]?.rev !== seen[taskId]?.[field]?.rev,
    );
    if (
      !later.includes("status") &&
      change.fields.status?.after === "needs_review" &&
      events.some((event) => event.kind === "review" && event.taskId === taskId)
    )
      delete change.fields.status;
    saveChange(db, taskId, { ...change, told: { env, at: now, later } });
  }
};
