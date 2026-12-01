import { type FormEvent, type KeyboardEvent, useEffect, useState } from "react";
import type { TaskStatus } from "../../db/schema.ts";
import type { TaskDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { hasShortcutModifier, MODIFIER_LABEL } from "../lib/shortcut.ts";
import {
  isTaskStatus,
  TASK_STATUS_LABELS,
  TASK_STATUS_ORDER,
} from "../lib/task-status.ts";
import { isActiveStatusRequest } from "./status-request.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

/**
 * コマンドパレットの「進捗の状態を変更…」（#372）。変更先の状態と理由（任意）を入力して、
 * タスク管理スレッドの AI に変更を依頼する。タスク管理スレッドを使わない設定なら、すぐ変える。
 */
export const TaskStatusRequestDialog = ({
  open,
  onClose,
  api,
  task,
  onRequested,
}: {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
  task: TaskDto | undefined;
  /** 依頼した（またはすぐ変えた）あと。一覧を取り直す。 */
  onRequested: () => Promise<void>;
}) => {
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  /** AI に依頼するか（タスク管理スレッドが有効で、設定がオン）。読み込むまで undefined。 */
  const [delegates, setDelegates] = useState<boolean>();
  useEffect(() => {
    if (!open) return;
    setStatus("");
    setReason("");
    setError(undefined);
    setDelegates(undefined);
    let active = true;
    api.taskEvents
      .get()
      .then((settings) => {
        if (active) {
          setDelegates(
            settings.enabled &&
              settings.chatId !== null &&
              settings.requestStatusChanges,
          );
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, open]);

  const pending = isActiveStatusRequest(task?.pendingStatusRequest);
  const canSubmit = task !== undefined && status !== "" && !sending && !pending;

  const submit = async () => {
    if (!canSubmit) return;
    setSending(true);
    setError(undefined);
    try {
      await api.tasks.requestStatusChange({
        id: task.id,
        status,
        reason: reason.trim(),
        source: "command_palette",
      });
      await onRequested().catch(() => {});
      onClose();
    } catch (cause) {
      setError(
        `${delegates === false ? "変更" : "依頼"}できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setSending(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
  };
  // ⌘/Ctrl+Enter で依頼する（理由の欄の改行は Enter のまま）
  const onKeyDown = (event: KeyboardEvent) => {
    if (
      event.key === "Enter" &&
      hasShortcutModifier(event) &&
      !event.nativeEvent.isComposing
    ) {
      event.preventDefault();
      void submit();
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="進捗の状態を変更"
      description={
        task === undefined
          ? undefined
          : delegates === false
            ? `「${task.name}」の状態を変更します（タスク管理スレッドを使わない設定のため、すぐ変わります）。`
            : `「${task.name}」の状態の変更を、タスク管理スレッドの AI に依頼します。AI がスキルなどに沿って前後の処理を行い、状態を変えます。`
      }
    >
      {/* ⌘/Ctrl+Enter で送る（中の入力欄からのキー入力を受ける） */}
      <form className="grid gap-4" onSubmit={onSubmit} onKeyDown={onKeyDown}>
        <label className="grid gap-1 text-sm">
          <span>変更先の状態</span>
          <select
            className="rounded-md border bg-background px-2 py-1.5"
            value={status}
            onChange={(event) => {
              const value = event.target.value;
              setStatus(isTaskStatus(value) ? value : "");
            }}
          >
            <option value="" disabled>
              選んでください
            </option>
            {TASK_STATUS_ORDER.map((option) => (
              <option
                key={option}
                value={option}
                disabled={option === task?.status}
              >
                {TASK_STATUS_LABELS[option]}
                {option === task?.status ? "（今の状態）" : ""}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm">
          <span>変更の理由（任意）</span>
          <textarea
            className="min-h-24 rounded-md border bg-background px-3 py-2"
            placeholder="例: レビューが通り、本番にリリースした"
            maxLength={4000}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {pending && (
          <p role="status" className="text-muted-foreground text-sm">
            このタスクは、状態の変更を依頼している最中です。結果が出てから依頼してください。
          </p>
        )}
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            キャンセル
          </Button>
          <Button
            type="submit"
            disabled={!canSubmit}
            title={`${MODIFIER_LABEL}Enter`}
          >
            {delegates === false ? "変更する" : "依頼する"}
            <kbd className="ml-1 text-[10px] opacity-70">
              {MODIFIER_LABEL}Enter
            </kbd>
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};
