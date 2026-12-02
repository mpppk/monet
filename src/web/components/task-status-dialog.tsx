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
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

/**
 * コマンドパレットの「進捗の状態を変更…」（#372・#391）。変更先の状態と理由（任意）を入力して、すぐ保存する。
 * タスク管理スレッドへの更新イベントを送る設定なら、保存したあとに理由を添えて送る。
 */
export const TaskStatusDialog = ({
  open,
  onClose,
  api,
  task,
  onChanged,
}: {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
  task: TaskDto | undefined;
  /** 変えたあと。一覧を取り直す。 */
  onChanged: () => Promise<void>;
}) => {
  const [status, setStatus] = useState<TaskStatus | "">("");
  const [reason, setReason] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!open) return;
    setStatus("");
    setReason("");
    setError(undefined);
  }, [open]);

  const canSubmit = task !== undefined && status !== "" && !sending;

  const submit = async () => {
    if (!canSubmit) return;
    setSending(true);
    setError(undefined);
    try {
      await api.tasks.updateProgress({
        id: task.id,
        status,
        reason: reason.trim(),
        source: "command_palette",
      });
      await onChanged().catch(() => {});
      onClose();
    } catch (cause) {
      setError(
        `変更できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setSending(false);
    }
  };

  const onSubmit = (event: FormEvent) => {
    event.preventDefault();
    void submit();
  };
  // ⌘/Ctrl+Enter で変更する（理由の欄の改行は Enter のまま）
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
          : `「${task.name}」の状態を変更します。更新イベントを送る設定なら、変更のあとに理由を添えてタスク管理スレッドへ送ります。`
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
            変更する
            <kbd className="ml-1 text-[10px] opacity-70">
              {MODIFIER_LABEL}Enter
            </kbd>
          </Button>
        </DialogFooter>
      </form>
    </Dialog>
  );
};
