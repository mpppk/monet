import { Loader2, MessageSquareText } from "lucide-react";
import { createContext, useCallback, useEffect, useId, useState } from "react";
import type { RecommendationKind, RecommendedAction } from "../../db/schema.ts";
import type { RecommendationFeedbackDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

export type FeedbackTarget =
  | { kind: "task"; taskId: string; action: RecommendedAction }
  | {
      kind: "chat";
      chatId: string;
      taskId?: string | null;
      action: RecommendedAction;
    };

export type FeedbackListScope =
  | { kind: "task"; taskId: string; label?: string }
  | { kind: "chat"; chatId: string; label?: string };

/** 推奨アクションのフィードバック一覧ダイアログを開く関数を配る（#611）。 */
export const RecommendationFeedbackContext = createContext<
  ((scope?: FeedbackListScope) => void) | undefined
>(undefined);

const KIND_LABELS: Record<RecommendationKind, string> = {
  task: "タスク概要",
  chat: "スレッド",
};

/**
 * 推奨アクションの 1 候補について「どう提案してほしかったか」を送るダイアログ（#611）。
 * 保存に失敗しても入力内容を保持し、そのまま再試行できる。
 */
export const RecommendationFeedbackDialog = ({
  api,
  target,
  onClose,
  onSubmitted,
}: {
  api: ApiClient;
  target: FeedbackTarget | undefined;
  onClose: () => void;
  onSubmitted?: (entry: RecommendationFeedbackDto) => void;
}) => {
  const inputId = useId();
  const [comment, setComment] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();

  const targetActionId = target?.action.id;
  // 別の候補を開き直したときだけ入力欄を初期化する（送信失敗時は保持する）
  // biome-ignore lint/correctness/useExhaustiveDependencies: 対象候補が切り替わったときだけリセットする
  useEffect(() => {
    setComment("");
    setError(undefined);
  }, [targetActionId]);

  const submit = async () => {
    if (target === undefined || submitting) return;
    const trimmed = comment.trim();
    if (trimmed === "") return;
    setSubmitting(true);
    setError(undefined);
    try {
      const saved = await api.recommendationFeedback.submit({
        kind: target.kind,
        taskId: target.taskId ?? null,
        chatId: target.kind === "chat" ? target.chatId : null,
        action: target.action,
        comment: trimmed,
      });
      setComment("");
      setSubmitting(false);
      onSubmitted?.(saved);
      onClose();
    } catch (failure) {
      setError(
        `フィードバックを保存できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={target !== undefined}
      onOpenChange={(open) => {
        if (!open && !submitting) onClose();
      }}
      title="推奨アクションへのフィードバック"
      description="この提案が期待とずれていた点や、どの順序・粒度で提案してほしかったかを残せます。"
    >
      {target !== undefined && (
        <div className="flex flex-col gap-3">
          <div className="rounded-md border bg-muted/30 p-3 text-sm">
            <p className="font-medium text-muted-foreground text-xs">
              対象の提案
            </p>
            <p className="mt-1 font-medium">{target.action.title}</p>
            {target.action.reason !== undefined && (
              <p className="mt-1 text-muted-foreground text-xs">
                推奨理由: {target.action.reason}
              </p>
            )}
            <p className="mt-2 max-h-28 overflow-y-auto whitespace-pre-wrap break-words rounded bg-background/80 p-2 text-muted-foreground text-xs">
              {target.action.prompt}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor={inputId} className="font-medium text-sm">
              どう提案してほしかったですか？
            </label>
            <textarea
              id={inputId}
              rows={4}
              value={comment}
              disabled={submitting}
              onChange={(event) => setComment(event.target.value)}
              placeholder="例: 修正を始める前に、まず原因を切り分ける調査を提案してほしかった"
              className="w-full resize-y rounded-md border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-ring"
            />
          </div>
          {error !== undefined && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={submitting}
              onClick={onClose}
            >
              キャンセル
            </Button>
            <Button
              type="button"
              disabled={submitting || comment.trim() === ""}
              onClick={() => void submit()}
            >
              {submitting && (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              )}
              {submitting ? "送信中…" : "送信"}
            </Button>
          </DialogFooter>
        </div>
      )}
    </Dialog>
  );
};

/**
 * 送信済みの推奨アクションフィードバックを、元の提案・モデル ID・プロンプト版と並べて振り返るダイアログ（#611・#612）。
 */
export const RecommendationFeedbackListDialog = ({
  open,
  onClose,
  api,
  scope,
  onOpenTask,
  onOpenChat,
}: {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
  scope?: FeedbackListScope;
  onOpenTask?: (taskId: string) => void;
  onOpenChat?: (chatId: string) => void;
}) => {
  const [scopedOnly, setScopedOnly] = useState(scope !== undefined);
  const [kindFilter, setKindFilter] = useState<"all" | RecommendationKind>(
    "all",
  );
  const [items, setItems] = useState<RecommendationFeedbackDto[]>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (open) {
      setScopedOnly(scope !== undefined);
      setKindFilter("all");
    }
  }, [open, scope]);

  const load = useCallback(async () => {
    setError(undefined);
    try {
      const filter =
        scopedOnly && scope !== undefined
          ? scope.kind === "task"
            ? { taskId: scope.taskId }
            : { chatId: scope.chatId }
          : kindFilter === "all"
            ? {}
            : { kind: kindFilter };
      setItems(await api.recommendationFeedback.list(filter));
    } catch (failure) {
      setError(
        `フィードバックを読み込めませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      );
    }
  }, [api, scopedOnly, scope, kindFilter]);

  useEffect(() => {
    if (!open) return;
    void load();
  }, [open, load]);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="推奨アクションのフィードバック"
      description="送信したフィードバックを、当時の提案内容や生成時のモデル・プロンプト版と並べて確認できます。"
      className="max-w-3xl"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          {scope !== undefined && (
            <>
              <Button
                type="button"
                size="sm"
                variant={scopedOnly ? "default" : "outline"}
                onClick={() => setScopedOnly(true)}
              >
                {scope.kind === "task" ? "このタスク" : "このスレッド"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant={!scopedOnly ? "default" : "outline"}
                onClick={() => setScopedOnly(false)}
              >
                すべて
              </Button>
            </>
          )}
          {(!scopedOnly || scope === undefined) && (
            <div className="flex items-center gap-1">
              {(["all", "task", "chat"] as const).map((kind) => (
                <Button
                  key={kind}
                  type="button"
                  size="sm"
                  variant={kindFilter === kind ? "secondary" : "ghost"}
                  onClick={() => setKindFilter(kind)}
                >
                  {kind === "all" ? "全種別" : KIND_LABELS[kind]}
                </Button>
              ))}
            </div>
          )}
        </div>
      </div>

      {error !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}

      {items === undefined && error === undefined ? (
        <p
          role="status"
          className="flex items-center gap-1.5 py-6 text-muted-foreground text-sm"
        >
          <Loader2 className="size-4 animate-spin" aria-hidden />
          読み込み中…
        </p>
      ) : items !== undefined && items.length === 0 ? (
        <div className="flex flex-col items-center gap-2 py-8 text-center text-muted-foreground text-sm">
          <MessageSquareText className="size-6 opacity-50" aria-hidden />
          <p>まだフィードバックはありません。</p>
        </div>
      ) : (
        <ul
          aria-label="送信したフィードバック一覧"
          className="flex max-h-[60dvh] flex-col gap-3 overflow-y-auto pr-1"
        >
          {items?.map((item) => (
            <li
              key={item.id}
              className="flex flex-col gap-2.5 rounded-md border p-3 text-sm"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded bg-muted px-1.5 py-0.5 font-medium text-foreground">
                    {KIND_LABELS[item.kind]}
                  </span>
                  {item.taskId !== null && (
                    <button
                      type="button"
                      className="text-primary hover:underline"
                      onClick={() => {
                        if (item.taskId !== null) {
                          onClose();
                          onOpenTask?.(item.taskId);
                        }
                      }}
                    >
                      タスク: {item.taskName ?? "削除したタスク"}
                    </button>
                  )}
                  {item.chatId !== null && (
                    <>
                      {item.taskId !== null && <span aria-hidden>/</span>}
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => {
                          if (item.chatId !== null) {
                            onClose();
                            onOpenChat?.(item.chatId);
                          }
                        }}
                      >
                        スレッド: {item.chatTitle || "無題のスレッド"}
                      </button>
                    </>
                  )}
                </div>
                <time dateTime={item.createdAt}>
                  {new Date(item.createdAt).toLocaleString("ja-JP")}
                </time>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground text-xs">
                <span>
                  モデル:{" "}
                  <code className="font-mono text-foreground">
                    {item.model ?? "未記録"}
                  </code>
                </span>
                <span>
                  プロンプト版:{" "}
                  <code className="font-mono text-foreground">
                    {item.promptVersion ?? "未記録"}
                  </code>
                </span>
              </div>

              <div className="grid gap-2 md:grid-cols-2">
                <div className="rounded bg-muted/40 p-2.5">
                  <p className="font-medium text-muted-foreground text-xs">
                    元の提案
                  </p>
                  <p className="mt-1 font-medium">{item.actionTitle}</p>
                  {item.actionReason !== null && (
                    <p className="mt-1 text-muted-foreground text-xs">
                      推奨理由: {item.actionReason}
                    </p>
                  )}
                  <p className="mt-1.5 max-h-32 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground text-xs">
                    {item.actionPrompt}
                  </p>
                </div>
                <div className="rounded border bg-background p-2.5">
                  <p className="font-medium text-muted-foreground text-xs">
                    どう提案してほしかったか
                  </p>
                  <p className="mt-1 whitespace-pre-wrap break-words">
                    {item.comment}
                  </p>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
