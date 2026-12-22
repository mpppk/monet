import { useEffect, useState } from "react";
import { cloudThreadDisplayName } from "../../claude/cloud-thread.ts";
import type { TaskDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

type Rows = Awaited<ReturnType<ApiClient["cloudThreads"]["list"]>>;

/** 外部スレッドは通常の会話やAIサマリーに混ぜない。タスクの一覧には別種として出す。 */
export const CloudThreadTaskList = ({
  api,
  task,
  refresh,
  onOpen,
}: {
  api: ApiClient;
  task: TaskDto;
  refresh: number;
  onOpen: (id?: string) => void;
}) => {
  const [rows, setRows] = useState<Rows>([]);
  const [error, setError] = useState("");
  const [loaded, setLoaded] = useState(false);
  const environmentId = task.environmentId;
  const taskId = task.id;
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh after the registration/composer dialog closes.
  useEffect(() => {
    let cancelled = false;
    setRows([]);
    setLoaded(false);
    setError("");
    if (environmentId === null) return;
    void api.cloudThreads
      .list({ environmentId, taskId })
      .then((items) => {
        if (!cancelled) {
          setRows(items);
          setLoaded(true);
        }
      })
      .catch((cause) => {
        if (!cancelled)
          setError(
            cause instanceof Error ? cause.message : "取得に失敗しました。",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [api, environmentId, taskId, refresh]);
  if (environmentId === null) return null;
  return (
    <section
      aria-label="タスクのクラウドスレッド"
      className="flex flex-col gap-2"
    >
      <div className="flex items-center justify-between gap-2">
        <h2 className="font-semibold text-base">クラウドスレッド</h2>
        <Button size="sm" variant="outline" onClick={() => onOpen()}>
          登録・管理
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      {loaded && rows.length === 0 && (
        <p className="text-sm text-muted-foreground">
          登録済みスレッドはありません。
        </p>
      )}
      <ul className="flex flex-col gap-1">
        {rows.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
              onClick={() => onOpen(row.id)}
            >
              <span className="truncate">
                {cloudThreadDisplayName(row, rows)}
              </span>
              <span className="shrink-0 text-muted-foreground text-xs">
                クラウド
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
};
