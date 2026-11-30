import { Clock } from "lucide-react";
import { useState } from "react";
import type { TaskDto } from "../../router.ts";
import { SNOOZE_TARGETS, type SnoozeTarget } from "../../task/snooze.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { formatDateTime, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { Button } from "./ui/button.tsx";

const localDateTime = (date: Date) =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

export const TaskSnooze = ({
  api,
  task,
  onChanged,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
}) => {
  const [draft, setDraft] = useState<{
    localUntil: string;
    target: SnoozeTarget;
  }>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { snoozedUntil, snoozeTarget } = task;
  const active = snoozedUntil !== null && snoozeTarget !== null;
  const startEditing = () => {
    setError(undefined);
    setDraft({
      localUntil: active ? localDateTime(new Date(snoozedUntil)) : "",
      target:
        snoozeTarget ??
        (task.status === "on_hold" ? "not_started" : task.status),
    });
  };
  const save = async (
    snooze: { until: string; target: SnoozeTarget } | null,
  ) => {
    setSaving(true);
    setError(undefined);
    try {
      await api.tasks.setSnooze({ id: task.id, snooze });
      setDraft(undefined);
      await onChanged();
    } catch {
      setError(
        snooze === null
          ? "スヌーズを解除できませんでした。"
          : "スヌーズを保存できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <section
      aria-label="スヌーズ"
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      {draft === undefined ? (
        <>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={startEditing}
            disabled={saving}
          >
            <Clock className="size-3.5" />
            {active ? "スヌーズを変更" : "スヌーズ"}
          </Button>
          {active && (
            <>
              <p className="text-muted-foreground">
                <time dateTime={new Date(snoozedUntil).toISOString()}>
                  {formatDateTime(snoozedUntil)}
                </time>
                {" に「"}
                {TASK_STATUS_LABELS[snoozeTarget]}
                {"」へ変更"}
              </p>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={saving}
                onClick={() => void save(null)}
              >
                スヌーズを解除
              </Button>
            </>
          )}
        </>
      ) : (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            const until = new Date(draft.localUntil);
            if (
              !Number.isFinite(until.getTime()) ||
              localDateTime(until) !== draft.localUntil ||
              until.getTime() <= Date.now()
            ) {
              setError(
                "ローカル時刻で現在より後の終了日時を指定してください。",
              );
              return;
            }
            void save({ until: until.toISOString(), target: draft.target });
          }}
        >
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">終了日時</span>
            <input
              type="datetime-local"
              required
              value={draft.localUntil}
              disabled={saving}
              className="rounded-md border bg-background px-2 py-1.5 [color-scheme:light] dark:[color-scheme:dark]"
              onChange={(event) =>
                setDraft({ ...draft, localUntil: event.target.value })
              }
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-muted-foreground">終了後の状態</span>
            <select
              value={draft.target}
              disabled={saving}
              className="rounded-md border bg-background px-2 py-1.5"
              onChange={(event) => {
                const target = SNOOZE_TARGETS.find(
                  (item) => item === event.target.value,
                );
                if (target !== undefined) setDraft({ ...draft, target });
              }}
            >
              {SNOOZE_TARGETS.map((target) => (
                <option key={target} value={target}>
                  {TASK_STATUS_LABELS[target]}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" size="sm" disabled={saving}>
            スヌーズを保存
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={saving}
            onClick={() => {
              setError(undefined);
              setDraft(undefined);
            }}
          >
            キャンセル
          </Button>
        </form>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
};
