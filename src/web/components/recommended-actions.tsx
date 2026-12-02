import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { Loader2, Play, Sparkles } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { RecommendedAction } from "../../db/schema.ts";
import { AgentsContext } from "../lib/agents.ts";
import { ChatDefaultsContext } from "../lib/chat-defaults.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { firstSettingsOfAgent } from "./agent-picker.tsx";
import { Button } from "./ui/button.tsx";

/** 作り直している間に取り直す間隔。 */
const POLL_MS = 2_000;

/**
 * タスク概要の「推奨アクション」（#437）。進捗メモとスレッドのやりとりから AI が提案した、
 * 次に AI に依頼するとよい作業を並べ、「実行」でその依頼を最初のメッセージにした新しいスレッドを作る。
 * 候補が無いときは、見出しを含めて何も出さない。
 */
export const RecommendedActions = ({
  api,
  taskId,
  basis,
  models,
  onStarted,
}: {
  api: ApiClient;
  taskId: string;
  /** タスクの内容やスレッドが変わったら変わる値。変わったら取り直す（作り直しはサーバが決める）。 */
  basis: string;
  /** 新しいスレッドで使う Claude Code のモデル（初期値は最後に選んだもの。#164）。 */
  models: ModelInfo[];
  /** 「実行」でスレッドを作り、生成を始めたとき。 */
  onStarted: (chatId: string) => void;
}) => {
  const agents = useContext(AgentsContext);
  const chatDefaults = useContext(ChatDefaultsContext);
  const [actions, setActions] = useState<RecommendedAction[]>([]);
  const [generating, setGenerating] = useState(false);
  /** 実行中の候補（二重に送らない）。 */
  const [running, setRunning] = useState<string>();
  const [error, setError] = useState<string>();

  // biome-ignore lint/correctness/useExhaustiveDependencies: basis が変わったら取り直す
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await api.tasks.recommendations({ id: taskId });
        if (cancelled) return;
        setActions(result.actions);
        setGenerating(result.generating);
        if (result.generating) timer = setTimeout(() => void load(), POLL_MS);
      } catch {
        // 取れなくても概要は使えるので、候補を出さないだけにする
        if (!cancelled) setGenerating(false);
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, taskId, basis]);

  if (actions.length === 0) return null;

  const run = async (action: RecommendedAction) => {
    if (running !== undefined) return;
    setRunning(action.id);
    setError(undefined);
    requestNotificationPermission();
    const settings = firstSettingsOfAgent(
      agents,
      "claude-code",
      chatDefaults.defaults,
      models,
    );
    const chatId = crypto.randomUUID();
    try {
      await api.chats.start({
        taskId,
        chatId,
        agent: "claude-code",
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: action.prompt }],
        },
        model: settings.model,
        effort: settings.effort,
      });
    } catch (failure) {
      setError(
        `実行できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
      setRunning(undefined);
      return;
    }
    setRunning(undefined);
    onStarted(chatId);
  };

  return (
    <section
      aria-labelledby="task-recommendations"
      className="flex flex-col gap-3"
    >
      <h2
        id="task-recommendations"
        className="flex items-center gap-2 font-semibold text-base"
      >
        <Sparkles className="size-4" />
        推奨アクション
        {generating && (
          <span className="flex items-center gap-1 font-normal text-muted-foreground text-xs">
            <Loader2 className="size-3 animate-spin" />
            更新中…
          </span>
        )}
      </h2>
      <ul className="flex flex-col gap-1">
        {actions.map((action) => (
          <li
            key={action.id}
            className="flex items-center gap-2 rounded-md border px-3 py-2"
          >
            <span className="min-w-0 flex-1 text-sm" title={action.prompt}>
              {action.title}
            </span>
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              aria-label={`「${action.title}」を実行`}
              disabled={running !== undefined}
              onClick={() => void run(action)}
            >
              {running === action.id ? (
                <Loader2 className="size-4 animate-spin" />
              ) : (
                <Play className="size-4" />
              )}
              実行
            </Button>
          </li>
        ))}
      </ul>
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
};
