import { AlertCircle, Archive, ArchiveRestore, Loader2 } from "lucide-react";
import { useContext, useState } from "react";
import type { TaskStatus } from "../../db/schema.ts";
import type { EnvironmentDto, TaskDto } from "../../router.ts";
import { TASK_PRIORITY_LABELS } from "../../task/priority.ts";
import { TagsContext } from "../lib/tags.ts";
import {
  formatDateTime,
  TASK_STATUS_CLASSES,
  TASK_STATUS_LABELS,
  TASK_STATUS_ORDER,
} from "../lib/task-status.ts";
import { NO_TAG } from "../lib/thread-filter.ts";
import { cn } from "../lib/utils.ts";
import { TagChips } from "./tags.tsx";
import { ChecklistProgressBadge } from "./task-checklist.tsx";
import { TaskPriorityIcon } from "./task-priority-icon.tsx";
import { Button } from "./ui/button.tsx";

const DRAG_TYPE = "application/x-monet-task";

/** タスク一覧の見出しと、通常の一覧・アーカイブ済みの切り替え（#241）。 */
const TaskListHeader = ({
  view,
  archivedCount,
  onOpenView,
}: {
  view: "active" | "archived";
  archivedCount: number;
  onOpenView: (view: "active" | "archived") => void;
}) => (
  <div className="flex flex-wrap items-center justify-between gap-2">
    <h1 className="font-bold text-2xl">
      {view === "active" ? "タスク一覧" : "アーカイブ済みのタスク"}
    </h1>
    {view === "active" ? (
      <Button
        size="sm"
        variant="outline"
        onClick={() => onOpenView("archived")}
      >
        <Archive className="size-4" />
        アーカイブ済み（{archivedCount}）
      </Button>
    ) : (
      <Button size="sm" variant="outline" onClick={() => onOpenView("active")}>
        タスク一覧に戻る
      </Button>
    )}
  </div>
);

/**
 * タスク一覧（`/tasks`）。進捗の状態ごとの列に並べるカンバン（#195）。
 * カードを別の列へドラッグ＆ドロップすると、その状態を保存する。ドラッグできない環境
 * （キーボード・タッチ）では、カードからタスクの概要を開き、そこの「状態」で変える（#317）。
 * 保存に失敗したら元の列に戻し、理由を出す。アーカイブしたタスク（#241）は出さない。
 */
export const TaskList = ({
  tasks: allTasks,
  onOpen,
  onMove,
  onOpenView,
}: {
  /** すべてのタスク（アーカイブしたものを含む）。 */
  tasks: TaskDto[];
  onOpen: (taskId: string) => void;
  /** 状態を保存する（一覧の取り直しまで）。失敗したら reject する。 */
  onMove: (taskId: string, status: TaskStatus) => Promise<void>;
  /** 通常の一覧・アーカイブ済みの一覧を開く。 */
  onOpenView: (view: "active" | "archived") => void;
}) => {
  const { tags } = useContext(TagsContext);
  // タグで絞り込む（#361）。URL の ?tag= に残し、再読み込み・共有しても同じ絞り込みで開く
  const [tagFilter, setTagFilterState] = useState(
    () => new URLSearchParams(window.location.search).get("tag") ?? "",
  );
  const setTagFilter = (value: string) => {
    setTagFilterState(value);
    const url = new URL(window.location.href);
    if (value === "") url.searchParams.delete("tag");
    else url.searchParams.set("tag", value);
    window.history.replaceState(window.history.state, "", url);
  };
  const tasks = allTasks.filter(
    (task) =>
      task.archivedAt === null &&
      (tagFilter === "" ||
        (tagFilter === NO_TAG
          ? task.tags.length === 0
          : task.tags.some((tag) => tag.id === tagFilter))),
  );
  /**
   * 保存している最中の移動。保存を待たずに移動先の列に出し、失敗したら元の列に戻す（#391）。
   */
  const [moving, setMoving] = useState<Record<string, TaskStatus>>({});
  const [error, setError] = useState<string>();
  const [dragging, setDragging] = useState<string>();
  const [dropTarget, setDropTarget] = useState<TaskStatus>();

  const statusOf = (task: TaskDto): TaskStatus =>
    moving[task.id] ?? task.status;
  /** 状態を保存している途中。この間はドラッグできない。 */
  const pending = (task: TaskDto) => moving[task.id] !== undefined;

  const move = (task: TaskDto, status: TaskStatus) => {
    if (statusOf(task) === status || pending(task)) return;
    setError(undefined);
    setMoving((prev) => ({ ...prev, [task.id]: status }));
    onMove(task.id, status)
      .catch((cause: unknown) => {
        setError(
          `「${task.name}」を「${TASK_STATUS_LABELS[status]}」にできませんでした: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      })
      .finally(() => {
        setMoving(({ [task.id]: _, ...rest }) => rest);
      });
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6">
        <TaskListHeader
          view="active"
          archivedCount={
            allTasks.filter((task) => task.archivedAt !== null).length
          }
          onOpenView={onOpenView}
        />
        {tags.length > 0 && (
          <label className="flex items-center gap-2 self-start text-sm">
            <span className="text-muted-foreground">タグ</span>
            <select
              className="h-8 rounded-md border bg-background px-2 text-sm"
              value={tagFilter}
              onChange={(event) => setTagFilter(event.target.value)}
            >
              <option value="">すべて</option>
              {tags.map((tag) => (
                <option key={tag.id} value={tag.id}>
                  {tag.title}
                </option>
              ))}
              <option value={NO_TAG}>タグなし</option>
            </select>
          </label>
        )}
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        {tasks.length === 0 && (
          <p className="text-muted-foreground text-sm">
            {tagFilter === ""
              ? "まだタスクがありません。サイドバーから作成できます。"
              : "このタグのタスクはありません。"}
          </p>
        )}
        <div className="overflow-x-auto pb-2">
          <div className="grid min-w-[60rem] grid-cols-5 gap-3">
            {TASK_STATUS_ORDER.map((status) => {
              const column = tasks.filter((task) => statusOf(task) === status);
              const headingId = `task-column-${status}`;
              return (
                <section
                  key={status}
                  aria-labelledby={headingId}
                  data-status={status}
                  className={cn(
                    "flex min-h-48 flex-col gap-2 rounded-lg border bg-muted/30 p-2 transition-colors",
                    dropTarget === status && "border-ring bg-accent/60",
                  )}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "move";
                    setDropTarget(status);
                  }}
                  onDragLeave={(event) => {
                    if (
                      !event.currentTarget.contains(
                        event.relatedTarget as Node | null,
                      )
                    ) {
                      setDropTarget(undefined);
                    }
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    setDropTarget(undefined);
                    const id = event.dataTransfer.getData(DRAG_TYPE);
                    const task = tasks.find((t) => t.id === id);
                    if (task !== undefined) move(task, status);
                  }}
                >
                  <h2
                    id={headingId}
                    className="flex items-center gap-2 px-1 font-medium text-sm"
                  >
                    <span
                      className={cn(
                        "rounded-full px-2 py-0.5 text-xs",
                        TASK_STATUS_CLASSES[status],
                      )}
                    >
                      {TASK_STATUS_LABELS[status]}
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {column.length}
                    </span>
                  </h2>
                  {column.length === 0 ? (
                    <p className="px-1 py-4 text-center text-muted-foreground text-xs">
                      タスクはありません
                    </p>
                  ) : (
                    <ul
                      aria-label={`${TASK_STATUS_LABELS[status]}のタスク`}
                      className="flex flex-col gap-2"
                    >
                      {column.map((task) => (
                        <li
                          key={task.id}
                          data-task-card={task.id}
                          draggable={!pending(task)}
                          aria-busy={pending(task) || undefined}
                          onDragStart={(event) => {
                            event.dataTransfer.setData(DRAG_TYPE, task.id);
                            event.dataTransfer.effectAllowed = "move";
                            setDragging(task.id);
                          }}
                          onDragEnd={() => {
                            setDragging(undefined);
                            setDropTarget(undefined);
                          }}
                          className={cn(
                            "flex cursor-grab flex-col gap-1.5 rounded-md border bg-background p-2 text-sm shadow-xs active:cursor-grabbing",
                            dragging === task.id && "opacity-50",
                            pending(task) &&
                              "cursor-progress active:cursor-progress",
                          )}
                        >
                          <div className="flex items-start gap-1.5">
                            {task.priority !== null && (
                              <TaskPriorityIcon
                                priority={task.priority}
                                className="mt-0.5 size-3.5"
                              />
                            )}
                            <button
                              type="button"
                              className="min-w-0 break-all text-left font-medium text-primary hover:underline"
                              onClick={() => onOpen(task.id)}
                            >
                              {task.name}
                            </button>
                          </div>
                          {task.urlDraft?.status === "running" && (
                            <p
                              role="status"
                              data-url-draft-status="running"
                              className="flex items-center gap-1.5 text-muted-foreground text-xs"
                            >
                              <Loader2
                                className="size-3 shrink-0 animate-spin"
                                aria-hidden
                              />
                              自動入力中…
                            </p>
                          )}
                          {task.urlDraft?.status === "failed" && (
                            <p
                              role="status"
                              data-url-draft-status="failed"
                              className="flex items-center gap-1.5 text-destructive text-xs"
                            >
                              <AlertCircle
                                className="size-3 shrink-0"
                                aria-hidden
                              />
                              自動入力に失敗
                            </p>
                          )}
                          <TagChips tags={task.tags} />
                          <p className="whitespace-pre-wrap break-words text-xs">
                            {task.nextAction === "" ? (
                              <span className="text-muted-foreground">
                                ゴール: —
                              </span>
                            ) : (
                              <>
                                <span className="text-muted-foreground">
                                  ゴール:{" "}
                                </span>
                                {task.nextAction}
                              </>
                            )}
                          </p>
                          {task.priority !== null && (
                            <span className="text-muted-foreground text-xs">
                              優先度: {TASK_PRIORITY_LABELS[task.priority]}
                            </span>
                          )}
                          <ChecklistProgressBadge
                            checklist={task.checklist}
                            className="self-start text-xs"
                          />
                          {task.dueDate !== null && (
                            <span className="text-muted-foreground text-xs">
                              完了期限:{" "}
                              <time dateTime={task.dueDate}>
                                {task.dueDate}
                              </time>
                            </span>
                          )}
                          <span className="text-muted-foreground text-xs">
                            最終更新: {formatDateTime(task.progressUpdatedAt)}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
};

/**
 * アーカイブしたタスクの一覧（`/tasks/archived`、#241）。新しくアーカイブした順に並べる。
 * 概要（スレッド・進捗・リンク）を開いて見返したり、復元して通常の一覧に戻したりできる。
 */
export const ArchivedTaskList = ({
  tasks: allTasks,
  environments,
  threadCounts,
  onOpen,
  onRestore,
  onOpenView,
}: {
  /** すべてのタスク（アーカイブしていないものを含む）。 */
  tasks: TaskDto[];
  environments: EnvironmentDto[];
  /** タスクごとのスレッドの数。 */
  threadCounts: ReadonlyMap<string, number>;
  onOpen: (taskId: string) => void;
  /** 復元する。失敗したら reject する。 */
  onRestore: (taskId: string) => Promise<void>;
  onOpenView: (view: "active" | "archived") => void;
}) => {
  const [error, setError] = useState<string>();
  const [restoring, setRestoring] = useState<string>();
  const archived = allTasks
    .filter((task) => task.archivedAt !== null)
    .sort(
      (a, b) =>
        new Date(b.archivedAt ?? 0).getTime() -
        new Date(a.archivedAt ?? 0).getTime(),
    );

  const restore = (task: TaskDto) => {
    setError(undefined);
    setRestoring(task.id);
    onRestore(task.id)
      .catch((cause: unknown) => {
        setError(
          `「${task.name}」を復元できませんでした: ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        );
      })
      .finally(() => setRestoring(undefined));
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6">
        <TaskListHeader
          view="archived"
          archivedCount={archived.length}
          onOpenView={onOpenView}
        />
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        {archived.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            アーカイブしたタスクはありません。サイドバーのタスクのメニューからアーカイブできます。
          </p>
        ) : (
          <ul
            aria-label="アーカイブ済みのタスク"
            className="flex flex-col gap-2"
          >
            {archived.map((task) => (
              <li
                key={task.id}
                data-archived-task={task.id}
                className="flex flex-col gap-1.5 rounded-md border bg-background p-3 text-sm"
              >
                <div className="flex items-start justify-between gap-2">
                  <button
                    type="button"
                    className="min-w-0 text-left font-medium text-primary hover:underline"
                    onClick={() => onOpen(task.id)}
                  >
                    {task.name}
                  </button>
                  <Button
                    size="sm"
                    variant="outline"
                    className="shrink-0"
                    disabled={restoring === task.id}
                    aria-label={`「${task.name}」を復元`}
                    onClick={() => restore(task)}
                  >
                    <ArchiveRestore className="size-4" />
                    復元
                  </Button>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground text-xs">
                  <span
                    className={cn(
                      "rounded-full px-2 py-0.5",
                      TASK_STATUS_CLASSES[task.status],
                    )}
                  >
                    {TASK_STATUS_LABELS[task.status]}
                  </span>
                  <span>
                    環境:{" "}
                    {environments.find((e) => e.id === task.environmentId)
                      ?.name ?? "—"}
                  </span>
                  <span>スレッド {threadCounts.get(task.id) ?? 0} 件</span>
                  <span>アーカイブ: {formatDateTime(task.archivedAt)}</span>
                </div>
                {task.nextAction !== "" && (
                  <p className="whitespace-pre-wrap break-words text-xs">
                    <span className="text-muted-foreground">ゴール: </span>
                    {task.nextAction}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
};
