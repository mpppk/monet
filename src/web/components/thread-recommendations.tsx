import { Loader2, Play, Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import type { RecommendedAction } from "../../db/schema.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

/** 作り直している間に取り直す間隔。 */
const POLL_MS = 2_000;

/**
 * スレッドの画面に出す「推奨アクション」（#457）。開いている会話のやりとりとタスク情報から
 * AI が提案した、この会話の続きとして次に依頼するとよい作業を並べ、「実行」でそのまま送る。
 * 回答の生成中や、候補が無いときは見出しを含めて何も出さない。ただし、回答が終わったあと
 * 候補を生成している間は、候補が無くても見出しと「生成中…」を出す（#496）。
 */
export const ThreadRecommendedActions = ({
  api,
  chatId,
  enabled,
  basis,
  onRun,
}: {
  api: ApiClient;
  chatId: string;
  /** 回答が終わったタスクのスレッドのときだけ true。false の間は表示せず、取得もしない。 */
  enabled: boolean;
  /** 会話のやりとりやタスク情報が変わったら変わる値。変わったら取り直す（作り直しはサーバが決める）。 */
  basis: string;
  /** 「実行」を押したとき。この会話の続きとして送る（生成中・承認待ちなら予約に入れる）。 */
  onRun: (action: RecommendedAction) => Promise<void>;
}) => {
  const [actions, setActions] = useState<RecommendedAction[]>([]);
  const [generating, setGenerating] = useState(false);
  /** 実行中の候補（二重に送らない）。 */
  const [running, setRunning] = useState<string>();
  const [error, setError] = useState<string>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: basis が変わったら取り直す
  useEffect(() => {
    if (!enabled) {
      setGenerating(false);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await api.chats.recommendations({ id: chatId });
        if (cancelled) return;
        setActions(result.actions);
        setGenerating(result.generating);
        if (result.generating) timer = setTimeout(() => void load(), POLL_MS);
      } catch {
        // 取れなくても会話はふだんどおり使えるので、候補を出さないだけにする
        if (!cancelled) setGenerating(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, chatId, enabled, basis]);

  if (!enabled || (actions.length === 0 && !generating)) return null;

  const run = async (action: RecommendedAction) => {
    if (running !== undefined) return;
    setRunning(action.id);
    setError(undefined);
    try {
      await onRun(action);
    } catch (failure) {
      setError(
        `実行できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
    } finally {
      setRunning(undefined);
    }
  };

  return (
    <section
      aria-labelledby="thread-recommendations"
      className="flex flex-col gap-2 rounded-lg border bg-muted/20 p-3"
    >
      <h2
        id="thread-recommendations"
        className="flex items-center gap-1.5 font-medium text-muted-foreground text-xs"
      >
        <Sparkles className="size-3.5" aria-hidden />
        推奨アクション
        {generating && actions.length > 0 && (
          <span className="flex items-center gap-1 font-normal">
            <Loader2 className="size-3 animate-spin" aria-hidden />
            更新中…
          </span>
        )}
      </h2>
      {actions.length === 0 ? (
        <p
          role="status"
          className="flex items-center gap-1.5 text-muted-foreground text-sm"
        >
          <Loader2 className="size-4 animate-spin" aria-hidden />
          生成中…
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {actions.map((action) => (
            <li
              key={action.id}
              className="flex items-center gap-2 rounded-md border bg-background px-3 py-1.5"
            >
              <span className="min-w-0 flex-1 text-sm" title={action.prompt}>
                {action.title}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="shrink-0"
                aria-label={`「${action.title}」を実行`}
                disabled={running !== undefined}
                onClick={() => void run(action)}
              >
                {running === action.id ? (
                  <Loader2 className="size-4 animate-spin" aria-hidden />
                ) : (
                  <Play className="size-4" aria-hidden />
                )}
                実行
              </Button>
            </li>
          ))}
        </ul>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
};
