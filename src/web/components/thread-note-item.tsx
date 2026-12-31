import { Bell, ExternalLink } from "lucide-react";
import { type ReactNode, useState } from "react";
import {
  COS_ACTION_NOTE_TITLE,
  COS_REPLY_NOTE_TITLE,
  isTaskEventTitle,
  TASK_EVENT_TITLE,
  type ThreadNoteData,
  type ThreadNoteEntry,
  type ThreadNoteReply,
} from "../../chat/thread-note.ts";
import { COS_ACTION_PHRASES, cosActionOf } from "../lib/cos-action-note.ts";
import { cosReplyOf, isLongReply } from "../lib/cos-reply-note.ts";
import {
  type CosStatusNote,
  cosStatusDetails,
  cosStatusOf,
} from "../lib/cos-status-note.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./markdown.tsx";
import { OpenSideChatButton } from "./open-side-chat-button.tsx";
import { TaskStatusChange } from "./task-status-change.tsx";
import { Button } from "./ui/button.tsx";
import { Tooltip } from "./ui/tooltip.tsx";
import { WorkerLink } from "./worker-link.tsx";

/** 記録の印。カードの見出しと、見出しを出さない推奨アクションの記録の行頭で共用する。 */
const NoteIcon = () => (
  <Bell className="size-4 shrink-0 text-muted-foreground" aria-hidden />
);

/** 会話の中で、利用者の発言や AI の回答と区別して出すカードの枠と見出し。 */
const NoteCard = ({
  heading,
  compact = false,
  detail,
  children,
  ...data
}: {
  heading: string;
  /** 見出しを画面に出さず、読み上げの名前だけに使う。 */
  compact?: boolean;
  detail?: ReactNode;
  children: ReactNode;
  "data-thread-note"?: boolean;
  "data-thread-note-kind"?: ThreadNoteData["kind"];
  "data-task-event"?: boolean;
}) => (
  <section
    {...data}
    aria-label={heading}
    className={cn(
      "flex flex-col gap-2 rounded-lg border border-dashed bg-muted/30 text-sm",
      compact ? "px-3 py-2" : "p-3",
    )}
  >
    {!compact && (
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium">
          <NoteIcon />
          {heading}
        </span>
        {detail}
      </header>
    )}
    {children}
  </section>
);

/**
 * 自動の報告を始めるために monet が送ったメッセージ（送信元が event）。利用者の発言ではない（#1274）。
 * 知らせた出来事を持つなら、AI を起動しない記録と同じ一覧で出す。持たない以前のものは本文を出す。
 */
export const TaskEventItem = ({
  shown,
  onOpenChat,
  onOpenSide,
  children,
}: {
  shown?: { entries: ThreadNoteEntry[]; repeated: number } | undefined;
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** 同じ会話をサイドチャットで開く。開けなければ undefined。 */
  onOpenSide?: ((chatId: string) => void) | undefined;
  /** 本文。 */
  children: ReactNode;
}) => (
  <NoteCard heading={TASK_EVENT_TITLE} data-task-event>
    {/* 質問と同じく、短ければ回答を読む間も上端に残す（sticky-question.ts が測る） */}
    <div
      data-user-message-body
      className={cn(
        "[overflow-wrap:anywhere]",
        shown === undefined && "whitespace-pre-wrap",
      )}
    >
      {shown === undefined ? (
        children
      ) : (
        <>
          <EntryList
            entries={shown.entries}
            onOpenChat={onOpenChat}
            onOpenSide={onOpenSide}
          />
          {shown.repeated > 0 && (
            <p className="text-muted-foreground">
              途切れた自動の報告をやり直します（{shown.repeated} 件）。
            </p>
          )}
        </>
      )}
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

/**
 * 推奨アクションの記録 1 件分。1 行に収め、長い名前は「を開始」などを残して省略する。
 * 全文とタスク名は、マウスを重ねるかフォーカスすると出す。
 */
const ActionEntry = ({
  action,
  chatId,
}: {
  action: NonNullable<ReturnType<typeof cosActionOf>>;
  /** 担当の会話。開けなければ undefined。 */
  chatId: string | undefined;
}) => {
  const phrase = COS_ACTION_PHRASES[action.kind];
  const task =
    action.taskName === undefined ? undefined : `タスク: ${action.taskName}`;
  return (
    <li className="py-0.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <NoteIcon />
        <Tooltip
          asChild
          describeTrigger={false}
          interactive={false}
          triggerContent={
            <span className="flex min-w-0 whitespace-nowrap">
              <span className="shrink-0">「</span>
              {chatId !== undefined ? (
                <WorkerLink
                  chatId={chatId}
                  description={task}
                  className="min-w-0 truncate"
                >
                  {action.title}
                </WorkerLink>
              ) : (
                // 開く会話が無くても、キーボードで全文を確かめられるようにする
                <button
                  type="button"
                  aria-description={task}
                  className="min-w-0 cursor-default truncate rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
                >
                  {action.title}
                </button>
              )}
              <span className="shrink-0">」{phrase}</span>
            </span>
          }
        >
          「{action.title}」{phrase}
          {task !== undefined && (
            <span className="block text-muted-foreground text-xs">{task}</span>
          )}
        </Tooltip>
      </div>
      {action.reason !== undefined && (
        <span className="block pl-5.5 text-muted-foreground text-xs [overflow-wrap:anywhere]">
          理由: {action.reason}
        </span>
      )}
    </li>
  );
};

/** 出来事に関係する会話の開き方。 */
type OpenEntryChat = {
  chatId: string;
  /** 名前を押したときの開き方。 */
  onOpenChat: (chatId: string) => void;
  /** サイドチャットで開けなければ undefined。 */
  onOpenSide: ((chatId: string) => void) | undefined;
};

const EntrySideButton = ({
  open,
  name,
}: {
  open: OpenEntryChat | undefined;
  name: string;
}) => {
  const openSide = open?.onOpenSide;
  return (
    open !== undefined &&
    openSide !== undefined && (
      <OpenSideChatButton
        label={`サイドチャットで開く（${name}）`}
        className="ml-auto shrink-0"
        onClick={() => openSide(open.chatId)}
      />
    )
  );
};

/**
 * 状態の変更 1 件分。タスク名と変更前後の状態だけを 1 行に並べる。
 * 名前の全文・変更元の会話名・理由は、名前にマウスを重ねるかフォーカスすると出す。
 */
const StatusEntry = ({
  status,
  open,
}: {
  status: CosStatusNote;
  open: OpenEntryChat | undefined;
}) => {
  const details = cosStatusDetails(status);
  const description = details.join("\n");
  return (
    // 名前は省略して 1 行に収め、それでも入らない狭い幅でだけ折り返す
    <li className="flex min-h-8 flex-wrap items-center gap-x-2">
      <Tooltip
        asChild
        describeTrigger={false}
        interactive={false}
        triggerContent={
          <span className="flex min-w-0 max-w-fit grow basis-24">
            {open !== undefined ? (
              <WorkerLink
                chatId={open.chatId}
                description={description}
                className="min-w-0 truncate"
                onOpenSide={open.onOpenChat}
              >
                {status.taskName}
              </WorkerLink>
            ) : (
              // 開く会話が無くても、キーボードで詳細を確かめられるようにする
              <button
                type="button"
                aria-description={description}
                className="min-w-0 cursor-default truncate rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
              >
                {status.taskName}
              </button>
            )}
          </span>
        }
      >
        {status.taskName}
        {details.map((detail) => (
          <span key={detail} className="block text-muted-foreground text-xs">
            {detail}
          </span>
        ))}
      </Tooltip>{" "}
      <span className="max-w-full shrink-0">
        <TaskStatusChange
          before={status.beforeStatus}
          after={status.afterStatus}
        />
      </span>
      <EntrySideButton open={open} name={status.taskName} />
    </li>
  );
};

/** 状態の変更ではない出来事。文はすべて出し、先頭の「タスク名」の会話「会話名」（以前の記録では「の担当」）をリンクにする。 */
const EventEntry = ({
  text,
  icon,
  open,
}: {
  text: string;
  icon: boolean;
  open: OpenEntryChat | undefined;
}) => {
  const name = /^「.*?」(?=: )/.exec(text)?.[0] ?? text;
  return (
    <li className="flex min-h-8 items-center gap-2">
      {icon && <NoteIcon />}
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        {open === undefined ? (
          text
        ) : (
          <>
            <WorkerLink chatId={open.chatId} onOpenSide={open.onOpenChat}>
              {name}
            </WorkerLink>
            {text.slice(name.length)}
          </>
        )}
      </span>
      <EntrySideButton open={open} name={name} />
    </li>
  );
};

const NoteEntry = ({
  entry,
  icon,
  action,
  reply,
  onOpenChat,
  onOpenSide,
}: {
  entry: ThreadNoteEntry;
  /** 見出しの代わりに、行頭へ記録の印を出す。 */
  icon: boolean;
  /** 推奨アクションの記録として短く出せるときの値。 */
  action: ReturnType<typeof cosActionOf>;
  /** 確認事項への回答の記録として出せるときの値。 */
  reply: ReturnType<typeof cosReplyOf>;
  /** アクション名は、開始済みアクションと同じ開き方のリンクにするので、開けるかの判定だけに使う。 */
  onOpenChat: ((chatId: string) => void) | undefined;
  onOpenSide: ((chatId: string) => void) | undefined;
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
      <ActionEntry
        action={action}
        chatId={onOpenChat === undefined ? undefined : chatId}
      />
    );
  // 開く会話が分からなければ、リンクもアイコンも出さない
  const open =
    chatId === undefined || onOpenChat === undefined
      ? undefined
      : { chatId, onOpenChat, onOpenSide };
  const status = cosStatusOf(entry);
  return status === undefined ? (
    <EventEntry text={text} icon={icon} open={open} />
  ) : (
    <StatusEntry status={status} open={open} />
  );
};

const EntryList = ({
  entries,
  title,
  onOpenChat,
  onOpenSide,
}: {
  entries: readonly ThreadNoteEntry[];
  /** 記録の見出し。出し方の違う記録を見分ける。 */
  title?: string | undefined;
  onOpenChat: ((chatId: string) => void) | undefined;
  onOpenSide: ((chatId: string) => void) | undefined;
}) =>
  entries.length > 0 && (
    <ul data-thread-note-entries className="flex flex-col gap-1">
      {entries.map((entry) => (
        <NoteEntry
          key={entry.key}
          entry={entry}
          icon={title === COS_ACTION_NOTE_TITLE}
          action={
            title === COS_ACTION_NOTE_TITLE ? cosActionOf(entry) : undefined
          }
          reply={title === COS_REPLY_NOTE_TITLE ? cosReplyOf(entry) : undefined}
          onOpenChat={onOpenChat}
          onOpenSide={onOpenSide}
        />
      ))}
    </ul>
  );

/**
 * スレッド末尾へ自動で追記された記録カード（#851）。
 * 定時更新ルーティンなど別スレッドからのタスク状態変更を、AI を起動せずに表示する。
 */
export const ThreadNoteItem = ({
  data,
  delivered,
  onOpenSource,
  onOpenChat,
  onOpenSide,
}: {
  data: ThreadNoteData;
  /** この記録のあとに通常の質問を送り、AI へ渡したか。 */
  delivered: boolean;
  /** 更新元の会話を開く。開けなければ undefined。 */
  onOpenSource: (() => void) | undefined;
  /** 一覧の出来事に関係する会話を開く。開けなければ undefined。 */
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** 同じ会話をサイドチャットで開く。開けなければ undefined。 */
  onOpenSide?: ((chatId: string) => void) | undefined;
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
  // 更新元を持たず、AI へ渡したかの案内も出さない記録は、下の行ごと出さない
  const plain = actions || replies || isTaskEventTitle(data.title);

  return (
    <NoteCard
      heading={heading}
      compact={actions}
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
        <div data-thread-note-status className="flex">
          <TaskStatusChange
            before={change.beforeStatus}
            after={change.afterStatus}
          />
        </div>
      )}
      {change?.progressNote !== undefined &&
        change.progressNote.trim() !== "" && (
          <div className="text-muted-foreground text-xs">
            進捗メモ: {change.progressNote}
          </div>
        )}
      {data.entries !== undefined && (
        <EntryList
          entries={data.entries}
          title={data.title}
          onOpenChat={onOpenChat}
          onOpenSide={onOpenSide}
        />
      )}
      {data.body !== undefined && data.body.trim() !== "" && (
        <div data-thread-note-body>
          <Markdown text={data.body} />
        </div>
      )}
      {!plain && (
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
