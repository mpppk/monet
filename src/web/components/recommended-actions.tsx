import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  ChevronDown,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  MessagesSquare,
  Play,
  Sparkles,
} from "lucide-react";
import { useContext, useEffect, useState } from "react";
import type { RecommendedAction } from "../../db/schema.ts";
import { AgentsContext } from "../lib/agents.ts";
import { ChatDefaultsContext } from "../lib/chat-defaults.ts";
import { branchLabel, type ThreadSendTarget } from "../lib/groups.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { defaultRunOf } from "./agent-picker.tsx";
import { ChatStatusBadge } from "./chat-status-badge.tsx";
import {
  RecommendationFeedbackContext,
  RecommendationFeedbackDialog,
} from "./recommendation-feedback-dialog.tsx";
import { RecommendedActionTitle } from "./recommended-action-title.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";

/** 作り直している間に取り直す間隔。 */
const POLL_MS = 2_000;

/**
 * タスク概要の「推奨アクション」（#437）。進捗メモとスレッドのやりとりから AI が提案した、
 * 次に AI に依頼するとよい作業を並べ、「実行」でその依頼を最初のメッセージにした新しいスレッドを作る。
 * 横のメニューの「既存のスレッドで実行」では、選んだスレッドの続きとして送る（#446。生成中なら予約にする）。
 * 候補が無いときは、見出しを含めて何も出さない。ただし、生成中なら見出しと「生成中…」を出す（#496）。
 */
export const RecommendedActions = ({
  api,
  taskId,
  basis,
  models,
  onStarted,
  targets,
  onOpenFeedbackList,
}: {
  api: ApiClient;
  taskId: string;
  /** タスクの内容やスレッドが変わったら変わる値。変わったら取り直す（作り直しはサーバが決める）。 */
  basis: string;
  /** 新しいスレッドで使う Claude Code のモデル（初期値は最後に選んだもの。#164）。 */
  models: ModelInfo[];
  /** 「実行」でスレッドを作り、生成を始めたとき。既存のスレッドに送ったときは、送った会話。 */
  onStarted: (chatId: string) => void;
  /** 「既存のスレッドで実行」の送り先（#446。更新の新しい順）。 */
  targets: ThreadSendTarget[];
  /** このタスクのフィードバック一覧を開く（#611）。 */
  onOpenFeedbackList?: () => void;
}) => {
  const agents = useContext(AgentsContext);
  const chatDefaults = useContext(ChatDefaultsContext);
  const openFeedbackListFromContext = useContext(RecommendationFeedbackContext);
  const openFeedbackList =
    onOpenFeedbackList ??
    (openFeedbackListFromContext === undefined
      ? undefined
      : () => openFeedbackListFromContext({ kind: "task", taskId }));
  const [actions, setActions] = useState<RecommendedAction[]>([]);
  const [modelError, setModelError] = useState<string>();
  const [generating, setGenerating] = useState(false);
  /** 実行中の候補（二重に送らない）。 */
  const [running, setRunning] = useState<string>();
  const [error, setError] = useState<string>();
  /** 「既存のスレッドで実行」で送り先を選んでいる候補（#446）。 */
  const [choosing, setChoosing] = useState<RecommendedAction>();
  /** 送っている先のスレッド。 */
  const [sendingTo, setSendingTo] = useState<string>();
  /** 送り先を選ぶダイアログで、送れなかった理由。 */
  const [sendError, setSendError] = useState<string>();
  /** フィードバックを入力している候補（#611）。 */
  const [feedbackAction, setFeedbackAction] = useState<RecommendedAction>();
  /** フィードバックの保存完了メッセージ（#611）。 */
  const [feedbackSaved, setFeedbackSaved] = useState<string>();
  /** このタスクに保存されているフィードバック件数（再生成で候補 0 件になっても振り返れるようにする）。 */
  const [feedbackCount, setFeedbackCount] = useState(0);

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
        setModelError(result.modelError);
        if (result.generating) timer = setTimeout(() => void load(), POLL_MS);
      } catch {
        // 取れなくても概要は使えるので、候補を出さないだけにする
        if (!cancelled) setGenerating(false);
      }
    };
    const reload = () => {
      if (timer !== undefined) clearTimeout(timer);
      void load();
    };
    window.addEventListener("monet-recommendation-model", reload);
    void load();
    return () => {
      window.removeEventListener("monet-recommendation-model", reload);
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, taskId, basis]);

  useEffect(() => {
    let cancelled = false;
    void api.recommendationFeedback
      .list({ taskId })
      .then((list) => {
        if (!cancelled) setFeedbackCount(list.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api, taskId]);

  if (!modelError && actions.length === 0 && !generating && feedbackCount === 0)
    return null;

  /** 実行した候補を履歴に記録する（#508）。記録できなくても実行はできているので、結果は待たない。 */
  const recordRun = (action: RecommendedAction, chatId: string) => {
    void api.tasks
      .recordRecommendationRun({ actionId: action.id, chatId })
      .catch(() => {});
  };

  const run = async (action: RecommendedAction) => {
    if (running !== undefined) return;
    setRunning(action.id);
    setError(undefined);
    requestNotificationPermission();
    // 新しいスレッドは、既定の AI とモデル（#554。使えなければ Claude Code）で始める
    const settings = defaultRunOf(
      agents,
      chatDefaults.defaults,
      models,
      chatDefaults.agentDefaults,
    );
    const chatId = crypto.randomUUID();
    try {
      await api.chats.start({
        taskId,
        chatId,
        agent: settings.agent,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: action.prompt }],
        },
        model: settings.model,
        effort: settings.effort,
        ...(settings.agent === "codex" && settings.fastMode === true
          ? { fastMode: true }
          : {}),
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
    recordRun(action, chatId);
    onStarted(chatId);
  };

  /**
   * 選んだスレッドの、最後に更新された会話の続きとして送る（#446）。
   * 予約として足すので、生成中なら今の回答が終わってから、そうでなければすぐ送られる。
   */
  const sendToThread = async (
    action: RecommendedAction,
    target: ThreadSendTarget,
  ) => {
    if (running !== undefined) return;
    setRunning(action.id);
    setSendingTo(target.groupId);
    setSendError(undefined);
    requestNotificationPermission();
    try {
      await api.queue.add({
        chatId: target.chat.id,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [{ type: "text", text: action.prompt }],
        },
      });
    } catch (failure) {
      setSendError(
        `送れませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
      setRunning(undefined);
      setSendingTo(undefined);
      return;
    }
    setRunning(undefined);
    setSendingTo(undefined);
    setChoosing(undefined);
    recordRun(action, target.chat.id);
    onStarted(target.chat.id);
  };

  return (
    <section
      aria-labelledby="task-recommendations"
      className="flex flex-col gap-3"
    >
      <div className="flex items-center justify-between gap-2">
        <h2
          id="task-recommendations"
          className="flex items-center gap-2 font-semibold text-base"
        >
          <Sparkles className="size-4" />
          推奨アクション
          {generating && actions.length > 0 && (
            <span className="flex items-center gap-1 font-normal text-muted-foreground text-xs">
              <Loader2 className="size-3 animate-spin" />
              更新中…
            </span>
          )}
        </h2>
        {openFeedbackList !== undefined && feedbackCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 gap-1 px-2 text-muted-foreground text-xs"
            onClick={openFeedbackList}
          >
            <MessageSquareText className="size-3.5" aria-hidden />
            フィードバック一覧（{feedbackCount}）
          </Button>
        )}
      </div>
      {actions.length === 0 ? (
        generating ? (
          <p
            role="status"
            className="flex items-center gap-1.5 text-muted-foreground text-sm"
          >
            <Loader2 className="size-4 animate-spin" aria-hidden />
            生成中…
          </p>
        ) : (
          <p className="text-muted-foreground text-xs">
            現在の推奨アクションはありません。
          </p>
        )
      ) : (
        <ul className="flex flex-col gap-1">
          {actions.map((action) => (
            <li
              key={action.id}
              className="flex items-center gap-2 rounded-md border px-3 py-2"
            >
              <RecommendedActionTitle action={action} />
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="size-8 shrink-0 text-muted-foreground"
                aria-label={`「${action.title}」にフィードバックを送る`}
                title="フィードバックを送る"
                onClick={() => {
                  setFeedbackSaved(undefined);
                  setFeedbackAction(action);
                }}
              >
                <MessageSquareText className="size-4" aria-hidden />
              </Button>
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
              <DropdownMenu
                label={`「${action.title}」の実行先`}
                icon={<ChevronDown className="size-4" />}
                triggerClassName="-ml-1 size-8 shrink-0"
                disabled={running !== undefined}
                items={[
                  {
                    label: "新しいスレッドで実行",
                    icon: <MessageSquarePlus />,
                    onSelect: () => void run(action),
                  },
                  {
                    label: "既存のスレッドで実行…",
                    icon: <MessagesSquare />,
                    disabled: targets.length === 0,
                    title:
                      targets.length === 0
                        ? "このタスクにはまだスレッドがありません"
                        : undefined,
                    onSelect: () => {
                      setSendError(undefined);
                      setChoosing(action);
                    },
                  },
                ]}
              />
            </li>
          ))}
        </ul>
      )}
      {feedbackSaved !== undefined && (
        <div
          role="status"
          className="flex items-center justify-between gap-2 rounded-md border bg-muted/40 px-3 py-2 text-sm"
        >
          <span>{feedbackSaved}</span>
          {openFeedbackList !== undefined && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-7 text-xs"
              onClick={openFeedbackList}
            >
              振り返る
            </Button>
          )}
        </div>
      )}
      {modelError && (
        <p role="alert" className="text-destructive text-sm">
          {modelError}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <RecommendationFeedbackDialog
        api={api}
        target={
          feedbackAction === undefined
            ? undefined
            : { kind: "task", taskId, action: feedbackAction }
        }
        onClose={() => setFeedbackAction(undefined)}
        onSubmitted={(entry) => {
          setFeedbackCount((count) => count + 1);
          setFeedbackSaved(
            `「${entry.actionTitle}」のフィードバックを保存しました。`,
          );
        }}
      />
      <Dialog
        open={choosing !== undefined}
        onOpenChange={(open) => {
          if (!open) setChoosing(undefined);
        }}
        title="既存のスレッドで実行"
        description={
          choosing === undefined
            ? undefined
            : `「${choosing.title}」の依頼を、選んだスレッドで最後に更新された会話の続きとして送ります。回答を生成中のスレッドでは、予約に入れて今の回答のあとに送ります。`
        }
      >
        <ul
          aria-label="送り先のスレッド"
          className="flex max-h-72 flex-col gap-1 overflow-y-auto"
        >
          {targets.map((target) => {
            const busy =
              target.chat.status === "running" ||
              target.chat.status === "awaiting_approval";
            return (
              <li
                key={target.groupId}
                className="flex items-center gap-2 rounded-md px-2 py-1 hover:bg-accent"
              >
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5 text-sm">
                    <span className="truncate" title={target.title}>
                      {target.title}
                    </span>
                    <ChatStatusBadge status={target.chat.status} />
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {target.chat.parentId !== null &&
                      `会話: ${branchLabel(target.chat)} · `}
                    {new Date(target.chat.updatedAt).toLocaleString("ja-JP")}
                    {busy && " · 予約に入ります"}
                  </span>
                </span>
                <Button
                  size="sm"
                  variant="outline"
                  className="shrink-0"
                  aria-label={`「${target.title}」に送る`}
                  disabled={running !== undefined}
                  onClick={() => {
                    if (choosing !== undefined)
                      void sendToThread(choosing, target);
                  }}
                >
                  {sendingTo === target.groupId ? (
                    <Loader2 className="size-4 animate-spin" />
                  ) : (
                    <Play className="size-4" />
                  )}
                  {busy ? "予約" : "送る"}
                </Button>
              </li>
            );
          })}
        </ul>
        {sendError !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {sendError}
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => setChoosing(undefined)}>
            閉じる
          </Button>
        </DialogFooter>
      </Dialog>
    </section>
  );
};
