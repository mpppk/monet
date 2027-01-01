import { useEffect, useRef, useState } from "react";
import type { ApiClient } from "../lib/orpc.ts";
import { formatDateTime } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { VisualizationCard } from "./visualization-card.tsx";

const TABS = [
  { id: "overview", label: "概要" },
  { id: "visualizations", label: "図" },
] as const;
export type TaskTab = (typeof TABS)[number]["id"];

/** タスク画面のタブ。左右の矢印キーでも切り替えられる。 */
export const TaskTabs = ({
  value,
  onChange,
}: {
  value: TaskTab;
  onChange: (tab: TaskTab) => void;
}) => {
  const list = useRef<HTMLDivElement>(null);
  return (
    <div
      ref={list}
      role="tablist"
      aria-label="タスクの表示"
      className="flex gap-1 border-b"
    >
      {TABS.map(({ id, label }, index) => (
        <button
          key={id}
          type="button"
          role="tab"
          id={`task-tab-${id}`}
          aria-selected={value === id}
          aria-controls={value === id ? `task-panel-${id}` : undefined}
          tabIndex={value === id ? 0 : -1}
          className={cn(
            "-mb-px border-b-2 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring",
            value === id
              ? "border-primary font-medium"
              : "border-transparent text-muted-foreground hover:text-foreground",
          )}
          onClick={() => onChange(id)}
          onKeyDown={(event) => {
            const step =
              event.key === "ArrowRight"
                ? 1
                : event.key === "ArrowLeft"
                  ? -1
                  : 0;
            if (step === 0) return;
            event.preventDefault();
            const next = (index + step + TABS.length) % TABS.length;
            const tab = TABS[next];
            if (tab === undefined) return;
            onChange(tab.id);
            list.current
              ?.querySelectorAll<HTMLElement>('[role="tab"]')
              [next]?.focus();
          }}
        >
          {label}
        </button>
      ))}
    </div>
  );
};

type Rows = Awaited<ReturnType<ApiClient["visualization"]["listByTask"]>>;

/** タスクの全スレッドの会話で作った図の一覧。押すと、図を作った回答を開く。 */
export const TaskVisualizations = ({
  api,
  taskId,
  revision,
  onOpen,
}: {
  api: ApiClient;
  taskId: string;
  /** スレッドが変わったら読み直すための印。 */
  revision: string;
  onOpen: (chatId: string, messageId: string) => void;
}) => {
  const [rows, setRows] = useState<Rows>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: スレッドの更新と再試行で読み直す
  useEffect(() => {
    let cancelled = false;
    api.visualization
      .listByTask({ taskId })
      .then((result) => {
        if (cancelled) return;
        setRows(result);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [api, taskId, revision, attempt]);

  return (
    <div className="flex flex-col gap-3">
      {failed && (
        <div
          role="alert"
          className="flex items-center gap-2 text-destructive text-sm"
        >
          図の一覧を取得できませんでした。
          <Button
            size="sm"
            variant="outline"
            onClick={() => setAttempt((current) => current + 1)}
          >
            再試行
          </Button>
        </div>
      )}
      {rows === undefined ? (
        !failed && (
          <p role="status" className="text-muted-foreground text-sm">
            図を読み込み中…
          </p>
        )
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          このタスクのスレッドで作成した図はまだありません。
        </p>
      ) : (
        <ul
          aria-label="タスクの図"
          className="grid grid-cols-1 gap-4 sm:grid-cols-2"
        >
          {rows.map((row) => {
            const thread = row.title === "" ? "新しいスレッド" : row.title;
            const source =
              row.branchTitle === ""
                ? thread
                : `${thread} › ${row.branchTitle}`;
            return (
              <li
                key={`${row.messageId}:${row.toolCallId}`}
                className="relative flex min-w-0 flex-col overflow-hidden rounded-lg border hover:bg-accent"
              >
                {/* 図の中の操作は使わせず、カード全体を 1 つのボタンにする */}
                <div inert className="h-52 overflow-hidden">
                  <VisualizationCard data={row.data} thumbnail />
                </div>
                <div className="flex flex-col gap-0.5 border-t px-3 py-2 text-xs">
                  <span className="truncate" title={source}>
                    {source}
                  </span>
                  <span className="text-muted-foreground">
                    {formatDateTime(row.createdAt)}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label={`図「${row.data.title}」を作成した会話を開く（${source}）`}
                  className="absolute inset-0 rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
                  onClick={() => onOpen(row.chatId, row.messageId)}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
