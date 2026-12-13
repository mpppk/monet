import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { type FormEvent, useEffect, useState } from "react";
import type { RoutineRow } from "../../db/schema.ts";
import type { EnvironmentDto } from "../../router.ts";
import { hasHourlyInterval } from "../../routine/schedule.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForChat } from "../lib/route.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type History = Awaited<ReturnType<ApiClient["routines"]["history"]>>;
type Form = Omit<RoutineRow, "id" | "enabled" | "nextRunAt">;

const STATUS_LABELS: Record<History[number]["status"], string> = {
  running: "実行中",
  awaiting_approval: "承認待ち",
  succeeded: "成功",
  failed: "失敗",
  interrupted: "中断",
  skipped: "スキップ",
};

const FREQUENCY_LABELS: Record<Form["frequency"], string> = {
  once: "1回",
  half_hourly: "30分おき",
  hourly: "1時間おき",
  daily: "毎日",
  weekly: "毎週",
};

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

const dateLabel = (time: number, timeZone: string) =>
  new Intl.DateTimeFormat("ja-JP", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(time);

const newForm = (): Form => {
  const next = new Date(Date.now() + 5 * 60_000);
  const localStart = new Date(
    next.getTime() - next.getTimezoneOffset() * 60_000,
  )
    .toISOString()
    .slice(0, 16);
  return {
    name: "",
    prompt: "",
    frequency: "once",
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    localStart,
    activeHours: null,
    continueThread: false,
    environmentId: null,
    model: "default",
  };
};

const FIELD_CLASS = "w-full rounded-md border bg-background px-2 py-1.5";

export const RoutinesDialog = ({
  api,
  initialRoutine,
  open,
  onClose,
  environments,
  models,
  onOpenChat,
  onDeleted,
}: {
  api: ApiClient;
  initialRoutine: RoutineRow | undefined;
  open: boolean;
  onClose: () => void;
  environments: readonly EnvironmentDto[];
  models: readonly ModelInfo[];
  onOpenChat: (id: string, messageId?: string) => void;
  onDeleted: () => void;
}) => {
  const [routines, setRoutines] = useState<RoutineRow[]>();
  const [selection, setSelection] = useState<string | undefined>(
    initialRoutine?.id,
  );
  const [form, setForm] = useState<Form | undefined>(initialRoutine);
  const [history, setHistory] = useState<History>();
  const [error, setError] = useState<string>();
  const [loadingError, setLoadingError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<RoutineRow>();
  const [nextPreview, setNextPreview] = useState<number | null>();
  const active = routines?.find((routine) => routine.id === selection);
  const frequency = form?.frequency;
  const localStart = form?.localStart;
  const timeZone = form?.timeZone;
  const activeHours = form?.activeHours ?? null;
  const showHours = frequency !== undefined && hasHourlyInterval(frequency);
  const emptyHours = showHours && activeHours?.length === 0;
  const edit = (routine?: RoutineRow) => {
    setSelection(routine?.id);
    setForm(routine ?? newForm());
    setError(undefined);
  };

  useEffect(() => {
    if (!open) return;
    let mounted = true;
    const update = async () => {
      try {
        const [list, entries] = await Promise.all([
          api.routines.list(),
          selection === undefined
            ? undefined
            : api.routines.history({ id: selection }),
        ]);
        if (!mounted) return;
        setRoutines(list);
        setHistory(entries);
        setLoadingError(undefined);
      } catch {
        if (mounted) setLoadingError("ルーティンを読み込めませんでした。");
      }
    };
    void update();
    const timer = setInterval(() => void update(), 2000);
    return () => {
      mounted = false;
      clearInterval(timer);
    };
  }, [api, open, selection]);

  useEffect(() => {
    setNextPreview(undefined);
    if (
      !open ||
      frequency === undefined ||
      !localStart ||
      !timeZone ||
      emptyHours ||
      active?.enabled === false
    )
      return;
    let valid = true;
    const timer = setTimeout(() => {
      void api.routines
        .nextOccurrence({
          frequency,
          localStart,
          timeZone,
          activeHours: showHours ? activeHours : null,
        })
        .then(
          ({ nextRunAt }) => {
            if (valid) setNextPreview(nextRunAt);
          },
          () => {
            if (valid) setNextPreview(undefined);
          },
        );
    }, 120);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [
    api,
    open,
    frequency,
    localStart,
    timeZone,
    activeHours,
    active?.enabled,
    showHours,
    emptyHours,
  ]);

  const apply = async (action: () => Promise<void>) => {
    setSaving(true);
    setError(undefined);
    try {
      await action();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "変更を保存できませんでした。",
      );
    } finally {
      setSaving(false);
    }
  };

  const save = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (form === undefined || emptyHours) return;
    void apply(async () => {
      const {
        name,
        prompt,
        frequency,
        localStart,
        timeZone,
        environmentId,
        model,
      } = form;
      const input = {
        continueThread: form.continueThread,
        name,
        prompt,
        frequency,
        localStart,
        timeZone,
        environmentId,
        model,
        activeHours: showHours ? activeHours : null,
      };
      const updated =
        selection === undefined
          ? await api.routines.create(input)
          : await api.routines.update({ id: selection, ...input });
      setRoutines(await api.routines.list());
      edit(updated);
    });
  };

  const toggle = (routine: RoutineRow) =>
    void apply(async () => {
      await api.routines.setEnabled({
        id: routine.id,
        enabled: !routine.enabled,
      });
      setRoutines(await api.routines.list());
    });

  const runNow = (routine: RoutineRow) =>
    void apply(async () => {
      await api.routines.runNow({ id: routine.id });
      setHistory(await api.routines.history({ id: routine.id }));
    });

  const retry = (id: string) =>
    void apply(async () => {
      if (selection === undefined) return;
      await api.routines.retry({ id });
      setHistory(await api.routines.history({ id: selection }));
    });

  const set = <K extends keyof Form>(key: K, value: Form[K]) =>
    setForm((current) =>
      current === undefined ? current : { ...current, [key]: value },
    );

  return (
    <Dialog
      title="ルーティン"
      help="保存したプロンプトを指定時刻に実行します。monet の終了中やスリープ中に予定を逃した場合は、復帰時に最後の1回だけを実行し、それ以前の回はスキップします。"
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      className="max-w-4xl"
    >
      {loadingError !== undefined && (
        <p role="alert" className="text-destructive text-sm">
          {loadingError}
        </p>
      )}
      <div className="grid min-w-0 gap-4 md:grid-cols-[16rem_minmax(0,1fr)]">
        <section
          aria-label="ルーティン一覧"
          className="grid content-start gap-2"
        >
          <Button
            variant="outline"
            className="justify-self-start"
            disabled={saving}
            onClick={() => edit()}
          >
            新しいルーティン
          </Button>
          {routines === undefined && loadingError === undefined && (
            <p role="status" className="text-muted-foreground text-sm">
              読み込み中…
            </p>
          )}
          {routines?.length === 0 && (
            <p className="text-muted-foreground text-sm">
              ルーティンはまだありません。
            </p>
          )}
          {routines?.map((routine) => (
            <button
              key={routine.id}
              type="button"
              aria-pressed={selection === routine.id}
              disabled={saving}
              className="grid gap-1 rounded-md border px-3 py-2 text-start hover:bg-muted aria-pressed:bg-muted"
              onClick={() => {
                setHistory(undefined);
                edit(routine);
              }}
            >
              <span className="break-all font-medium text-sm">
                {routine.name}
              </span>
              <span className="text-muted-foreground text-xs">
                {routine.enabled
                  ? routine.nextRunAt === null
                    ? "次回の予定なし"
                    : `次回 ${dateLabel(routine.nextRunAt, routine.timeZone)}`
                  : "停止中"}
              </span>
              {routine.nextRunAt !== null && (
                <span className="text-muted-foreground text-xs">
                  {routine.timeZone}
                </span>
              )}
            </button>
          ))}
        </section>
        {form !== undefined && (
          <div className="grid min-w-0 content-start gap-5">
            <form
              aria-label="ルーティンの設定"
              className="grid gap-3 text-sm"
              onSubmit={save}
            >
              <fieldset disabled={saving} className="grid gap-3">
                <label className="grid gap-1">
                  名前
                  <input
                    className={FIELD_CLASS}
                    required
                    maxLength={200}
                    value={form.name}
                    onChange={(event) => set("name", event.target.value)}
                  />
                </label>
                <label className="grid gap-1">
                  プロンプト
                  <textarea
                    className={FIELD_CLASS}
                    rows={4}
                    required
                    maxLength={60_000}
                    value={form.prompt}
                    onChange={(event) => set("prompt", event.target.value)}
                  />
                </label>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1">
                    繰り返し
                    <select
                      className={FIELD_CLASS}
                      value={form.frequency}
                      onChange={(event) =>
                        set(
                          "frequency",
                          event.target.value as Form["frequency"],
                        )
                      }
                    >
                      {Object.entries(FREQUENCY_LABELS).map(
                        ([value, label]) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ),
                      )}
                    </select>
                  </label>
                  <label className="grid gap-1">
                    {form.frequency === "once"
                      ? "実行日時"
                      : "繰り返しの開始日時"}
                    <input
                      className={FIELD_CLASS}
                      type="datetime-local"
                      required
                      value={form.localStart}
                      onChange={(event) =>
                        set("localStart", event.target.value)
                      }
                    />
                  </label>
                </div>
                <div className="grid gap-1">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="routine-time-zone">タイムゾーン</label>
                    <HelpTooltip label="タイムゾーン">
                      Asia/Tokyo
                      など、実行日時に使うタイムゾーンを指定します。30分おき・1時間おきは開始日時から間隔を数えます。毎週は開始日時と同じ曜日に実行します。
                    </HelpTooltip>
                  </div>
                  <input
                    id="routine-time-zone"
                    className={FIELD_CLASS}
                    list="routine-time-zones"
                    required
                    value={form.timeZone}
                    onChange={(event) => set("timeZone", event.target.value)}
                  />
                  <datalist id="routine-time-zones">
                    <option value="UTC" />
                    {Intl.supportedValuesOf("timeZone").map((value) => (
                      <option key={value} value={value} />
                    ))}
                  </datalist>
                </div>
                {showHours && (
                  <fieldset className="grid gap-2">
                    <legend className="flex items-center gap-1.5">
                      実行する時
                      <HelpTooltip label="実行する時">
                        タイムゾーンの現地時刻で指定します。選ばなかった時に当たる予定は実行されません。
                      </HelpTooltip>
                    </legend>
                    <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-6">
                      {HOURS.map((hour) => (
                        <label
                          key={hour}
                          className="flex items-center gap-1 rounded-md border p-1.5 text-xs"
                        >
                          <input
                            type="checkbox"
                            checked={
                              activeHours === null || activeHours.includes(hour)
                            }
                            onChange={(event) => {
                              const selected = activeHours ?? HOURS;
                              const next = event.target.checked
                                ? [...selected, hour].sort((a, b) => a - b)
                                : selected.filter((value) => value !== hour);
                              set(
                                "activeHours",
                                next.length === 24 ? null : next,
                              );
                            }}
                          />
                          {hour}時
                        </label>
                      ))}
                    </div>
                    {emptyHours && (
                      <p role="alert" className="text-destructive text-sm">
                        実行する時を1つ以上選んでください。
                      </p>
                    )}
                  </fieldset>
                )}
                <p className="text-muted-foreground text-sm">
                  次回の予定時刻{" "}
                  {active?.enabled === false
                    ? "停止中"
                    : nextPreview == null
                      ? "—"
                      : dateLabel(nextPreview, form.timeZone)}
                </p>
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="grid gap-1">
                    <span>
                      実行先{" "}
                      <HelpTooltip label="実行先">
                        同じスレッドで続けると前回の会話を引き継ぎます。生成中・承認待ちの回はスキップし、削除・アーカイブ後は新しいスレッドを作ります。
                      </HelpTooltip>
                    </span>
                    <select
                      aria-label="実行先"
                      className={FIELD_CLASS}
                      value={form.continueThread ? "continue" : "new"}
                      onChange={(e) =>
                        set("continueThread", e.target.value === "continue")
                      }
                    >
                      <option value="new">毎回新しいスレッド</option>
                      <option value="continue">同じスレッドで続ける</option>
                    </select>
                  </label>
                  <label className="grid gap-1">
                    環境
                    <select
                      className={FIELD_CLASS}
                      value={form.environmentId ?? ""}
                      onChange={(event) =>
                        set("environmentId", event.target.value || null)
                      }
                    >
                      <option value="">環境なし</option>
                      {environments.map((entry) => (
                        <option key={entry.id} value={entry.id}>
                          {entry.name}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1">
                    Claude Code のモデル
                    <select
                      className={FIELD_CLASS}
                      value={form.model}
                      onChange={(event) => set("model", event.target.value)}
                    >
                      <option value="default">Claude Code の既定</option>
                      {form.model !== "default" &&
                        !models.some((model) => model.value === form.model) && (
                          <option value={form.model}>{form.model}</option>
                        )}
                      {models
                        .filter((model) => model.value !== "default")
                        .map((model) => (
                          <option key={model.value} value={model.value}>
                            {model.displayName}
                          </option>
                        ))}
                    </select>
                  </label>
                </div>
              </fieldset>
              {error !== undefined && (
                <p role="alert" className="text-destructive">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="submit" size="sm" disabled={saving || emptyHours}>
                  保存
                </Button>
                {active !== undefined && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => runNow(active)}
                  >
                    今すぐ実行
                  </Button>
                )}
                {active !== undefined && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={saving}
                    onClick={() => toggle(active)}
                  >
                    {active.enabled ? "停止" : "有効にする"}
                  </Button>
                )}
                {active && (
                  <Button
                    variant="destructive"
                    size="sm"
                    type="button"
                    disabled={saving}
                    onClick={() => setDeleting(active)}
                  >
                    削除
                  </Button>
                )}
              </div>
            </form>
            {active !== undefined && (
              <section
                aria-label="実行履歴"
                className="grid gap-2 border-t pt-3 text-sm"
              >
                <h3 className="font-medium">実行履歴</h3>
                {history === undefined && (
                  <p role="status" className="text-muted-foreground">
                    読み込み中…
                  </p>
                )}
                {history?.length === 0 && (
                  <p className="text-muted-foreground">
                    実行履歴はありません。
                  </p>
                )}
                {history?.map((entry) => (
                  <article
                    key={entry.id}
                    className="grid gap-1 rounded-md border px-3 py-2"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <time
                        dateTime={new Date(entry.scheduledAt).toISOString()}
                      >
                        {dateLabel(entry.scheduledAt, entry.timeZone)}
                      </time>
                      {entry.catchUp && (
                        <span className="text-xs">
                          の予定を{" "}
                          <time
                            dateTime={new Date(entry.createdAt).toISOString()}
                          >
                            {dateLabel(entry.createdAt, entry.timeZone)}
                          </time>{" "}
                          に実行
                        </span>
                      )}
                      <span className="text-muted-foreground text-xs">
                        {entry.timeZone}
                      </span>
                      <span className="rounded bg-muted px-2 text-xs">
                        {STATUS_LABELS[entry.status]}
                      </span>
                      {entry.manual && (
                        <span className="text-muted-foreground text-xs">
                          手動実行
                        </span>
                      )}
                    </div>
                    {entry.detail !== null && (
                      <p className="break-words text-muted-foreground text-xs">
                        {entry.detail}
                      </p>
                    )}
                    <div className="flex flex-wrap items-center gap-2">
                      {entry.chatId !== null && (
                        <a
                          className="text-primary underline"
                          href={pathForChat(entry.chatId)}
                          onClick={(event) => {
                            if (
                              event.metaKey ||
                              event.ctrlKey ||
                              event.shiftKey ||
                              event.altKey
                            )
                              return;
                            event.preventDefault();
                            onClose();
                            onOpenChat(
                              entry.chatId as string,
                              entry.questionId ?? undefined,
                            );
                          }}
                        >
                          スレッドを開く
                        </a>
                      )}
                      {(entry.status === "skipped" ||
                        entry.status === "failed" ||
                        entry.status === "interrupted") && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={saving}
                          onClick={() => retry(entry.id)}
                        >
                          再実行
                        </Button>
                      )}
                    </div>
                  </article>
                ))}
              </section>
            )}
          </div>
        )}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
      <Dialog
        open={open && deleting !== undefined}
        onOpenChange={(next) => {
          if (!next) setDeleting(undefined);
        }}
        title="ルーティンを削除しますか？"
        description={`「${deleting?.name ?? ""}」を削除します。実行履歴も消えます。スレッドは削除されず、タスクに属していないものは未所属のスレッドになります。この操作は取り消せません。`}
      >
        <DialogFooter>
          <Button variant="outline" onClick={() => setDeleting(undefined)}>
            キャンセル
          </Button>
          <Button
            variant="destructive"
            disabled={saving}
            onClick={() => {
              if (!deleting) return;
              setDeleting(undefined);
              void apply(async () => {
                await api.routines.delete({ id: deleting.id });
                setSelection(undefined);
                setHistory(undefined);
                setForm(undefined);
                setRoutines((current) =>
                  current?.filter((row) => row.id !== deleting.id),
                );
                onDeleted();
              });
            }}
          >
            削除
          </Button>
        </DialogFooter>
      </Dialog>
    </Dialog>
  );
};
