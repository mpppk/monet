import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { ApiClient } from "../lib/orpc.ts";
import { useColumnDocument } from "./column-window.tsx";
import { ReplyBatch } from "./reply-batch.tsx";
import { Button } from "./ui/button.tsx";

type Rows = Awaited<ReturnType<ApiClient["replies"]["list"]>>;

// 前回の取得が終わってから次を予約し、画面を離れた後に返った結果は捨てる。
function useRefresh<T>(load: () => Promise<T>, initial: T) {
  const [value, setValue] = useState(initial);
  const [version, setVersion] = useState(0);
  const [failed, setFailed] = useState(false);
  const owner = useColumnDocument() ?? document;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 操作の直後にも再取得する
  useEffect(() => {
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    const run = async () => {
      try {
        const next = await load();
        if (!closed) {
          setValue(next);
          setFailed(false);
        }
      } catch {
        if (!closed) setFailed(true);
      }
      if (!closed) timer = setTimeout(run, 3000);
    };
    void run();
    const refresh = () => setVersion((v) => v + 1);
    owner.defaultView?.addEventListener("focus", refresh);
    return () => {
      closed = true;
      clearTimeout(timer);
      owner.defaultView?.removeEventListener("focus", refresh);
    };
  }, [load, version, owner]);
  return { value, failed, refresh: () => setVersion((v) => v + 1) };
}
export function useReplyCounts(api: ApiClient) {
  const { value } = useRefresh(
    useCallback(() => api.replies.counts(), [api]),
    [],
  );
  useEffect(() => {
    for (const { env, expired } of value)
      for (const until of expired) {
        const key = `monet.replyWake:${env}`;
        if (Number(localStorage.getItem(key)) >= until) continue;
        localStorage.setItem(key, String(until));
        if (
          typeof Notification !== "undefined" &&
          Notification.permission === "granted"
        )
          new Notification("monet: 返事待ちのスヌーズが終了しました", {
            tag: key,
          });
      }
  }, [value]);
  return new Map(value.map((row) => [row.env, row.count]));
}

export function ReplyInbox({
  api,
  id,
  header,
  open,
  status,
}: {
  api: ApiClient;
  id: string;
  header: HTMLElement | null | undefined;
  open: ((id: string) => void) | undefined;
  status: string;
}) {
  // biome-ignore lint/correctness/useExhaustiveDependencies: 承認待ちの開始・終了時にも再取得する
  const load = useCallback(() => api.replies.list({ id }), [api, id, status]);
  const { value: rows, refresh, failed } = useRefresh<Rows>(load, []);
  const [error, setError] = useState("");
  const owner = useColumnDocument() ?? document;
  const counter = (
    <span className="whitespace-nowrap text-xs text-amber-700 dark:text-amber-300">
      返事待ち {rows.length}件
    </span>
  );
  const snooze = async (row: Rows[number]) => {
    try {
      const ok = await api.replies.snooze({
        id,
        number: row.number,
        messageId: row.messageId,
        minutes: 60,
      });
      setError(ok ? "" : "最新の状態を確認してください。");
    } catch {
      setError("スヌーズできませんでした。");
    }
    refresh();
  };
  return (
    <section
      aria-label="返事待ち"
      className="empty:hidden max-h-96 space-y-1 overflow-auto rounded-lg border border-amber-500/40 bg-amber-500/5 p-2 text-sm"
    >
      {rows.length > 0 && (
        <div className="flex items-center gap-2 font-medium">
          返事待ち{header ? createPortal(counter, header) : counter}
        </div>
      )}
      {rows.map((row) => (
        <div
          key={row.number}
          className="flex flex-wrap items-center gap-2 border-t py-1"
        >
          <div className="min-w-36 flex-1">
            <div className="text-xs text-muted-foreground">
              #{row.number}　{row.title}
              {row.until > 0 && <span role="status"> ・スヌーズ終了</span>}
            </div>
            {row.questions.length ? (
              row.questions.map((q) => <p key={q.question}>{q.question}</p>)
            ) : (
              <p>承認待ち ・ {row.tool}</p>
            )}
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              if (row.chatId !== id) {
                open?.(row.chatId);
                return;
              }
              const el = row.approvalId
                ? owner.querySelector(
                    `[data-reply-id="${CSS.escape(row.approvalId)}"]`,
                  )
                : owner.querySelector(
                    `[data-message-id="${CSS.escape(row.messageId)}"]`,
                  );
              el?.scrollIntoView({ block: "center" });
            }}
          >
            {row.approvalId && !row.questions.length
              ? "承認カードを開く"
              : "元の質問を開く"}
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void snooze(row)}>
            1時間スヌーズ
          </Button>
        </div>
      ))}
      <ReplyBatch api={api} id={id} rows={rows} refresh={refresh} />
      {(failed || error) && (
        <p role="alert">{error || "返事待ちを更新できませんでした。"}</p>
      )}
    </section>
  );
}
