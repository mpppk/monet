import { ArrowRight, Bell, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  COS_ACTION_NOTE_TITLE,
  COS_REPLY_NOTE_TITLE,
  type ThreadNoteData,
  type ThreadNoteEntry,
  type ThreadNoteReply,
} from "../../chat/thread-note.ts";
import { COS_ACTION_PHRASES, cosActionOf } from "../lib/cos-action-note.ts";
import { cosReplyOf, isLongReply } from "../lib/cos-reply-note.ts";
import { TASK_STATUS_CLASSES, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";
import { WorkerLink } from "./worker-link.tsx";

/** 会話の中で、利用者の発言や AI の回答と区別して出すカードの枠と見出し。 */
const NoteCard = ({
  heading,
  detail,
  children,
  ...data
}: {
  heading: string;
  detail?: ReactNode;
  children: ReactNode;
  "data-thread-note"?: boolean;
  "data-thread-note-kind"?: ThreadNoteData["kind"];
  "data-task-event"?: boolean;
}) => (
  <section
    {...data}
    aria-label={heading}
    className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/30 p-3 text-sm"
  >
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex items-center gap-1.5 font-medium">
        <Bell className="size-4 text-muted-foreground" aria-hidden />
        {heading}
      </span>
      {detail}
    </header>
    {children}
  </section>
);

/** 自動の報告を始めるために monet が送ったメッセージ（送信元が event）。利用者の発言ではない（#1274）。 */
export const TaskEventItem = ({ children }: { children: ReactNode }) => (
  <NoteCard heading="タスクイベント" data-task-event>
    {/* 質問と同じく、短ければ回答を読む間も上端に残す（sticky-question.ts が測る） */}
    <div
      data-user-message-body
      className="whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {children}
    </div>
  </NoteCard>
);

/** 確認事項への回答 1 問分。長い文は 3 行までにし、押すと全文を出す（#1278）。 */
const ReplyEntry = ({
  reply,
  chatId,
}: {
  reply: ThreadNoteReply;
  /** 担当の会話。開けなければ undefined。 */
  chatId: string | undefined;
}) => {
  const [full, setFull] = useState(false);
  const long = isLongReply(reply.question) || isLongReply(reply.answer);
  return (
    <li className="py-0.5 [overflow-wrap:anywhere]">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2">
        {(
          [
            ["質問", reply.question],
            ["回答", reply.answer],
          ] as const
        ).map(([label, text]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd
              className={cn(
                "whitespace-pre-wrap",
                !full && isLongReply(text) && "line-clamp-3",
              )}
            >
              {text}
            </dd>
          </div>
        ))}
      </dl>
      {long && (
        <button
          type="button"
          aria-expanded={full}
          className="ml-9 block text-muted-foreground text-xs underline"
          onClick={() => setFull((current) => !current)}
        >
          {full ? "短く表示" : "全文を表示"}
        </button>
      )}
      <span className="block text-muted-foreground text-xs">
        {chatId !== undefined ? (
          <WorkerLink chatId={chatId}>{reply.name}</WorkerLink>
        ) : (
          reply.name
        )}
      </span>
    </li>
  );
};

const NoteEntry = ({
  entry,
  action,
  reply,
  onOpenChat,
}: {
  entry: ThreadNoteEntry;
  /** 推奨アクションの記録として短く出せるときの値。 */
  action: ReturnType<typeof cosActionOf>;
  /** 確認事項への回答の記録として出せるときの値。 */
  reply: ReturnType<typeof cosReplyOf>;
  /** アクション名は、開始済みアクションと同じ開き方のリンクにするので、開けるかの判定だけに使う。 */
  onOpenChat: ((chatId: string) => void) | undefined;
}) => {
  const { text, chatId } = entry;
  if (reply !== undefined)
    return (
      <ReplyEntry
        reply={reply}
        chatId={onOpenChat === undefined ? undefined : chatId}
      />
    );
  if (action !== undefined)
    return (
      <li className="py-0.5 [overflow-wrap:anywhere]">
        「
        {chatId !== undefined && onOpenChat !== undefined ? (
          <WorkerLink chatId={chatId}>{action.title}</WorkerLink>
        ) : (
          action.title
        )}
        」{COS_ACTION_PHRASES[action.kind]}
        {action.taskName !== undefined && (
          <span className="block text-muted-foreground text-xs">
            {action.taskName}
          </span>
        )}
        {action.reason !== undefined && (
          <span className="block text-muted-foreground text-xs">
            理由: {action.reason}
          </span>
        )}
      </li>
    );
  return (
    <li className="flex min-h-8 items-center gap-2">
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
  );
};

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

  const actions = data.title === COS_ACTION_NOTE_TITLE;
  const replies = data.title === COS_REPLY_NOTE_TITLE;

  return (
    <NoteCard
      heading={heading}
      data-thread-note
      data-thread-note-kind={data.kind}
      detail={
        change !== undefined && (
          <span className="text-muted-foreground text-xs">
            {change.taskName}
          </span>
        )
      }
    >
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
          {data.entries.map((entry) => (
            <NoteEntry
              key={entry.key}
              entry={entry}
              action={actions ? cosActionOf(entry) : undefined}
              reply={replies ? cosReplyOf(entry) : undefined}
              onOpenChat={onOpenChat}
            />
          ))}
        </ul>
      )}
      {data.body !== undefined && data.body.trim() !== "" && (
        <div data-thread-note-body>
          <Markdown text={data.body} />
        </div>
      )}
      {!actions && !replies && (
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
          <span
            className="text-muted-foreground text-xs"
            data-thread-note-state
          >
            {delivered
              ? "AI に渡しました。"
              : "次にこの会話で送るときに、AI へ渡します。"}
          </span>
        </div>
      )}
    </NoteCard>
  );
};
