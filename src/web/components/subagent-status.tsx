import { Bot, CheckCircle2, CircleStop, Loader2, XCircle } from "lucide-react";
import type { SubagentData, SubagentStatus } from "../../chat/subagent.ts";
import { cn } from "../lib/utils.ts";

export const SUBAGENT_STATUS_LABELS: Record<SubagentStatus, string> = {
  running: "実行中",
  completed: "完了",
  failed: "失敗",
  stopped: "停止",
};

const STATUS_STYLE: Record<
  SubagentStatus,
  { badge: string; icon: string; Icon: typeof Loader2; spin?: boolean }
> = {
  running: {
    badge: "bg-sky-500/15 text-sky-700 dark:text-sky-400",
    icon: "text-sky-600 dark:text-sky-400",
    Icon: Loader2,
    spin: true,
  },
  completed: {
    badge: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400",
    icon: "text-emerald-600 dark:text-emerald-400",
    Icon: CheckCircle2,
  },
  failed: {
    badge: "bg-destructive/15 text-destructive",
    icon: "text-destructive",
    Icon: XCircle,
  },
  stopped: {
    badge: "bg-amber-500/15 text-amber-700 dark:text-amber-400",
    icon: "text-amber-600 dark:text-amber-400",
    Icon: CircleStop,
  },
};

/**
 * サブエージェント 1 件の実行状況を表示する行（#416）。
 * 担当内容・状態（実行中・完了・失敗・停止）に加え、エージェント名や最新の進捗要約があれば併記する。
 */
export const SubagentStatusCard = ({
  subagent,
}: {
  subagent: SubagentData;
}) => {
  const style = STATUS_STYLE[subagent.status];
  const StatusIcon = style.Icon;
  const statusLabel = SUBAGENT_STATUS_LABELS[subagent.status];

  return (
    <div
      data-subagent={subagent.id}
      data-subagent-status={subagent.status}
      className="flex flex-col gap-1 rounded-md border bg-muted/30 px-2.5 py-2 text-xs"
    >
      <div className="flex items-center gap-2">
        <Bot className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        {subagent.agentName !== undefined && (
          <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-foreground">
            {subagent.agentName}
          </span>
        )}
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">
          {subagent.description}
        </span>
        <span
          className={cn(
            "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-medium text-[11px]",
            style.badge,
          )}
        >
          <StatusIcon
            aria-hidden
            className={cn("size-3", style.icon, style.spin && "animate-spin")}
          />
          {statusLabel}
        </span>
      </div>
      {subagent.summary !== undefined && (
        <p className="pl-5 text-muted-foreground leading-relaxed">
          {subagent.summary}
        </p>
      )}
    </div>
  );
};
