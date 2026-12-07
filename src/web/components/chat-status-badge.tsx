import { Loader2 } from "lucide-react";
import type { ChatDto } from "../../router.ts";
import { cn } from "../lib/utils.ts";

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
      return (
        <Loader2
          className="size-3.5 shrink-0 animate-spin text-muted-foreground"
          aria-label="生成中"
        />
      );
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
}: {
  unread?: boolean;
  snoozeAwaiting?: boolean;
}) => {
  const reasons: string[] = [];
  if (snoozeAwaiting) reasons.push("スヌーズ終了 · 対応待ち");
  if (unread) reasons.push("新しい回答");
  const label = reasons.join("。");
  return (
    <span
      role="img"
      aria-label={label}
      title={snoozeAwaiting ? label : "まだ見ていない回答があります"}
      data-unread={unread || undefined}
      data-snooze-awaiting={snoozeAwaiting || undefined}
      className={cn(
        "size-2 shrink-0 rounded-full",
        snoozeAwaiting ? "bg-amber-500" : "bg-sky-500",
      )}
    />
  );
};

/** キャッシュの残りが少ないとみなす時間（#515）。 */
export const CACHE_SHORT_MS = 10 * 60 * 1000;

/**
 * 左ペインのスレッドに出す、プロンプトキャッシュの残り（#515）。10 分より多ければ塗りつぶしの丸、
 * 10 分以下なら半分の丸。切れていれば何も出さない。段階は文言でも伝える（色だけに頼らない）。
 */
export const PromptCacheMark = ({
  expiresAt,
  now,
}: {
  expiresAt: number | undefined;
  now: number;
}) => {
  if (expiresAt === undefined || expiresAt <= now) return null;
  const long = expiresAt - now > CACHE_SHORT_MS;
  const label = long
    ? "キャッシュの残り: 10 分以上"
    : "キャッシュの残り: 10 分以下";
  return (
    <span
      role="img"
      aria-label={label}
      title={`${label}（${new Date(expiresAt).toLocaleTimeString()} まで。目安です）`}
      data-prompt-cache={long ? "long" : "short"}
      className={cn(
        // relative: 行全体を覆うボタンの ::before より上に出し、title を読めるようにする
        "relative size-2 shrink-0 rounded-full border border-emerald-500",
        long
          ? "bg-emerald-500"
          : "bg-linear-to-r from-50% from-emerald-500 to-50% to-transparent",
      )}
    />
  );
};
