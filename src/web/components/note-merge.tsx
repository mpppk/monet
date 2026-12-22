import { GitMerge } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import { normalizeTerm } from "../../wiki/terms.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";

type Preview = Awaited<ReturnType<ApiClient["wiki"]["mergePreview"]>>;
const failureText = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "処理できませんでした。再試行してください。";
const versionsOf = (plan: Preview) => ({
  sourceId: plan.source.id,
  targetId: plan.target.id,
  sourceUpdatedAt: new Date(plan.source.updatedAt).getTime(),
  targetUpdatedAt: new Date(plan.target.updatedAt).getTime(),
});

export const NoteMergeButton = ({
  api,
  page,
  onMerged,
}: {
  api: ApiClient;
  page: WikiPageDto;
  onMerged: (page: WikiPageDto) => void | Promise<void>;
}) => {
  const [open, setOpen] = useState(false);
  const [candidates, setCandidates] = useState<WikiPageDto[]>();
  const [query, setQuery] = useState("");
  const [plan, setPlan] = useState<Preview>();
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const generation = useRef(0);
  const close = () => {
    if (busy) return;
    generation.current++;
    setOpen(false);
    setPlan(undefined);
    setError(undefined);
    setQuery("");
    setCandidates(undefined);
  };
  const start = async () => {
    if (busy) return;
    setOpen(true);
    setBusy(true);
    setError(undefined);
    const token = ++generation.current;
    try {
      const rows = await api.wiki.mergeCandidates({ sourceId: page.id });
      if (generation.current === token) setCandidates(rows);
    } catch (error) {
      if (generation.current === token) setError(failureText(error));
    } finally {
      if (generation.current === token) setBusy(false);
    }
  };
  const select = async (targetId: string) => {
    setBusy(true);
    setError(undefined);
    const token = ++generation.current;
    try {
      const loaded = await api.wiki.mergePreview({
        sourceId: page.id,
        targetId,
      });
      if (generation.current !== token) return;
      setPlan(loaded);
      setBody(loaded.body);
    } catch (error) {
      if (generation.current === token) setError(failureText(error));
    } finally {
      if (generation.current === token) setBusy(false);
    }
  };
  const suggest = async () => {
    if (!plan || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      const result = await api.wiki.suggestMerge(versionsOf(plan));
      setBody(result.body);
    } catch (error) {
      setError(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    if (!plan || busy || plan.conflicts.length > 0) return;
    setBusy(true);
    setError(undefined);
    try {
      const merged = await api.wiki.merge({ ...versionsOf(plan), body });
      setOpen(false);
      setPlan(undefined);
      setCandidates(undefined);
      setQuery("");
      // 保存済みの操作を重複して実行しない。
      await onMerged(merged);
    } catch (error) {
      setError(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  const found = (candidates ?? []).filter((note) =>
    [note.title, ...note.aliases].some((name) =>
      normalizeTerm(name).includes(normalizeTerm(query)),
    ),
  );
  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        aria-label="別のノートにマージ"
        title="別のノートにマージ"
        onClick={() => void start()}
      >
        <GitMerge className="size-3.5" />
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next) close();
        }}
        title="別のノートにマージ"
        description={
          plan
            ? `「${plan.source.title}」を「${plan.target.title}」にマージします。マージ元は一覧から消えますが、元の本文と履歴は保持します。`
            : `「${page.title}」のマージ先を同じ所属範囲から選んでください。`
        }
        className="max-w-2xl"
      >
        {error !== undefined && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
        {plan === undefined ? (
          <>
            <input
              aria-label="マージ先を検索"
              placeholder="タイトル・別名"
              className="rounded-md border bg-background px-3 py-2"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            {busy && <p role="status">読み込み中…</p>}
            {!busy && candidates !== undefined && found.length === 0 && (
              <p className="text-muted-foreground text-sm">
                一致するマージ先ノートがありません。
              </p>
            )}
            <ul className="max-h-64 overflow-y-auto">
              {found.map((candidate) => (
                <li key={candidate.id}>
                  <button
                    type="button"
                    disabled={busy}
                    className="w-full rounded px-3 py-2 text-left hover:bg-accent"
                    onClick={() => void select(candidate.id)}
                  >
                    {candidate.title}{" "}
                    {candidate.aliases.length > 0 && (
                      <span className="text-muted-foreground text-xs">
                        （{candidate.aliases.join("、")}）
                      </span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <p className="text-sm">
              統合後の別名：{plan.aliases.join("、") || "なし"}
            </p>
            {plan.conflicts.length > 0 && (
              <p role="alert" className="text-sm text-destructive">
                別名がほかのノートと競合しています：
                {plan.conflicts
                  .map((entry) => `${entry.name}（${entry.title}）`)
                  .join("、")}
                。競合を解消してからマージしてください。
              </p>
            )}
            {plan.graphCount > 0 && (
              <p className="text-sm text-muted-foreground">
                マージ元を参照する関係図が{plan.graphCount}
                件あります。根拠は元のノートのまま保持され、確認はできますが同期はできません。
              </p>
            )}
            <div className="flex items-center justify-between">
              <label htmlFor="note-merge-body" className="text-sm font-medium">
                統合後の本文（Markdown）
              </label>
              {plan.canSuggest && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void suggest()}
                >
                  AIで整理案を作る
                </Button>
              )}
            </div>
            <textarea
              id="note-merge-body"
              className="min-h-48 w-full rounded-md border bg-background p-3 text-sm"
              value={body}
              disabled={busy}
              onChange={(event) => setBody(event.target.value)}
            />
            {body.length > 100_000 && (
              <p role="alert" className="text-destructive">
                本文を10万文字以内にしてください。
              </p>
            )}
          </>
        )}
        <DialogFooter>
          {plan && (
            <Button
              variant="outline"
              disabled={busy}
              onClick={() => {
                setPlan(undefined);
                setError(undefined);
              }}
            >
              選び直す
            </Button>
          )}
          <Button variant="outline" disabled={busy} onClick={close}>
            キャンセル
          </Button>
          {plan && (
            <Button
              disabled={
                busy || plan.conflicts.length > 0 || body.length > 100_000
              }
              onClick={() => void commit()}
            >
              マージ
            </Button>
          )}
        </DialogFooter>
      </Dialog>
    </>
  );
};

type MergeSources = Awaited<ReturnType<ApiClient["wiki"]["mergedSources"]>>;
type UndoState = Awaited<ReturnType<ApiClient["wiki"]["pageUndoState"]>>;
const SourceHistory = ({
  api,
  pageId,
  sourceId,
}: {
  api: ApiClient;
  pageId: string;
  sourceId: string;
}) => {
  const [rows, setRows] =
    useState<Awaited<ReturnType<ApiClient["wiki"]["mergedSourceHistory"]>>>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let active = true;
    void api.wiki
      .mergedSourceHistory({ pageId, sourceId })
      .then((rows) => {
        if (active) setRows(rows);
      })
      .catch((error) => {
        if (active) setError(failureText(error));
      });
    return () => {
      active = false;
    };
  }, [api, pageId, sourceId]);
  if (error) return <p role="alert">{error}</p>;
  if (!rows) return <p role="status">読み込み中…</p>;
  return (
    <ul className="space-y-2">
      {rows.map((row) => (
        <li key={row.seq}>
          <details>
            <summary>
              {new Date(row.createdAt).toLocaleString("ja-JP")} {row.title}
            </summary>
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap bg-muted p-2">
              {row.body}
            </pre>
          </details>
        </li>
      ))}
    </ul>
  );
};
export const MergedNoteSources = ({
  api,
  page,
  onChanged,
  renderHistory,
}: {
  api: ApiClient;
  page: WikiPageDto;
  onChanged: () => void;
  renderHistory?: (id: string) => ReactNode;
}) => {
  const [open, setOpen] = useState(false);
  const [sources, setSources] = useState<MergeSources>();
  const [historyId, setHistoryId] = useState<string>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [undo, setUndo] = useState<UndoState>();
  const [rev, setRev] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: update after changes even if page ID stays the same.
  useEffect(() => {
    let active = true;
    setUndo(undefined);
    void api.wiki
      .pageUndoState({ pageId: page.id })
      .then((state) => {
        if (active) setUndo(state);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [api, page.id, page.updatedAt, rev]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 再読み込みと版更新でマージ元を取り直す
  useEffect(() => {
    if (!open) return;
    let active = true;
    setSources(undefined);
    void api.wiki
      .mergedSources({ pageId: page.id })
      .then((rows) => {
        if (active) setSources(rows);
      })
      .catch((error) => {
        if (active) setError(failureText(error));
      });
    return () => {
      active = false;
    };
  }, [api, page.id, page.updatedAt, open, rev]);
  const isMerge = (batch: UndoState["undo"] | undefined) =>
    batch?.pages.some((p) => p.mergedIntoPageId === page.id) === true;
  const change = async (redo: boolean) => {
    const batch = redo ? undo?.redo : undo?.undo;
    if (!batch || busy || !isMerge(batch)) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.wiki.pageUndo({
        pageId: page.id,
        batchId: batch.batchId,
        redo,
      });
      setRev((n) => n + 1);
      onChanged();
    } catch (error) {
      setError(failureText(error));
    } finally {
      setBusy(false);
    }
  };
  if (!page.redirectedPageIds?.length && !isMerge(undo?.redo)) return null;
  return (
    <section className="rounded-md border p-3 text-sm">
      {page.redirectedPageIds?.length ? (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          マージ元のノート（{page.redirectedPageIds.length}件）
        </Button>
      ) : null}
      {isMerge(undo?.undo) && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void change(false)}
        >
          マージを元に戻す
        </Button>
      )}
      {isMerge(undo?.redo) && (
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => void change(true)}
        >
          マージをやり直す
        </Button>
      )}
      {error !== undefined && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {open &&
        (sources === undefined ? (
          <p role="status">読み込み中…</p>
        ) : (
          <ul className="space-y-2">
            {sources.map((source) => (
              <li key={source.id}>
                <details>
                  <summary className="cursor-pointer">{source.title}</summary>
                  <p className="text-muted-foreground text-xs">
                    {source.aliases.join("、")}
                  </p>
                  {source.sourceChatId !== null && (
                    <a
                      className="text-primary underline"
                      href={`/c/${source.sourceChatId}`}
                    >
                      元の会話を開く
                    </a>
                  )}
                  <pre className="max-h-64 overflow-auto whitespace-pre-wrap rounded bg-muted p-2">
                    {source.body}
                  </pre>
                  {
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        setHistoryId(
                          historyId === source.id ? undefined : source.id,
                        )
                      }
                    >
                      元の変更履歴
                    </Button>
                  }
                  {historyId === source.id &&
                    (renderHistory?.(source.id) ?? (
                      <SourceHistory
                        api={api}
                        pageId={page.id}
                        sourceId={source.id}
                      />
                    ))}
                </details>
              </li>
            ))}
          </ul>
        ))}
    </section>
  );
};
