import { ArrowDown, ArrowUp, Minus } from "lucide-react";
import {
  TASK_PRIORITY_LABELS,
  type TaskPriority,
} from "../../task/priority.ts";
import { cn } from "../lib/utils.ts";

const PRIORITY_ICON: Record<
  TaskPriority,
  { Icon: typeof ArrowUp; color: string }
> = {
  high: { Icon: ArrowUp, color: "text-red-600 dark:text-red-400" },
  medium: { Icon: Minus, color: "text-amber-600 dark:text-amber-400" },
  low: { Icon: ArrowDown, color: "text-sky-600 dark:text-sky-400" },
};

/**
 * タスク名の直前に置く優先度アイコン（#406）。
 * 「高」は上向き、「中」は横線、「低」は下向きの形で、色に頼らず見分けられるようにする。
 */
export const TaskPriorityIcon = ({
  priority,
  className,
  icon,
  labelPrefix = "",
}: {
  priority: TaskPriority;
  className?: string;
  icon?: typeof ArrowUp;
  labelPrefix?: string;
}) => {
  const { color } = PRIORITY_ICON[priority];
  const Icon = icon ?? PRIORITY_ICON[priority].Icon;
  const label = `${labelPrefix}優先度 ${TASK_PRIORITY_LABELS[priority]}`;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-task-priority={priority}
      className={cn(
        "inline-flex shrink-0 items-center justify-center",
        color,
        className,
      )}
    >
      <Icon aria-hidden className="size-full" />
    </span>
  );
};
