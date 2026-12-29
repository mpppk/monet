import { ArrowRight } from "lucide-react";
import type { TaskStatus } from "../../db/schema.ts";
import { TASK_STATUS_CLASSES, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";

const Badge = ({ status }: { status: TaskStatus }) => (
  <span
    className={cn(
      "whitespace-nowrap rounded-full px-2 py-0.5 font-medium",
      TASK_STATUS_CLASSES[status],
    )}
  >
    {TASK_STATUS_LABELS[status]}
  </span>
);

/** 記録に出す、タスクの状態の「変更前 → 変更後」。文の途中にも置ける。 */
export const TaskStatusChange = ({
  before,
  after,
}: {
  before: TaskStatus;
  after: TaskStatus;
}) => (
  <span
    data-task-status-change
    className="relative inline-flex max-w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 align-middle text-xs"
  >
    <Badge status={before} />
    <ArrowRight aria-hidden className="size-3.5 text-muted-foreground" />
    {/* 矢印は読み上げとコピーに出ないので、文字でも持つ */}
    <span className="sr-only"> → </span>
    <Badge status={after} />
  </span>
);
