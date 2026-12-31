import { Play } from "lucide-react";
import { useEffect, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { OpenSideChatButton } from "./open-side-chat-button.tsx";
import {
  extrasOf,
  QueueFailureNote,
  type QueueItem,
  type QueueState,
  textOf,
  WorktreeWarning,
} from "./queue-panel.tsx";
import { Button } from "./ui/button.tsx";
import { WorkerLink } from "./worker-link.tsx";

/**
 * 自動委任を止めている、委任先の一時停止中の予約。開いただけでは再開せず、担当と予約の内容を確かめてから再開する。
 * 予約の編集・取り消しは、担当の会話で行う。
 */
export function CosPausedQueue({
  api,
  chatId,
  chatName,
  disabled,
  onOpenSide,
  onResume,
}: {
  api: ApiClient;
  /** 担当の会話。 */
  chatId: string;
  chatName: string | null | undefined;
  disabled: boolean;
  onOpenSide: ((id: string) => void) | undefined;
  /** 表示している予約を渡す。変わっていたら、サーバが再開を断る。 */
  onResume: (items: QueueItem[]) => Promise<void>;
}) {
  const owner = useColumnDocument() ?? document;
  const [state, setState] = useState<QueueState>();
  const [failed, setFailed] = useState(false);
  // 再開を試すたびに増やし、断られたときに最新の予約をすぐ読み直す
  const [attempts, setAttempts] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 再開を試したら読み直す
  useEffect(() => {
    let latest = 0;
    const load = async () => {
      const key = ++latest;
      try {
        const next = await api.queue.list({ chatId });
        if (key !== latest) return;
        setState(next);
        setFailed(false);
      } catch {
        if (key === latest) setFailed(true);
      }
    };
    void load();
    const view = owner.defaultView ?? window;
    const timer = view.setInterval(() => {
      if (!owner.hidden) void load();
    }, 3000);
    return () => {
      latest = -1;
      view.clearInterval(timer);
    };
  }, [api, chatId, owner, attempts]);
  const name = chatName || "既存スレッド";
  const items = state?.items ?? [];
  const uncertain = items.some((item) => item.status !== "pending");
  return (
    <section
      aria-label={`会話「${name}」の一時停止中の予約`}
      className="flex flex-col gap-2"
    >
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          会話 <WorkerLink chatId={chatId}>{name}</WorkerLink>
          {state && ` · 予約 ${items.length} 件`}
        </span>
        {onOpenSide && (
          <OpenSideChatButton
            label={`会話「${name}」をサイドチャットで開く`}
            onClick={() => onOpenSide(chatId)}
          />
        )}
      </div>
      {failed && (
        <p role="alert" className="text-destructive">
          予約を読み込めませんでした。
        </p>
      )}
      {!state && !failed && (
        <p className="text-muted-foreground">予約を読み込んでいます…</p>
      )}
      {state?.failure && <QueueFailureNote failure={state.failure} />}
      {state && <WorktreeWarning state={state} />}
      {items.length > 0 && (
        <>
          <ol className="flex list-decimal flex-col gap-1 pl-5">
            {items.map((item) => (
              <li key={item.id}>
                <span className="block max-h-32 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                  {textOf(item.parts) || "（本文なし）"}
                </span>
                {extrasOf(item.parts) && (
                  <span className="text-muted-foreground">
                    {extrasOf(item.parts)}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <p className="text-muted-foreground">
            再開すると、依頼先の会話へ上から順に 1
            件ずつ送ります。すべての回答が終わり、ほかの条件もそろうと、この提案が始まります。編集や取り消しは依頼先の会話でできます。
          </p>
          {uncertain && (
            <p className="text-amber-700 dark:text-amber-400">
              送信済みか確認できない予約があります。依頼先の会話で、送るか取り消してください。
            </p>
          )}
          <Button
            size="sm"
            className="self-start"
            disabled={disabled || failed || uncertain}
            onClick={() =>
              void onResume(items).then(() => setAttempts((n) => n + 1))
            }
          >
            <Play className="size-3.5" aria-hidden />
            {items.length} 件の予約を再開
          </Button>
        </>
      )}
    </section>
  );
}
