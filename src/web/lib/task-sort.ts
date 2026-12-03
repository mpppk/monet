import type { TaskDto } from "../../router.ts";
import { TASK_PRIORITIES } from "../../task/priority.ts";

export const TASK_SORT_LABELS = {
  default: "既定の並び順",
  created_newest: "追加日時・新しい順",
  created_oldest: "追加日時・古い順",
  updated_newest: "更新日時・新しい順",
  updated_oldest: "更新日時・古い順",
  due_nearest: "完了期限・近い順",
  due_farthest: "完了期限・遠い順",
  priority_highest: "優先度・高い順",
  priority_lowest: "優先度・低い順",
  start_earliest: "開始日時・早い順",
  start_latest: "開始日時・遅い順",
};

export type TaskSort = keyof typeof TASK_SORT_LABELS;

export const taskSortOf = (value: unknown): TaskSort =>
  typeof value === "string" && Object.hasOwn(TASK_SORT_LABELS, value)
    ? (value as TaskSort)
    : "default";

type SortableTask = Pick<
  TaskDto,
  "createdAt" | "updatedAt" | "dueDate" | "startAt" | "priority"
>;

/** 未設定の完了期限・開始日時・優先度は、昇順でも降順でも設定済みの後ろに置く。 */
const compareOptional = <T extends number | string>(
  a: T | null,
  b: T | null,
  direction: 1 | -1,
) => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return (a < b ? -1 : 1) * direction;
};

const priorityRank = (priority: SortableTask["priority"]) =>
  priority === null ? null : TASK_PRIORITIES.indexOf(priority);

const compareDate = (a: Date | string, b: Date | string) =>
  new Date(a).getTime() - new Date(b).getTime();

const timeOf = (value: Date | string | null): number | null =>
  value === null ? null : new Date(value).getTime();

/** 開始日時の順に並べているか（左ペインの各タスクに開始時刻を出す。#443）。 */
export const sortsByStartAt = (sort: TaskSort): boolean =>
  sort === "start_earliest" || sort === "start_latest";

const comparators: Record<
  Exclude<TaskSort, "default">,
  (a: SortableTask, b: SortableTask) => number
> = {
  created_newest: (a, b) => compareDate(b.createdAt, a.createdAt),
  created_oldest: (a, b) => compareDate(a.createdAt, b.createdAt),
  updated_newest: (a, b) => compareDate(b.updatedAt, a.updatedAt),
  updated_oldest: (a, b) => compareDate(a.updatedAt, b.updatedAt),
  due_nearest: (a, b) => compareOptional(a.dueDate, b.dueDate, 1),
  due_farthest: (a, b) => compareOptional(a.dueDate, b.dueDate, -1),
  priority_highest: (a, b) =>
    compareOptional(priorityRank(a.priority), priorityRank(b.priority), 1),
  priority_lowest: (a, b) =>
    compareOptional(priorityRank(a.priority), priorityRank(b.priority), -1),
  start_earliest: (a, b) =>
    compareOptional(timeOf(a.startAt), timeOf(b.startAt), 1),
  start_latest: (a, b) =>
    compareOptional(timeOf(a.startAt), timeOf(b.startAt), -1),
};

/** 同じ値のタスクは、渡された順を保つ（既定の並び順）。 */
export const sortTasks = <T extends SortableTask>(
  tasks: T[],
  sort: TaskSort,
): T[] => (sort === "default" ? tasks : tasks.toSorted(comparators[sort]));
