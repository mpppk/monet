import { NotebookText } from "lucide-react";
import { useEffect, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { formatDateTime } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";

/** 一覧を取り直す間隔。回答からノートを作ったら、開き直さなくても出す（#447）。 */
const POLL_MS = 2_000;

/**
 * タスクのタスク限定ノート（#407）を、タイトル順に取得し続ける（#447）。
 * 取得できなかったときは前の一覧を残す。
 */
export const useTaskNotes = (
  api: ApiClient,
  taskId: string,
): WikiPageDto[] | undefined => {
  const [pages, setPages] = useState<WikiPageDto[]>();
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const load = async () => {
      try {
        const next = await api.wiki.taskPages({ taskId });
        if (!cancelled) {
          setPages((current) =>
            current !== undefined && sameNotes(current, next) ? current : next,
          );
        }
      } catch {
        // 取れなければ前の一覧のまま。次の取得でやり直す
      }
      if (!cancelled) timer = setTimeout(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [api, taskId]);
  return pages;
};

const sameNotes = (a: WikiPageDto[], b: WikiPageDto[]): boolean =>
  a.length === b.length &&
  a.every((page, index) => {
    const other = b[index];
    return (
      other !== undefined &&
      page.id === other.id &&
      String(page.updatedAt) === String(other.updatedAt)
    );
  });

/**
 * タスク概要の「このタスクのノート」（#447）。タスク限定ノートのタイトル・別名・更新日時を一覧にし、
 * 押すと右側のペインで開く。ノートが無ければ欄ごと出さない。
 */
export const TaskNotes = ({
  pages,
  openPageIds,
  onOpen,
}: {
  pages: WikiPageDto[] | undefined;
  /** 右側のペインで開いているノート（一覧で強調する）。 */
  openPageIds: readonly string[];
  onOpen: (pageId: string) => void;
}) => {
  if (pages === undefined || pages.length === 0) return null;
  return (
    <section aria-labelledby="task-notes" className="flex flex-col gap-3">
      <h2
        id="task-notes"
        className="flex items-center gap-2 font-semibold text-base"
      >
        <NotebookText className="size-4" />
        このタスクのノート
      </h2>
      <ul aria-label="このタスクのノート" className="flex flex-col gap-1">
        {pages.map((page) => {
          const opened = openPageIds.includes(page.id);
          return (
            <li key={page.id}>
              <button
                type="button"
                aria-current={opened ? "true" : undefined}
                className={cn(
                  "flex w-full items-start justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                  opened && "bg-accent",
                )}
                onClick={() => onOpen(page.id)}
              >
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{page.title}</span>
                  {page.aliases.length > 0 && (
                    <span className="truncate text-muted-foreground text-xs">
                      別名: {page.aliases.join("、")}
                    </span>
                  )}
                </span>
                <span className="shrink-0 text-muted-foreground text-xs">
                  {formatDateTime(page.updatedAt)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
