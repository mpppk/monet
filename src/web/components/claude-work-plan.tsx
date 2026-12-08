import { Check, Circle, CircleStop, Loader2 } from "lucide-react";
import type { WorkPlanItem } from "../../chat/claude-work-plan.ts";

export const ClaudeWorkPlan = ({
  items,
  streaming,
}: {
  items: readonly WorkPlanItem[];
  streaming: boolean;
}) => (
  <ol
    aria-label="Claude の作業手順"
    className="flex flex-col gap-1 rounded-md border bg-muted/30 px-3 py-2 text-xs"
  >
    {items.map((item) => {
      const running = item.status === "in_progress" && streaming;
      const completed = item.status === "completed";
      const stopped = item.status === "in_progress" && !streaming;
      const Icon = running
        ? Loader2
        : completed
          ? Check
          : stopped
            ? CircleStop
            : Circle;
      const label = running
        ? "実行中"
        : completed
          ? "完了"
          : stopped
            ? "途中まで実行"
            : "未着手";
      return (
        <li
          key={item.id}
          className="flex items-start gap-2"
          data-work-plan-status={item.status}
        >
          <Icon
            aria-label={label}
            className={
              running
                ? "mt-0.5 size-3 shrink-0 animate-spin text-sky-600 dark:text-sky-400"
                : completed
                  ? "mt-0.5 size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                  : "mt-0.5 size-3 shrink-0 text-muted-foreground"
            }
          />
          <span>
            {running && item.activeForm ? item.activeForm : item.subject}
          </span>
        </li>
      );
    })}
  </ol>
);
