import { ArrowRight, Bell, ExternalLink } from "lucide-react";
import type { ThreadNoteData } from "../../chat/thread-note.ts";
import { TASK_STATUS_CLASSES, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";

/**
 * スレッド末尾へ自動で追記された記録カード（#851）。
 * 定時更新ルーティンなど別スレッドからのタスク状態変更を、AI を起動せずに表示する。
 */
export const ThreadNoteItem = ({
  data,
  delivered,
  onOpenSource,
  onOpenChat,
}: {
  data: ThreadNoteData;
  /** この記録のあとに通常の質問を送り、AI へ渡したか。 */
  delivered: boolean;
  /** 更新元の会話を開く。開けなければ undefined。 */
  onOpenSource: (() => void) | undefined;
  /** 一覧の出来事に関係する会話を開く。開けなければ undefined。 */
  onOpenChat?: ((chatId: string) => void) | undefined;
}) => {
  const change = data.taskStatusChange;
  const heading =
    data.title ??
    (change !== undefined
      ? "タスクの状態が変更されました"
      : data.kind === "watch_routine"
        ? "監視ルーティンからの通知"
        : "スレッドへの記録");

  return (
    <section
      aria-label={heading}
      data-thread-note
      data-thread-note-kind={data.kind}
      className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/30 p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium">
          <Bell className="size-4 text-muted-foreground" aria-hidden />
          {heading}
        </span>
        {change !== undefined && (
          <span className="text-muted-foreground text-xs">
            {change.taskName}
          </span>
        )}
      </header>
      {change !== undefined && (
        <div
          data-thread-note-status
          className="flex flex-wrap items-center gap-1.5 text-xs"
        >
          <span
            className={cn(
              "rounded-full px-2 py-0.5 font-medium",
              TASK_STATUS_CLASSES[change.beforeStatus],
            )}
          >
            {TASK_STATUS_LABELS[change.beforeStatus]}
          </span>
          <ArrowRight aria-hidden className="size-3.5 text-muted-foreground" />
          <span
            className={cn(
              "rounded-full px-2 py-0.5 font-medium",
              TASK_STATUS_CLASSES[change.afterStatus],
            )}
          >
            {TASK_STATUS_LABELS[change.afterStatus]}
          </span>
        </div>
      )}
      {change?.progressNote !== undefined &&
        change.progressNote.trim() !== "" && (
          <div className="text-muted-foreground text-xs">
            進捗メモ: {change.progressNote}
          </div>
        )}
      {data.entries !== undefined && (
        <ul data-thread-note-entries className="flex flex-col gap-1">
          {data.entries.map(({ key, text, chatId }) => (
            <li key={key} className="flex min-h-8 items-center gap-2">
              <span className="min-w-0 flex-1 break-words">{text}</span>
              {chatId !== undefined && onOpenChat !== undefined && (
                <Button
                  variant="outline"
                  size="sm"
                  aria-label={`会話を開く（${text}）`}
                  onClick={() => onOpenChat(chatId)}
                >
                  <ExternalLink className="size-3.5" aria-hidden />
                  会話を開く
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {data.body !== undefined && data.body.trim() !== "" && (
        <div data-thread-note-body>
          <Markdown text={data.body} />
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {data.sourceChatId !== undefined && onOpenSource !== undefined ? (
          <Button variant="outline" size="sm" onClick={onOpenSource}>
            <ExternalLink className="size-3.5" aria-hidden />
            更新元を開く
            {data.sourceLabel ? `（${data.sourceLabel}）` : ""}
          </Button>
        ) : (
          data.sourceLabel !== undefined &&
          data.sourceLabel.trim() !== "" && (
            <span className="text-muted-foreground text-xs">
              更新元: {data.sourceLabel}
            </span>
          )
        )}
        <span className="text-muted-foreground text-xs" data-thread-note-state>
          {delivered
            ? "AI に渡しました。"
            : "次にこの会話で送るときに、AI へ渡します。"}
        </span>
      </div>
    </section>
  );
};
