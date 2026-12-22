import { useEffect, useRef, useState } from "react";
import type { NoteBacklink } from "../../wiki/backlinks.tsx";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";

export type NoteReadScope = {
  api: ApiClient;
  taskId: string | null;
  sourceChatId?: string | undefined;
  environmentWiki?: boolean | undefined;
};

export const NoteBacklinks = ({
  pageId,
  pageRevision,
  scope,
  revision,
  pagesRevision,
  onOpen,
}: {
  pageId: string;
  pageRevision: Date;
  scope: NoteReadScope;
  revision: unknown;
  pagesRevision: unknown;
  onOpen: (page: NoteBacklink) => void;
}) => {
  const { api, taskId, sourceChatId, environmentWiki } = scope;
  const key = JSON.stringify([pageId, taskId, sourceChatId, environmentWiki]);
  const scopeRef = useRef(key);
  scopeRef.current = key;
  const request = useRef(0);
  const [state, setState] = useState<{
    key: string;
    rows?: NoteBacklink[];
    failed?: boolean;
  }>();
  const [reload, setReload] = useState(0);
  const [expandedKey, setExpandedKey] = useState<string>();
  const modified = String(pageRevision);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ノート本文・一覧の更新や再試行に合わせて読み直す
  useEffect(() => {
    let active = true;
    const load = async () => {
      const sequence = ++request.current;
      try {
        const rows = await api.wiki.backlinks({
          pageId,
          taskId,
          sourceChatId,
          environmentWiki,
        });
        if (
          active &&
          scopeRef.current === key &&
          request.current === sequence
        ) {
          setState({ key, rows });
        }
      } catch {
        if (
          active &&
          scopeRef.current === key &&
          request.current === sequence
        ) {
          setState({ key, failed: true });
        }
      }
    };
    void load();
    // 同じ画面にいる間の別ウィンドウ・AI からの編集にも追従する。
    const timer = setInterval(() => void load(), 10_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [
    api,
    pageId,
    taskId,
    sourceChatId,
    environmentWiki,
    key,
    modified,
    revision,
    pagesRevision,
    reload,
  ]);
  const current = state?.key === key ? state : undefined;
  const rows = current?.rows;
  return (
    <section aria-label="バックリンク" className="min-w-0 border-t pt-3">
      <details
        key={key}
        onToggle={(event) =>
          setExpandedKey(event.currentTarget.open ? key : undefined)
        }
      >
        <summary className="cursor-pointer font-medium text-sm">
          バックリンク{rows === undefined ? "" : `（${rows.length}件）`}
        </summary>
        {expandedKey !== key ? null : current?.failed ? (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <p role="alert" className="text-muted-foreground text-sm">
              バックリンクを読み込めませんでした。
            </p>
            <Button
              size="sm"
              variant="outline"
              onClick={() => setReload((value) => value + 1)}
            >
              再読み込み
            </Button>
          </div>
        ) : rows === undefined ? (
          <p role="status" className="mt-2 text-muted-foreground text-sm">
            読み込み中…
          </p>
        ) : rows.length === 0 ? (
          <p className="mt-2 text-muted-foreground text-sm">
            このノートへのバックリンクはありません。
          </p>
        ) : (
          <ul className="mt-2 flex flex-col gap-3">
            {rows.map((row) => {
              const [first, ...rest] = row.excerpts;
              const renderExcerpt = (
                excerpt: NoteBacklink["excerpts"][number],
              ) => (
                <p className="break-words text-muted-foreground text-xs">
                  {excerpt.before}
                  <mark className="rounded-sm bg-accent font-medium text-foreground">
                    {excerpt.text}
                  </mark>
                  {excerpt.after}
                </p>
              );
              return (
                <li
                  key={row.pageId}
                  className="flex min-w-0 flex-col gap-1 rounded-md border p-2"
                >
                  <div className="flex min-w-0 items-baseline gap-2">
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left font-medium text-primary text-sm underline-offset-2 hover:underline"
                      onClick={() => onOpen(row)}
                    >
                      {row.title}
                    </button>
                    <span className="shrink-0 text-muted-foreground text-xs">
                      {row.count}箇所
                    </span>
                  </div>
                  {first !== undefined && renderExcerpt(first)}
                  {rest.length > 0 && (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-muted-foreground">
                        他{row.count - 1}箇所
                      </summary>
                      <ul className="mt-1 flex flex-col gap-1">
                        {rest.map((excerpt, index) => (
                          // biome-ignore lint/suspicious/noArrayIndexKey: 同じ抜粋が複数箇所にある
                          <li key={index}>{renderExcerpt(excerpt)}</li>
                        ))}
                      </ul>
                      {row.count > row.excerpts.length && (
                        <p className="mt-1 text-muted-foreground">
                          一部の抜粋を表示しています。
                        </p>
                      )}
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </details>
    </section>
  );
};
