import { useEffect, useState } from "react";
import {
  GEMINI_HOME,
  type GeminiQuestion,
  isGeminiConversation,
} from "../../chat/gemini-question.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

export const GeminiItem = ({
  api,
  chatId,
  messageId,
  data,
}: {
  api: ApiClient;
  chatId: string;
  messageId: string;
  data: GeminiQuestion;
}) => {
  const [url, setUrl] = useState(data.url);
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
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
      <a
        href={valid ? url : GEMINI_HOME}
        target="_blank"
        rel="noreferrer"
        className="block space-y-2 hover:underline"
      >
        <strong>Gemini で質問しました ↗</strong>
        <p className="whitespace-pre-wrap wrap-anywhere">{data.question}</p>
      </a>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          onClick={async () => {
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
              onChange={(e) => setDraft(e.target.value)}
            />
            <Button size="sm" disabled={!draft.trim()}>
              保存
            </Button>
          </form>
        )}
      </div>
      {notice && <p role="status">{notice}</p>}
    </article>
  );
};
