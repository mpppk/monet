import { Loader2 } from "lucide-react";
import type { ChatDto } from "../../router.ts";
import { cn } from "../lib/utils.ts";

/** 回答を生成している印。左ペインのスレッドや、開始済みアクションで使う。 */
export const RunningIcon = () => (
  <span role="img" aria-label="生成中" title="生成中" className="shrink-0">
    <Loader2
      className="size-3.5 animate-spin text-muted-foreground"
      aria-hidden
    />
  </span>
);

/**
 * 会話（スレッド）の状態の印。回答中・承認待ち・エラーのときだけ出す。
 * unread なら、回答済みの会話に「新しい回答」の印を出す（#234）。
 */
export const ChatStatusBadge = ({
  status,
  unread = false,
}: {
  status: ChatDto["status"];
  unread?: boolean;
}) => {
  switch (status) {
    case "running":
      return <RunningIcon />;
    case "awaiting_approval":
      return (
        <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-400">
          承認待ち
        </span>
      );
    case "error":
      return (
        <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">
          エラー
        </span>
      );
    default:
      return unread ? (
        <span
          className="flex shrink-0 items-center gap-1 text-[10px] text-sky-700 dark:text-sky-400"
          title="開いていない間に回答し終えました"
        >
          <span aria-hidden className="size-2 rounded-full bg-sky-500" />
          新しい回答
        </span>
      ) : null;
  }
};

/**
 * 左ペインの未読・スヌーズ終了の印（#234・#582）。両方に当てはまってもドットは一つ。
 */
export const SidebarActivityDot = ({
  unread = true,
  snoozeAwaiting = false,
  cos = false,
}: {
  unread?: boolean;
  snoozeAwaiting?: boolean;
  /** 環境の行に出す、CoS の会話の未読（#1261）。 */
  cos?: boolean;
}) => {
  const reasons: string[] = [];
  if (snoozeAwaiting) reasons.push("スヌーズ終了 · 対応待ち");
  if (unread) reasons.push(cos ? "CoSの新しい報告" : "新しい回答");
  const label = reasons.join("。");
  return (
    <span
      role="img"
      aria-label={label}
      title={
        snoozeAwaiting
          ? label
          : cos
            ? "CoSにまだ見ていない報告があります"
            : "まだ見ていない回答があります"
      }
      data-unread={unread || undefined}
      data-snooze-awaiting={snoozeAwaiting || undefined}
      className={cn(
        "size-2 shrink-0 rounded-full",
        snoozeAwaiting ? "bg-amber-500" : "bg-sky-500",
      )}
    />
  );
};

/** プロンプトキャッシュの残りを、元の TTL に対する 4 段階で出す。 */
export const PromptCacheMark = ({
  expiresAt,
  ttlSeconds,
  source,
  now,
}: {
  expiresAt: number;
  ttlSeconds: number;
  source?: "codex" | "copilot" | undefined;
  now: number;
}) => {
  if (expiresAt <= now) return null;
  const remaining = (expiresAt - now) / (ttlSeconds * 1000);
  const quarters = Math.ceil(Math.min(1, remaining) * 4);
  const label = `キャッシュの残り: ${quarters}/4`;
  const note =
    source === "codex"
      ? "Codex から期限は返されないため、目安です"
      : source === "copilot"
        ? "GitHub Copilot が報告した期限"
        : "目安です";
  return (
    <span
      role="img"
      aria-label={label}
      title={`${label}（${new Date(expiresAt).toLocaleTimeString()} まで。${note}）`}
      data-prompt-cache={quarters}
      className="relative size-2.5 shrink-0 rounded-full border border-current text-emerald-500"
      style={{
        backgroundImage: `conic-gradient(currentColor ${quarters * 25}%, transparent 0)`,
      }}
    />
  );
};
