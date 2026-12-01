import { LoaderCircle, MessageSquare, X } from "lucide-react";
import { createContext, useContext, useState } from "react";
import type { StatusRequestDto, TaskDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

/**
 * 承認を待っている会話（#372）。依頼を送ったタスク管理スレッドが、ツールの承認を待っていることを
 * タスク画面・カンバンに出すのに使う。
 */
export const AwaitingApprovalContext = createContext<ReadonlySet<string>>(
  new Set(),
);

/** 結果を待っている（予約・送信済みの）依頼か（#372）。 */
export const isActiveStatusRequest = (
  request: StatusRequestDto | null | undefined,
): request is StatusRequestDto & { state: "queued" | "sent" } =>
  request != null && (request.state === "queued" || request.state === "sent");

/** 処理中を示す、回るアイコン。動きを減らす設定では回さない（styles.css）。 */
export const StatusRequestSpinner = ({ className }: { className?: string }) => (
  <LoaderCircle
    aria-hidden
    data-status-request-spinner
    className={cn("status-request-spinner size-4 text-sky-600", className)}
  />
);

/**
 * 進捗の状態の変更の依頼（#372）の、処理中と失敗の表示。
 * 処理中は「『完了』に変更中…」（送る前なら「取り消す」）、失敗したら「変更されませんでした」と、
 * タスク管理スレッドを開く・直接変更する・閉じる操作を出す。
 */
export const StatusRequestNotice = ({
  api,
  task,
  onChanged,
  onOpenChat,
  compact = false,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** カンバンのカード用の小さい表示。 */
  compact?: boolean;
}) => {
  const request = task.pendingStatusRequest;
  const awaitingApproval = useContext(AwaitingApprovalContext);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (request === null) return null;
  const to = TASK_STATUS_LABELS[request.toStatus];
  const act = async (fn: () => Promise<unknown>, failure: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      await onChanged();
    } catch (cause) {
      setError(
        `${failure}: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setBusy(false);
    }
  };
  const size = compact ? "h-6 px-2 text-xs" : undefined;
  if (isActiveStatusRequest(request)) {
    return (
      <span
        className={cn(
          "flex flex-wrap items-center gap-2",
          compact ? "text-xs" : "text-sm",
        )}
        data-status-request={request.state}
      >
        <span
          role="status"
          className="flex items-center gap-1.5 text-sky-700 dark:text-sky-400"
        >
          <StatusRequestSpinner className={compact ? "size-3.5" : undefined} />
          {compact ? `→ ${to}` : `「${to}」に変更中…`}
        </span>
        {request.state === "sent" && awaitingApproval.has(request.chatId) && (
          <span className="flex items-center gap-1.5 text-amber-700 dark:text-amber-400">
            {compact
              ? "承認待ち"
              : "タスク管理スレッドで、ツールの承認を待っています。"}
            {onOpenChat !== undefined && !compact && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => onOpenChat(request.chatId)}
              >
                <MessageSquare className="size-3.5" />
                スレッドを開く
              </Button>
            )}
          </span>
        )}
        {request.state === "queued" && (
          <Button
            size="sm"
            variant="ghost"
            className={size}
            disabled={busy}
            title="タスク管理スレッドに送る前の依頼を取り消します"
            onClick={() =>
              void act(
                () => api.tasks.cancelStatusRequest({ requestId: request.id }),
                "取り消せませんでした",
              )
            }
          >
            取り消す
          </Button>
        )}
        {error !== undefined && (
          <span role="alert" className="text-destructive">
            {error}
          </span>
        )}
      </span>
    );
  }
  return (
    <span
      role="alert"
      data-status-request="failed"
      className={cn(
        "flex flex-wrap items-center gap-2 text-destructive",
        compact ? "text-xs" : "text-sm",
      )}
    >
      「{to}」に変更されませんでした。
      {onOpenChat !== undefined && (
        <Button
          size="sm"
          variant="outline"
          className={size}
          onClick={() => onOpenChat(request.chatId)}
        >
          <MessageSquare className="size-3.5" />
          タスク管理スレッドを開く
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        className={size}
        disabled={busy}
        onClick={() =>
          void act(
            () =>
              api.tasks.updateProgress({
                id: task.id,
                status: request.toStatus,
                source: compact ? "kanban" : "task_screen",
              }),
            "変更できませんでした",
          )
        }
      >
        直接変更する
      </Button>
      <Button
        size="icon"
        variant="ghost"
        className={compact ? "size-6" : "size-8"}
        aria-label="閉じる"
        disabled={busy}
        onClick={() =>
          void act(
            () => api.tasks.dismissStatusRequest({ requestId: request.id }),
            "閉じられませんでした",
          )
        }
      >
        <X className="size-3.5" />
      </Button>
      {error !== undefined && <span>{error}</span>}
    </span>
  );
};
