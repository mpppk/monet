import { CalendarClock, Clock, Loader2 } from "lucide-react";
import { useEffect, useState } from "react";
import type { TaskDto } from "../../router.ts";
import { SNOOZE_TARGETS, type SnoozeTarget } from "../../task/snooze.ts";
import {
  resolveSnoozeSuggestions,
  type SnoozeSuggestion,
} from "../../task/snooze-dates.ts";
import {
  formatStartTime,
  formatSuggestedTime,
  toLocalDateTimeInput,
} from "../lib/date-time.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { formatDateTime, TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { Button } from "./ui/button.tsx";

const localDateTime = toLocalDateTimeInput;

const HOUR_MS = 60 * 60 * 1000;

/**
 * 開始日時（#443）から決めるスヌーズの終了日時の選択肢。「前日」は開始日時のちょうど 24 時間前。
 */
export const START_AT_SNOOZE_OPTIONS = [
  { label: "開始日時の 1 時間前", before: HOUR_MS },
  { label: "開始日時の 3 時間前", before: 3 * HOUR_MS },
  { label: "開始日時の前日", before: 24 * HOUR_MS },
] as const;

/** 作り直している間に取り直す間隔。 */
const SUGGESTION_POLL_MS = 2_000;

type Suggestions = { suggestions: SnoozeSuggestion[]; generating: boolean };

/**
 * スヌーズの終了日時の候補（#445）。open の間だけ取得し、作り直している間は取り直す。
 * 取れなければ候補を出さない（スヌーズの操作はふだんどおり使える）。
 */
const useSnoozeSuggestions = (
  api: ApiClient,
  taskId: string,
  open: boolean,
): Suggestions | undefined => {
  const [state, setState] = useState<Suggestions>();
  useEffect(() => {
    if (!open) {
      setState(undefined);
      return;
    }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const result = await api.tasks.snoozeSuggestions({ id: taskId });
        if (cancelled) return;
        // 日時は、利用者のローカル時刻で決める（過ぎたものはここで除く）
        setState({
          suggestions: resolveSnoozeSuggestions(result.dates, new Date()),
          generating: result.generating,
        });
        if (result.generating) {
          timer = setTimeout(() => void load(), SUGGESTION_POLL_MS);
        }
      } catch {
        if (!cancelled) setState({ suggestions: [], generating: false });
      }
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, taskId, open]);
  return state;
};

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
  const suggestions = useSnoozeSuggestions(api, task.id, draft !== undefined);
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
          {task.startAt !== null && (
            <fieldset className="flex w-full flex-wrap items-center gap-1.5">
              <legend className="sr-only">開始日時から選ぶ</legend>
              {START_AT_SNOOZE_OPTIONS.map((option) => {
                const until = new Date(
                  new Date(task.startAt ?? 0).getTime() - option.before,
                );
                // すでに過ぎた日時は選べない
                const past = until.getTime() <= Date.now();
                const value = localDateTime(until);
                return (
                  <Button
                    key={option.label}
                    type="button"
                    variant={
                      draft.localUntil === value ? "secondary" : "outline"
                    }
                    size="sm"
                    disabled={saving || past}
                    aria-pressed={draft.localUntil === value}
                    title={past ? "すでに過ぎた日時です" : undefined}
                    onClick={() => setDraft({ ...draft, localUntil: value })}
                  >
                    {option.label}
                    <span className="text-muted-foreground text-xs">
                      {formatStartTime(until)}
                    </span>
                  </Button>
                );
              })}
            </fieldset>
          )}
          {suggestions !== undefined &&
            (suggestions.suggestions.length > 0 ? (
              <fieldset className="flex w-full flex-col gap-1.5">
                <legend className="mb-1.5 flex items-center gap-1.5 text-muted-foreground">
                  <CalendarClock className="size-3.5" />
                  タスクから読み取った日時
                  {suggestions.generating && (
                    <Loader2
                      className="size-3.5 animate-spin"
                      aria-label="読み取り中"
                    />
                  )}
                </legend>
                <div className="flex flex-wrap gap-1.5">
                  {suggestions.suggestions.map((suggestion) => {
                    const value = localDateTime(suggestion.at);
                    const label = formatSuggestedTime(suggestion.at);
                    return (
                      <Button
                        key={suggestion.at.getTime()}
                        type="button"
                        variant={
                          draft.localUntil === value ? "secondary" : "outline"
                        }
                        size="sm"
                        className="h-auto py-1"
                        disabled={saving}
                        aria-pressed={draft.localUntil === value}
                        aria-label={`${label}（${suggestion.source}）`}
                        onClick={() =>
                          setDraft({ ...draft, localUntil: value })
                        }
                      >
                        {label}
                        <span className="max-w-60 truncate text-muted-foreground text-xs">
                          {suggestion.source}
                        </span>
                      </Button>
                    );
                  })}
                </div>
              </fieldset>
            ) : (
              suggestions.generating && (
                <p className="flex w-full items-center gap-1.5 text-muted-foreground text-xs">
                  <Loader2 className="size-3.5 animate-spin" />
                  タスクから日時を読み取っています…
                </p>
              )
            ))}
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
