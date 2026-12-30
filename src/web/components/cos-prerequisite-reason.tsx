import { useId, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { ChatStatusBadge } from "./chat-status-badge.tsx";
import { WORKER_LINK_STYLE, WorkerLink } from "./worker-link.tsx";

type Unmet = NonNullable<
  Awaited<ReturnType<ApiClient["cos"]["automatic"]>>
>["waiting"][number]["prerequisites"][number];
type Prerequisite = NonNullable<Unmet["task"]>;

const nameOf = (chat: Prerequisite["chats"][number]) => {
  const thread = chat.title || "新しいスレッド";
  return chat.parentId === null
    ? thread
    : `${thread} › ${chat.branchTitle || "名前のない会話"}`;
};

/**
 * 「○○ の完了待ち」。○○ を押すと、前提タスクの担当の会話をサイドチャットで開く。
 * 担当が複数なら選ぶ一覧を下に開き、開ける会話が無ければ文字のまま出す。
 */
function CosPrerequisiteReason({
  label,
  prerequisite: { name, chats },
  onOpenSide,
}: {
  /** 「開始待ち」など、理由の前に出す状態。一覧に並べるときは省く。 */
  label?: string;
  prerequisite: Prerequisite;
  onOpenSide: ((id: string) => void) | undefined;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [only] = chats;
  const several = !!onOpenSide && chats.length > 1;
  return (
    <>
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {label && `${label} · `}
        {several ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={open ? id : undefined}
            title="担当の会話を選んで、サイドチャットで開く"
            className={`${WORKER_LINK_STYLE} text-left`}
            onClick={() => setOpen(!open)}
          >
            {name}
          </button>
        ) : onOpenSide && only ? (
          <WorkerLink
            chatId={only.id}
            title={`「${nameOf(only)}」をサイドチャットで開く`}
            onOpenSide={onOpenSide}
          >
            {name}
          </WorkerLink>
        ) : (
          name
        )}{" "}
        の完了待ち
      </span>
      {several && open && (
        <ul
          id={id}
          aria-label={`「${name}」の担当の会話`}
          className="flex w-full flex-col gap-1 rounded-md border bg-muted/40 p-2"
        >
          {chats.map((chat) => (
            <li key={chat.id} className="flex items-center gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <WorkerLink
                  chatId={chat.id}
                  title="サイドチャットで開く"
                  onOpenSide={onOpenSide}
                >
                  {nameOf(chat)}
                </WorkerLink>
              </span>
              <ChatStatusBadge status={chat.status} />
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 満たされていない前提の理由。前提が複数なら、残りの件数と 1 件ずつの理由を並べる。 */
export function CosPrerequisites({
  label,
  total,
  prerequisites,
  onOpenSide,
}: {
  label: string;
  /** 完了したものも含めた、前提の件数。 */
  total: number;
  prerequisites: Unmet[];
  onOpenSide: ((id: string) => void) | undefined;
}) {
  const reason = ({ text, task }: Unmet, prefix?: string) =>
    task ? (
      <CosPrerequisiteReason
        // 待つタスクが変わったら、開いた一覧を閉じる
        key={task.taskId}
        {...(prefix ? { label: prefix } : {})}
        prerequisite={task}
        onOpenSide={onOpenSide}
      />
    ) : (
      <span className="[overflow-wrap:anywhere]">
        {prefix && `${prefix} · `}
        {text}
      </span>
    );
  const [only] = prerequisites;
  if (total === 1 && only) return reason(only, label);
  return (
    <>
      <span>
        {label} · 前提{total}件中{prerequisites.length}件が未完了
      </span>
      <ul
        aria-label="未完了の前提"
        className="flex list-disc flex-col gap-1 pl-4"
      >
        {prerequisites.map((item, index) => (
          // 同じ理由が並ぶことがあり、並びは前提の順で変わらない
          // biome-ignore lint/suspicious/noArrayIndexKey: 理由だけの項目には ID が無い
          <li key={item.task?.taskId ?? `${index}:${item.text}`}>
            {reason(item)}
          </li>
        ))}
      </ul>
    </>
  );
}
