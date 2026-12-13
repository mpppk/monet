import { Trash2 } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import {
  GEMINI_HOME,
  type GeminiQuestion,
  isGeminiConversation,
} from "../../chat/gemini-question.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { ChromeFocusContext } from "../lib/task-links.ts";
import { Button } from "./ui/button.tsx";

const isLocalHost = () =>
  typeof location !== "undefined" &&
  ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);

export const GeminiItem = ({
  api,
  chatId,
  messageId,
  data,
  onDeleted,
}: {
  api: ApiClient;
  chatId: string;
  messageId: string;
  data: GeminiQuestion;
  onDeleted?: ((inheritedCount: number) => void) | undefined;
}) => {
  const canFocusChrome = useContext(ChromeFocusContext) !== undefined;
  const [url, setUrl] = useState(data.url);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [deleting, setDeleting] = useState(false);
  useEffect(() => {
    if (url || !data.tracking) return;
    let active = true;
    const timer = setInterval(async () => {
      if (Date.now() - data.openedAt > 130000) {
        clearInterval(timer);
        return;
      }
      const result = await api.chat
        .geminiUrl({ chatId, messageId })
        .catch(() => null);
      if (active && result) setUrl(result);
    }, 3000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [api, chatId, messageId, url, data]);
  const valid = url && isGeminiConversation(url);
  return (
    <article className="space-y-3 rounded-lg border bg-muted/30 p-4 text-sm">
      <div className="flex items-start justify-between gap-2">
        <a
          href={valid ? url : GEMINI_HOME}
          target="_blank"
          rel="noreferrer"
          className="block min-w-0 flex-1 space-y-2 hover:underline"
          onClick={async (event) => {
            if (
              !valid ||
              !canFocusChrome ||
              !isLocalHost() ||
              event.button !== 0 ||
              event.metaKey ||
              event.ctrlKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return;
            }
            event.preventDefault();
            // ポップアップブロックを避けるため、クリック内で仮タブを確保し、既存タブを前面に出せたら閉じる（#791）
            const tab = window.open("about:blank", "_blank");
            if (tab !== null) tab.opener = null;
            const status = await api.chrome
              .focusGeminiTab({ url })
              .catch(() => "failed" as const);
            if (status === "focused") {
              tab?.close();
              return;
            }
            if (tab !== null && !tab.closed) {
              tab.location.replace(url);
            } else {
              window.open(url, "_blank", "noopener,noreferrer");
            }
          }}
        >
          <strong>Gemini で質問しました ↗</strong>
          <p className="whitespace-pre-wrap wrap-anywhere">{data.question}</p>
        </a>
        {onDeleted !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={deleting}
            title="この項目を削除"
            className="h-7 shrink-0 px-2 text-muted-foreground hover:text-destructive"
            onClick={async () => {
              setDeleting(true);
              setError("");
              setNotice("");
              try {
                const result = await api.chat.deleteGemini({
                  chatId,
                  messageId,
                });
                onDeleted(result.inheritedCount);
              } catch {
                setDeleting(false);
                setError(
                  "項目を削除できませんでした。もう一度お試しください。",
                );
              }
            }}
          >
            <Trash2 aria-hidden className="size-3.5" />
            削除
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={deleting}
          onClick={async () => {
            setError("");
            try {
              await navigator.clipboard.writeText(data.content);
              setNotice("コピーしました");
            } catch {
              setNotice("コピーできませんでした");
            }
          }}
        >
          質問をコピー
        </Button>
        {!valid && (
          <form
            className="flex min-w-0 flex-1 gap-2"
            onSubmit={async (e) => {
              e.preventDefault();
              setError("");
              if (!isGeminiConversation(draft.trim())) {
                setNotice("Gemini の会話の URL を入力してください。");
                return;
              }
              try {
                const saved = await api.chat.geminiUrl({
                  chatId,
                  messageId,
                  url: draft.trim(),
                });
                if (saved) setUrl(saved);
                setNotice("");
              } catch {
                setNotice("URL を保存できませんでした。");
              }
            }}
          >
            <input
              className="min-w-0 flex-1 rounded-md border bg-background px-2 text-sm"
              aria-label="Gemini の会話の URL"
              placeholder="https://gemini.google.com/app/…"
              value={draft}
              disabled={deleting}
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button size="sm" disabled={deleting || !draft.trim()}>
              保存
            </Button>
          </form>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </article>
  );
};
