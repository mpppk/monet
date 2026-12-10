import type { TaskLinkRow, TaskRow, TaskStatus } from "../db/schema.ts";

type TaskRef = Pick<TaskRow, "id" | "name">;

export type TaskChange =
  | {
      kind: "task";
      action: "create" | "update" | "delete" | "archive" | "restore";
      task: TaskRef;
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
      action: "add" | "update";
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
  if (
    before.name !== after.name ||
    before.description !== after.description ||
    before.progressNote !== after.progressNote ||
    before.dueDate !== after.dueDate ||
    before.environmentId !== after.environmentId ||
    before.snoozedUntil?.getTime() !== after.snoozedUntil?.getTime() ||
    before.snoozeTarget !== after.snoozeTarget
  ) {
    record({ kind: "task", action: "update", task });
  }
};
