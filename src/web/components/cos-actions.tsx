import { ArrowUpRight, Sparkles, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Base } from "../../task/git-worktree.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForChat } from "../lib/route.ts";
import { Button } from "./ui/button.tsx";

type Rows = Awaited<ReturnType<ApiClient["cos"]["list"]>>;

export function CosActions({
  api,
  chatId,
  busy,
  onActivity,
}: {
  api: ApiClient;
  chatId: string;
  busy: boolean;
  onActivity: (() => unknown) | undefined;
}) {
  const [rows, setRows] = useState<Rows>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState("");
  const [bases, setBases] = useState<Record<string, Base | null>>({});
  const selectWorktree = async (row: Rows[number], selected: boolean) => {
    setError("");
    if (!selected) {
      setBases((current) => {
        const next = { ...current };
        delete next[row.id];
        return next;
      });
      return;
    }
    setBases((current) => ({ ...current, [row.id]: null }));
    setRunning(true);
    try {
      const result = await api.cos.preview({ id: chatId, requestId: row.id });
      if ("error" in result) setError(result.error ?? "基点を確認できません。");
      else setBases((current) => ({ ...current, [row.id]: result.base }));
    } catch {
      setError("Git の基点を確認できません。");
    } finally {
      setRunning(false);
    }
  };
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const key = ++version.current;
    try {
      const data = await api.cos.list({ id: chatId });
      if (key === version.current) setRows(data);
    } catch {
      if (key === version.current)
        setError("推奨アクションを読み込めませんでした。");
    }
  }, [api, chatId]);
  useEffect(() => {
    if (busy) return;
    void refresh();
    const focus = () => void refresh();
    window.addEventListener("focus", focus);
    return () => {
      version.current++;
      window.removeEventListener("focus", focus);
    };
  }, [busy, refresh]);
  const act = async (items: Rows, dismiss = false) => {
    setRunning(true);
    setError("");
    try {
      if (
        !dismiss &&
        items.some((row) => bases[row.id] === null && !row.proposal.workspace)
      ) {
        setError("worktree の基点を確認できないため開始しませんでした。");
        return;
      }
      for (const row of items) {
        const base = bases[row.id];
        const result = await api.cos.act({
          id: chatId,
          requestId: row.id,
          dismiss,
          ...(base && !row.proposal.workspace ? { base } : {}),
        });
        if (result.error)
          setError(
            `${row.proposal.title}を開始できませんでした。${result.error}`,
          );
      }
    } catch {
      setError("通信に失敗しました。送信状況を確認してください。");
    } finally {
      await refresh();
      setRunning(false);
      onActivity?.();
    }
  };
  if (!rows.length && !error) return null;
  // 前の依頼で保留した作業を、新しい依頼と一緒に送らない。
  const pending = rows.filter(
    (row) => !row.chatId && row.questionId === rows[0]?.questionId,
  );
  return (
    <section
      aria-label="CoSの推奨アクション"
      className="flex max-h-[35vh] flex-col gap-2 overflow-auto rounded-lg border bg-muted/20 p-3 text-sm"
    >
      <div className="flex items-center gap-2 font-medium">
        <Sparkles className="size-4" aria-hidden />
        推奨アクション
        {pending.length > 1 && (
          <Button
            size="sm"
            className="ml-auto"
            disabled={running || busy}
            onClick={() => void act(pending)}
          >
            まとめて開始（{pending.length}件）
          </Button>
        )}
      </div>
      {rows.map((row) => (
        <div
          key={row.id}
          className="flex items-start gap-2 rounded-md border bg-background px-3 py-2"
        >
          <div className="min-w-0 flex-1 break-words">
            <details>
              <summary className="cursor-pointer">
                <span>{row.proposal.title}</span>
                <span className="block text-muted-foreground text-xs">
                  {row.taskName}
                  {!row.taskId ? "（新規タスク）" : ""} ·{" "}
                  {row.chatName ||
                    (row.proposal.chat_id ? "既存スレッド" : "新規スレッド")}
                </span>
                {row.error && (
                  <span className="block text-xs text-destructive">
                    {row.error}
                  </span>
                )}
              </summary>
              <div className="mt-2 space-y-1 whitespace-pre-wrap">
                <p>{row.proposal.prompt}</p>
                <p>背景　{row.proposal.background}</p>
                <p>出典　{row.proposal.sources}</p>
                <p>完了条件　{row.proposal.completion}</p>
                <p>対象外　{row.proposal.exclusions}</p>
              </div>
            </details>
            {row.proposal.workspace ? (
              <div className="text-muted-foreground text-xs">
                {row.proposal.workspace.branch} · {row.proposal.workspace.path}
              </div>
            ) : (
              !row.chatId &&
              !row.proposal.chat_id && (
                <div className="mt-1 text-xs">
                  <label className="inline-flex items-center gap-1">
                    <input
                      type="checkbox"
                      disabled={running}
                      checked={row.id in bases}
                      onChange={(e) =>
                        void selectWorktree(row, e.target.checked)
                      }
                    />
                    別の Git worktree で実装
                  </label>
                  {bases[row.id] && (
                    <p className="text-muted-foreground">
                      開始時に {bases[row.id]?.root} の{" "}
                      {bases[row.id]?.ref.replace("refs/heads/", "")}（
                      {bases[row.id]?.commit.slice(0, 10)}
                      ）から専用ブランチを作成します。未コミットの変更は含みません。
                    </p>
                  )}
                </div>
              )
            )}
          </div>
          {row.chatId ? (
            <a
              href={pathForChat(row.chatId)}
              className="inline-flex items-center gap-1 text-xs hover:underline"
            >
              {row.queued ? "予約済み" : "送信済み"}
              <ArrowUpRight className="size-4" aria-hidden />
            </a>
          ) : (
            <Button
              disabled={running || busy}
              size="sm"
              variant="outline"
              onClick={() => void act([row])}
            >
              {row.error ? "再試行" : "開始"}
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={`${row.proposal.title}を非表示`}
            disabled={running}
            onClick={() => void act([row], true)}
          >
            <X />
          </Button>
        </div>
      ))}
      {error && (
        <div role="alert" className="text-destructive">
          {error}
        </div>
      )}
    </section>
  );
}
