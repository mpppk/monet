import { Check, ChevronDown, ClipboardList, Play, Square } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { GoalRunState, TaskStatus } from "../../db/schema.ts";
import type { GoalRunDto, TaskDto } from "../../router.ts";
import {
  isTaskPriority,
  TASK_PRIORITIES,
  TASK_PRIORITY_LABELS,
  type TaskPriority,
} from "../../task/priority.ts";
import { type AutosaveState, createAutosaver } from "../lib/autosave.ts";
import {
  formatStartAt,
  parseLocalDateTimeInput,
  toLocalDateTimeInput,
} from "../lib/date-time.ts";
import { useEditSession, useFlushOnFinish } from "../lib/edit-session.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  formatDateTime,
  isTaskStatus,
  TASK_STATUS_CLASSES,
  TASK_STATUS_LABELS,
  TASK_STATUS_ORDER,
} from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { TaskSnooze } from "./task-snooze.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

export const TaskStatusBadge = ({ status }: { status: TaskStatus }) => (
  <span
    className={cn(
      "shrink-0 rounded px-1.5 py-0.5 text-xs",
      TASK_STATUS_CLASSES[status],
    )}
  >
    {TASK_STATUS_LABELS[status]}
  </span>
);

type ProgressFields = {
  progressNote: string;
  nextAction: string;
  dueDate: string;
  /** 開始日時（#443）。入力欄の値（ローカル時刻の YYYY-MM-DDTHH:mm）。未設定は空。 */
  startAt: string;
  priority: TaskPriority | "";
};

const startAtInput = (value: Date | string | null): string =>
  value === null ? "" : toLocalDateTimeInput(new Date(value));

/** 自動保存の状態の表示（#301）。 */
const SaveStatus = ({
  state,
  onRetry,
}: {
  state: AutosaveState;
  onRetry: () => void;
}) => {
  if (state === "error") {
    return (
      <span className="flex items-center gap-2 text-destructive text-sm">
        <span role="alert">保存できませんでした。入力は残っています。</span>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>
          再試行
        </Button>
      </span>
    );
  }
  return (
    <span
      role="status"
      data-save-state={state}
      className="text-muted-foreground text-sm"
    >
      {state === "saving" ? "保存中…" : state === "saved" ? "保存しました" : ""}
    </span>
  );
};

/** タスクの背景や作業範囲を保存する。本文の空行や改行もそのまま保存する。 */
export const TaskDescription = ({
  api,
  task,
  onChanged,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
}) => {
  const id = useId();
  const [description, setDescription] = useState(task.description);
  const [saveState, setSaveState] = useState<AutosaveState>("idle");
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const [saver] = useState(() =>
    createAutosaver<{ description: string }, never>({
      initial: { description: task.description },
      save: async ({ description }) => {
        const saved = await api.tasks.updateDescription({
          id: task.id,
          description: description ?? "",
        });
        void onChangedRef.current().catch(() => {});
        return { description: saved.description };
      },
      onState: setSaveState,
    }),
  );

  useEffect(() => {
    if (saver.sync({ description: task.description }).includes("description")) {
      setDescription(task.description);
    }
  }, [saver, task.description]);
  useEffect(
    () => () => {
      if (saver.hasChanges()) void saver.flush();
      else saver.cancel();
    },
    [saver],
  );
  // 「編集を終了」の前に、待っている変更を保存する（#375）
  const { editing } = useEditSession();
  useFlushOnFinish(() => saver.flush());

  if (!editing) {
    // 閲覧モードでは本文として出し、空なら省く（#375）
    return task.description.trim() === "" ? null : (
      <section aria-labelledby={id} className="flex flex-col gap-2">
        <h2 id={id} className="font-semibold">
          説明
        </h2>
        <p
          data-task-field="description"
          className="whitespace-pre-wrap break-words text-sm"
        >
          {task.description}
        </p>
      </section>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="font-semibold">
        説明
      </label>
      <textarea
        id={id}
        className="min-h-20 resize-y rounded-md border bg-background px-3 py-2 text-sm"
        placeholder="タスクの背景や作業範囲"
        value={description}
        onChange={(event) => {
          setDescription(event.target.value);
          saver.set("description", event.target.value);
        }}
        onBlur={() => void saver.flush()}
      />
      {saveState !== "idle" && (
        <SaveStatus state={saveState} onRetry={() => void saver.flush()} />
      )}
    </div>
  );
};

/**
 * タスクの進捗（状態・進捗メモ・ゴール）。状態は選ぶとすぐ保存する。
 * ゴールと進捗メモは、入力が少し止まったら自動で保存する（#301）。入力欄から離れたとき・
 * 画面を移るとき・状態を変えたとき・ゴールを実行するときは、待っている変更をすぐ保存する。
 */
export const TaskProgress = ({
  api,
  task,
  onChanged,
  onOpenChat,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
  /** ゴールの実行のスレッドを開く（#198）。 */
  onOpenChat: (chatId: string) => void;
}) => {
  const [note, setNote] = useState(task.progressNote);
  const [next, setNext] = useState(task.nextAction);
  const [dueDate, setDueDate] = useState(task.dueDate ?? "");
  const [startAt, setStartAt] = useState(startAtInput(task.startAt));
  const [saveState, setSaveState] = useState<AutosaveState>("idle");
  const [statusError, setStatusError] = useState<string>();
  const [priority, setPriority] = useState(task.priority ?? "");
  const onChangedRef = useRef(onChanged);
  onChangedRef.current = onChanged;
  const [saver] = useState(() =>
    createAutosaver<ProgressFields, { status: TaskStatus }>({
      initial: {
        progressNote: task.progressNote,
        nextAction: task.nextAction,
        dueDate: task.dueDate ?? "",
        startAt: startAtInput(task.startAt),
        priority: task.priority ?? "",
      },
      // ゴールは前後の空白を取り除いて保存する（taskProgressFields）
      normalize: (key, value) => (key === "nextAction" ? value.trim() : value),
      save: async ({ dueDate, startAt, priority, ...changes }, extra) => {
        const saved = await api.tasks.updateProgress({
          id: task.id,
          ...changes,
          ...(dueDate === undefined ? {} : { dueDate: dueDate || null }),
          ...(startAt === undefined
            ? {}
            : { startAt: parseLocalDateTimeInput(startAt) ?? null }),
          ...(priority === undefined ? {} : { priority: priority || null }),
          ...extra,
        });
        void onChangedRef.current().catch(() => {});
        return {
          progressNote: saved.progressNote,
          nextAction: saved.nextAction,
          dueDate: saved.dueDate ?? "",
          startAt: startAtInput(saved.startAt),
          priority: saved.priority ?? "",
        };
      },
      onState: setSaveState,
    }),
  );
  // Claude がツールで進捗を変えたとき（#187）など、外から変わった値は、編集していない項目にだけ反映する
  useEffect(() => {
    const adopted = saver.sync({
      progressNote: task.progressNote,
      nextAction: task.nextAction,
      dueDate: task.dueDate ?? "",
      startAt: startAtInput(task.startAt),
      priority: task.priority ?? "",
    });
    if (adopted.includes("progressNote")) setNote(task.progressNote);
    if (adopted.includes("nextAction")) setNext(task.nextAction);
    if (adopted.includes("dueDate")) setDueDate(task.dueDate ?? "");
    if (adopted.includes("startAt")) setStartAt(startAtInput(task.startAt));
    if (adopted.includes("priority")) setPriority(task.priority ?? "");
  }, [
    saver,
    task.progressNote,
    task.nextAction,
    task.dueDate,
    task.startAt,
    task.priority,
  ]);
  // 画面を移るとき（タスクを閉じる・別の画面に移る）は、待っている変更をすぐ保存する
  useEffect(
    () => () => {
      if (saver.hasChanges()) void saver.flush();
      else saver.cancel();
    },
    [saver],
  );

  // 「編集を終了」の前に、待っている変更を保存する（#375）
  const { editing } = useEditSession();
  useFlushOnFinish(() => saver.flush());

  const changeDueDate = (value: string) => {
    setDueDate(value);
    saver.set("dueDate", value);
    void saver.flush();
  };
  const changeStartAt = (value: string) => {
    setStartAt(value);
    saver.set("startAt", value);
    void saver.flush();
  };

  /** 状態を保存している間。保存が終わるまで選び直せない。 */
  const [sendingStatus, setSendingStatus] = useState(false);
  const changeStatus = async (status: TaskStatus) => {
    setStatusError(undefined);
    setSendingStatus(true);
    try {
      // 編集中のゴール・進捗メモを先に保存する
      if (saver.hasChanges() && !(await saver.flush())) {
        setStatusError("状態を保存できませんでした。");
        return;
      }
      // monet がすぐ保存する。タスク管理スレッドへは、保存したあとに更新イベントを送る（#391）
      setSaveState("saving");
      await api.tasks.updateProgress({
        id: task.id,
        status,
        source: "task_screen",
      });
      setSaveState("saved");
      await onChangedRef.current().catch(() => {});
    } catch (cause) {
      setSaveState("idle");
      setStatusError(
        `状態を変更できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
      );
    } finally {
      setSendingStatus(false);
    }
  };

  const goalRun = useGoalRun({ api, task, onChanged, onOpenChat });

  if (!editing) {
    return (
      <TaskProgressView
        api={api}
        task={task}
        goalRun={goalRun}
        status={{
          change: changeStatus,
          busy: sendingStatus,
          error: statusError,
        }}
        onChanged={onChanged}
        onOpenChat={onOpenChat}
      />
    );
  }

  return (
    <section aria-labelledby="task-progress" className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="task-progress"
          className="flex items-center gap-2 font-semibold text-base"
        >
          <ClipboardList className="size-4" />
          進捗
        </h2>
        <span className="text-muted-foreground text-xs">
          最終更新: {formatDateTime(task.progressUpdatedAt)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="w-24 shrink-0 text-muted-foreground" aria-hidden>
          状態
        </span>
        <select
          className="rounded-md border bg-background px-2 py-1.5 text-sm"
          aria-label="状態"
          value={task.status}
          disabled={sendingStatus}
          onChange={(event) => {
            if (isTaskStatus(event.target.value)) {
              void changeStatus(event.target.value);
            }
          }}
        >
          {TASK_STATUS_ORDER.map((status) => (
            <option key={status} value={status}>
              {TASK_STATUS_LABELS[status]}
            </option>
          ))}
        </select>
        <TaskStatusBadge status={task.status} />
        {/* スヌーズは状態の選択の右に置く */}
        <TaskSnooze api={api} task={task} onChanged={onChanged} />
        {statusError !== undefined && (
          <span className="text-destructive text-sm" role="alert">
            {statusError}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-3">
          <span className="w-24 shrink-0 text-muted-foreground">優先度</span>
          <select
            className="rounded-md border bg-background px-2 py-1.5 text-sm"
            value={priority}
            onChange={(event) => {
              const value = event.target.value;
              if (value !== "" && !isTaskPriority(value)) return;
              setPriority(value);
              saver.set("priority", value);
              void saver.flush();
            }}
          >
            <option value="">未設定</option>
            {TASK_PRIORITIES.map((item) => (
              <option key={item} value={item}>
                {TASK_PRIORITY_LABELS[item]}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-3">
          <span className="w-24 shrink-0 text-muted-foreground">完了期限</span>
          <input
            type="date"
            min="0001-01-01"
            max="9999-12-31"
            className="rounded-md border bg-background px-2 py-1.5 [color-scheme:light] dark:[color-scheme:dark]"
            value={dueDate}
            onChange={(event) => {
              if (event.target.validity.valid)
                changeDueDate(event.target.value);
            }}
          />
        </label>
        {dueDate !== "" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => changeDueDate("")}
          >
            期限を解除
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <label className="flex items-center gap-3">
          <span className="w-24 shrink-0 text-muted-foreground">開始日時</span>
          <input
            type="datetime-local"
            min="0001-01-01T00:00"
            max="9999-12-31T23:59"
            className="rounded-md border bg-background px-2 py-1.5 [color-scheme:light] dark:[color-scheme:dark]"
            value={startAt}
            onChange={(event) => {
              const { value } = event.target;
              // 入力途中（日付だけ・時刻だけ）の値は保存しない
              if (
                event.target.validity.valid &&
                (value === "" || parseLocalDateTimeInput(value) !== undefined)
              )
                changeStartAt(value);
            }}
          />
        </label>
        {startAt !== "" && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => changeStartAt("")}
          >
            開始日時を解除
          </Button>
        )}
      </div>
      <div className="flex flex-col gap-3">
        <div className="flex items-start gap-3 text-sm">
          <span className="mt-2 flex w-24 shrink-0 items-center gap-1 text-muted-foreground">
            ゴール
            <HelpTooltip label="ゴール" descriptionId="task-goal-help">
              達成したかを判定できる条件を書きます（入力は自動で保存します）。編集を終えると、ゴールの横の「実行」で
              Claude がこのゴールに向けて作業します。
            </HelpTooltip>
          </span>
          <span className="flex flex-1 flex-col gap-1">
            <textarea
              className="min-h-16 resize-y rounded-md border bg-background px-3 py-2"
              aria-label="ゴール"
              aria-describedby="task-goal-help"
              placeholder="例: bun test がすべて通り、README に使い方が書かれている"
              maxLength={4000}
              value={next}
              onChange={(event) => {
                setNext(event.target.value);
                saver.set("nextAction", event.target.value);
              }}
              onBlur={() => void saver.flush()}
            />
          </span>
        </div>
        {/* 編集モードでは「実行」「再実行」を出さず、実行中の停止とスレッドへの移動だけを出す（#392） */}
        <div className="pl-27">
          <GoalRun goalRun={goalRun} canRun={false} onOpenChat={onOpenChat} />
        </div>
        <label className="flex items-start gap-3 text-sm">
          <span className="mt-2 w-24 shrink-0 text-muted-foreground">
            進捗メモ
          </span>
          <textarea
            className="min-h-24 flex-1 resize-y rounded-md border bg-background px-3 py-2"
            aria-label="進捗メモ"
            placeholder="どこまで進んだか、決めたこと、再開時に見るものなど（自動で保存します）"
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
              saver.set("progressNote", event.target.value);
            }}
            onBlur={() => void saver.flush()}
          />
        </label>
        <div className="flex min-h-8 items-center justify-end gap-3">
          <SaveStatus state={saveState} onRetry={() => void saver.flush()} />
        </div>
      </div>
    </section>
  );
};

type StatusControl = {
  change: (status: TaskStatus) => Promise<void>;
  /** 保存している間。選び直せない。 */
  busy: boolean;
  error: string | undefined;
};

/**
 * 閲覧モードの状態のバッジ（#393）。押すと変更先を選ぶメニューを開き、選ぶと編集モードと同じ処理で変える。
 */
const StatusPicker = ({
  task,
  status,
}: {
  task: TaskDto;
  status: StatusControl;
}) => (
  <DropdownMenu
    label={`状態: ${TASK_STATUS_LABELS[task.status]}（押して変更）`}
    menuLabel="状態を変更"
    align="start"
    disabled={status.busy}
    triggerClassName="h-auto w-auto gap-0.5 rounded px-0.5 py-0.5 [&_svg]:size-3.5"
    icon={
      <>
        <TaskStatusBadge status={task.status} />
        <ChevronDown className="text-muted-foreground" />
      </>
    }
    items={TASK_STATUS_ORDER.map((item) => ({
      label: TASK_STATUS_LABELS[item],
      icon:
        item === task.status ? (
          <Check />
        ) : (
          <span className="size-4" aria-hidden />
        ),
      disabled: item === task.status,
      ...(item === task.status ? { title: "現在の状態" } : {}),
      onSelect: () => void status.change(item),
    }))}
  />
);

/** 閲覧モードの値の行（#375）。 */
const ViewRow = ({
  label,
  field,
  children,
}: {
  label: string;
  /** 値の要素に付ける `data-task-field`。値の中で付ける要素を選ぶときは省く。 */
  field?: string;
  children: ReactNode;
}) => (
  <div className="flex items-start gap-3 text-sm">
    <dt className="w-24 shrink-0 text-muted-foreground">{label}</dt>
    <dd data-task-field={field} className="min-w-0 flex-1">
      {children}
    </dd>
  </div>
);

/**
 * 閲覧モードの進捗（#375）。状態・優先度・完了期限は値やバッジで、ゴールと進捗メモは本文として出す。
 * 空の任意の項目は省く。ゴールの「実行」「停止」は、ゴールの本文の横から使える（#392）。
 */
const TaskProgressView = ({
  api,
  task,
  goalRun,
  status,
  onChanged,
  onOpenChat,
}: {
  api: ApiClient;
  task: TaskDto;
  goalRun: GoalRunControl;
  /** 状態の変更（編集モードと同じ処理。#393）。 */
  status: StatusControl;
  onChanged: () => Promise<void>;
  onOpenChat: (chatId: string) => void;
}) => (
  <section aria-labelledby="task-progress" className="flex flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2
        id="task-progress"
        className="flex items-center gap-2 font-semibold text-base"
      >
        <ClipboardList className="size-4" />
        進捗
      </h2>
      <span className="text-muted-foreground text-xs">
        最終更新: {formatDateTime(task.progressUpdatedAt)}
      </span>
    </div>
    <dl className="flex flex-col gap-3">
      <ViewRow label="状態" field="status">
        <div className="flex flex-wrap items-center gap-2">
          <StatusPicker task={task} status={status} />
          {/* スヌーズは状態の選択の右に置き、押したときだけ入力欄を出す（#393） */}
          <TaskSnooze api={api} task={task} onChanged={onChanged} />
          {status.error !== undefined && (
            <span className="text-destructive text-sm" role="alert">
              {status.error}
            </span>
          )}
        </div>
      </ViewRow>
      {task.priority !== null && (
        <ViewRow label="優先度" field="priority">
          {TASK_PRIORITY_LABELS[task.priority]}
        </ViewRow>
      )}
      {task.startAt !== null && (
        <ViewRow label="開始日時" field="startAt">
          <time dateTime={new Date(task.startAt).toISOString()}>
            {formatStartAt(task.startAt)}
          </time>
        </ViewRow>
      )}
      {task.dueDate !== null && (
        <ViewRow label="完了期限" field="dueDate">
          <time dateTime={task.dueDate}>{task.dueDate}</time>
        </ViewRow>
      )}
      {task.nextAction.trim() !== "" ? (
        <ViewRow label="ゴール">
          <GoalRun goalRun={goalRun} canRun onOpenChat={onOpenChat}>
            <p
              data-task-field="goal"
              className="whitespace-pre-wrap break-words"
            >
              {task.nextAction}
            </p>
          </GoalRun>
        </ViewRow>
      ) : (
        // ゴールを消しても、実行中・直近の実行があれば状態とスレッドへの移動を出す
        goalRun.run != null && (
          <ViewRow label="ゴール">
            <GoalRun goalRun={goalRun} canRun={false} onOpenChat={onOpenChat}>
              <p className="text-muted-foreground">未設定</p>
            </GoalRun>
          </ViewRow>
        )
      )}
      {task.progressNote.trim() !== "" && (
        <ViewRow label="進捗メモ" field="progressNote">
          <p className="whitespace-pre-wrap break-words">{task.progressNote}</p>
        </ViewRow>
      )}
    </dl>
  </section>
);

const GOAL_RUN_LABELS: Record<GoalRunState, string> = {
  running: "実行中",
  needs_review: "要確認",
  achieved: "達成",
  failed: "達成できず",
  stopped: "停止",
};

const GOAL_RUN_CLASSES: Record<GoalRunState, string> = {
  running: TASK_STATUS_CLASSES.in_progress,
  needs_review: TASK_STATUS_CLASSES.needs_review,
  achieved: TASK_STATUS_CLASSES.done,
  failed: TASK_STATUS_CLASSES.on_hold,
  stopped: TASK_STATUS_CLASSES.on_hold,
};

const isActive = (run: GoalRunDto | null | undefined) =>
  run?.state === "running" || run?.state === "needs_review";

type GoalRunControl = ReturnType<typeof useGoalRun>;

/**
 * ゴールの実行（#198）。「実行」で、タスクに属する新しいスレッドを作って開き、
 * 保存済みのゴールで Claude Code の `/goal` を始める。最新の実行を読み込み、実行中は取り直す。
 */
const useGoalRun = ({
  api,
  task,
  onChanged,
  onOpenChat,
}: {
  api: ApiClient;
  task: TaskDto;
  onChanged: () => Promise<void>;
  onOpenChat: (chatId: string) => void;
}) => {
  const [run, setRun] = useState<GoalRunDto | null>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string>();
  const active = isActive(run);

  const load = useCallback(async () => {
    try {
      setRun(await api.tasks.goalRun({ id: task.id }));
    } catch {
      // 次の取り直しで出す
    }
  }, [api, task.id]);

  // 進捗や自動入力の状態が変わったら取り直す。実行中は定期的に取り直す
  // biome-ignore lint/correctness/useExhaustiveDependencies: タスクの状態や自動入力の状態が変わったときにも取り直す
  useEffect(() => {
    void load();
  }, [load, task.status, task.urlDraft?.status]);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [active, load]);

  const start = async () => {
    setError(undefined);
    setPending(true);
    try {
      const started = await api.tasks.runGoal({ id: task.id });
      setRun(started.run);
      await onChanged();
      onOpenChat(started.chatId);
    } catch (cause) {
      setError(
        cause instanceof Error && cause.message !== ""
          ? cause.message
          : "実行を始められませんでした。",
      );
      await load();
    } finally {
      setPending(false);
    }
  };
  const stop = async () => {
    setError(undefined);
    setPending(true);
    try {
      setRun(await api.tasks.stopGoal({ id: task.id }));
      await onChanged();
    } catch {
      setError("止められませんでした。");
      await load();
    } finally {
      setPending(false);
    }
  };
  return { run, active, pending, error, start, stop };
};

/**
 * ゴールの本文と、その実行の操作（#392）。「実行」「再実行」「停止」を本文の横に、
 * 最新の実行の状態・理由・スレッドへの移動を本文の下に出す。独立した見出しや囲み枠は付けない。
 * canRun が false（編集モード・ゴールが未設定）なら「実行」「再実行」を出さない。
 */
const GoalRun = ({
  goalRun: { run, active, pending, error, start, stop },
  canRun,
  onOpenChat,
  children,
}: {
  goalRun: GoalRunControl;
  canRun: boolean;
  onOpenChat: (chatId: string) => void;
  /** ゴールの本文（閲覧モード）。 */
  children?: ReactNode;
}) => {
  const button = active ? (
    <Button
      key="stop"
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() => void stop()}
    >
      <Square />
      停止
    </Button>
  ) : (
    canRun && (
      <Button
        key="run"
        size="sm"
        disabled={pending}
        onClick={() => void start()}
      >
        <Play />
        {run == null ? "実行" : "再実行"}
      </Button>
    )
  );
  if (children === undefined && !button && run == null && error === undefined)
    return null;
  return (
    <section aria-label="ゴールの実行" className="flex flex-col gap-1.5">
      {children !== undefined && (
        <div className="flex items-start gap-2">
          <div className="min-w-0 flex-1">{children}</div>
          {button && <span className="-mt-1 shrink-0">{button}</span>}
        </div>
      )}
      {run != null && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs">
          <span
            className={cn("rounded px-1.5 py-0.5", GOAL_RUN_CLASSES[run.state])}
            data-testid="goal-run-state"
          >
            {GOAL_RUN_LABELS[run.state]}
          </span>
          <span>開始: {formatDateTime(run.createdAt)}</span>
          <button
            type="button"
            className="text-primary underline-offset-4 hover:underline"
            onClick={() => onOpenChat(run.chatId)}
          >
            {active ? "実行中のスレッドを開く" : "直近の実行のスレッドを開く"}
          </button>
          {/* 本文が無い（編集モード）ときは、操作を状態の行に並べる */}
          {children === undefined && button && (
            <span className="ml-auto shrink-0">{button}</span>
          )}
        </div>
      )}
      {run != null && run.reason !== "" && (
        <p
          className="whitespace-pre-wrap break-words text-muted-foreground text-xs"
          data-testid="goal-run-reason"
        >
          {run.reason}
        </p>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </section>
  );
};
