import type { TaskLinkRow, TaskRow, TaskStatus } from "../db/schema.ts";

type TaskRef = Pick<TaskRow, "id" | "name">;

export type TaskUpdateField =
  | { field: "name"; before: string }
  | { field: "dueDate"; after: TaskRow["dueDate"] }
  | { field: "snooze"; until: string | null; target: TaskRow["snoozeTarget"] }
  | { field: "description" | "progressNote" | "environment" | "tags" };

export type TaskChange =
  | {
      kind: "task";
      action: "create" | "delete" | "archive" | "restore";
      task: TaskRef;
    }
  | {
      kind: "task";
      action: "update";
      task: TaskRef;
      fields?: TaskUpdateField[];
    }
  | { kind: "status"; task: TaskRef; before: TaskStatus; after: TaskStatus }
  | {
      kind: "link";
      action: "add" | "update" | "remove";
      task: TaskRef;
      link: Pick<TaskLinkRow, "url" | "label">;
    }
  | {
      kind: "checklist";
      action: "add" | "update" | "remove";
      task: TaskRef;
      name: string;
    };

export type RecordTaskChange = (change: TaskChange) => void;

export const taskRef = ({ id, name }: TaskRef): TaskRef => ({ id, name });

export const linkRef = ({
  url,
  label,
}: Pick<TaskLinkRow, "url" | "label">) => ({
  url,
  label,
});

/** 実際に変わった項目を記録する。保存日時や最後の書き手は表示の対象にしない。 */
export const recordTaskUpdates = (
  record: RecordTaskChange | undefined,
  before: TaskRow,
  after: TaskRow,
): void => {
  if (record === undefined) return;
  const task = taskRef(after);
  if (before.status !== after.status) {
    record({
      kind: "status",
      task,
      before: before.status,
      after: after.status,
    });
  }
  const fields: TaskUpdateField[] = [];
  if (before.name !== after.name)
    fields.push({ field: "name", before: before.name });
  if (before.description !== after.description)
    fields.push({ field: "description" });
  if (before.progressNote !== after.progressNote)
    fields.push({ field: "progressNote" });
  if (before.dueDate !== after.dueDate)
    fields.push({ field: "dueDate", after: after.dueDate });
  if (before.environmentId !== after.environmentId)
    fields.push({ field: "environment" });
  if (
    before.snoozedUntil?.getTime() !== after.snoozedUntil?.getTime() ||
    before.snoozeTarget !== after.snoozeTarget
  ) {
    fields.push({
      field: "snooze",
      until: after.snoozedUntil?.toISOString() ?? null,
      target: after.snoozeTarget,
    });
  }
  if (fields.length > 0)
    record({ kind: "task", action: "update", task, fields });
};
