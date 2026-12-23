import { Check, Clock, Eye, LoaderCircle, Pencil, Tags } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { WikiPageDto } from "../../router.ts";
import { useNoteModeTarget } from "../lib/note-mode.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { NOTE_MODE_SHORTCUT } from "../lib/shortcut.ts";
import { useColumnDocument } from "./column-window.tsx";
import { NoteEditor } from "./note-editor.tsx";
import { Button } from "./ui/button.tsx";
import {
  VisualizationLibrary,
  type VisualizationScope,
} from "./visualization-resource.tsx";
import type { WikiSelectionActions } from "./wiki-pane.tsx";

export const NoteModes = ({
  editing,
  toggle,
}: {
  editing: boolean;
  toggle: (fromPalette?: boolean) => void;
}) => (
  <fieldset
    ref={useNoteModeTarget({ editing, toggle }, useColumnDocument())}
    aria-label="ノートの表示モード"
    className="inline-flex rounded-md border p-0.5"
  >
    {(
      [
        ["閲覧", Eye, !editing],
        ["編集", Pencil, editing],
      ] as const
    ).map(([name, Icon, selected]) => (
      <Button
        key={name}
        type="button"
        variant={selected ? "secondary" : "ghost"}
        size="icon"
        className="size-7"
        title={`${name}（${NOTE_MODE_SHORTCUT} で切替）`}
        aria-label={name}
        aria-pressed={selected}
        onClick={selected ? undefined : () => toggle()}
      >
        <Icon aria-hidden />
      </Button>
    ))}
  </fieldset>
);

type Draft = { title: string; aliases: string; body: string };

export const ExistingNoteEditor = ({
  api,
  page,
  header,
  onDone,
  compact = false,
  focusBody = false,
  visualizationScope,
  selectionActions,
}: {
  api: ApiClient;
  page: WikiPageDto;
  header: (controls: ReactNode) => ReactNode;
  onDone: (page: WikiPageDto) => void;
  compact?: boolean;
  focusBody?: boolean;
  visualizationScope?: VisualizationScope | undefined;
  selectionActions?: WikiSelectionActions | undefined;
}) => {
  const aliasesId = useId();
  const aliasButton = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<Draft>(() => ({
    title: page.title,
    aliases: page.aliases.join(", "),
    body: page.body,
  }));
  const [editorKey, setEditorKey] = useState(0);
  const [status, setStatus] = useState("保存済み");
  const [error, setError] = useState(false);
  const [conflict, setConflict] = useState(false);
  const pending = useRef<Draft | undefined>(undefined);
  const saved = useRef(page);
  const running = useRef(false);
  const leaving = useRef(false);
  const composing = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  // 同時に書くのは1件だけ。保存中に変わった場合は最新の下書きを続けて送る。
  const flush = async () => {
    clearTimeout(timer.current);
    if (running.current || composing.current) return;
    running.current = true;
    setError(false);
    setConflict(false);
    try {
      while (pending.current && !composing.current) {
        const value = pending.current;
        if (!value.title.trim()) {
          setError(true);
          leaving.current = false;
          return;
        }
        setStatus("保存中…");
        saved.current = await api.wiki.update({
          id: page.id,
          expectedUpdatedAt: new Date(saved.current.updatedAt).getTime(),
          title: value.title,
          aliases: value.aliases
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
          body: value.body,
        });
        if (pending.current === value) pending.current = undefined;
      }
      if (!pending.current) {
        setStatus("保存済み");
        if (leaving.current && mounted.current) onDone(saved.current);
      }
    } catch (cause) {
      setConflict(
        (cause as { code?: string } | undefined)?.code === "CONFLICT",
      );
      clearTimeout(timer.current);
      leaving.current = false;
      setError(true);
    } finally {
      running.current = false;
    }
  };
  const latest = useRef(flush);
  latest.current = flush;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
      if (pending.current && !running.current) void latest.current();
    };
  }, []);
  const schedule = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void latest.current(), 500);
  };
  const change = (patch: Partial<Draft>) => {
    const next = { ...(pending.current ?? draft), ...patch };
    pending.current = next;
    setDraft(next);
    setStatus("未保存");
    setError(false);
    if (!composing.current) schedule();
  };
  // 本文と上部を一緒にスクロールし、上部を動かしても本文のレイアウトは変えない。
  const bar = useRef<HTMLDivElement>(null);
  const scroll = useRef({ last: 0, hidden: 0 });
  const reveal = () => {
    scroll.current.hidden = 0;
    if (bar.current) bar.current.style.transform = "";
  };
  const renderToolbar = (toolbar: ReactNode) => (
    <div
      ref={bar}
      className="sticky top-0 z-10 flex shrink-0 flex-col gap-2 bg-background"
      onFocusCapture={reveal}
    >
      <div className={compact ? "-mx-4" : "contents"}>
        {header(
          <>
            {!compact && (
              <>
                <Button
                  ref={aliasButton}
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-7"
                  title="別名を編集"
                  aria-label="別名を編集"
                  popoverTarget={aliasesId}
                >
                  <Tags aria-hidden />
                </Button>
                <div
                  id={aliasesId}
                  popover="auto"
                  className="fixed inset-auto m-0 w-72 max-w-[95vw] rounded-md border bg-background p-2 text-foreground shadow-md"
                  onBeforeToggle={(event) => {
                    const rect = aliasButton.current?.getBoundingClientRect();
                    if (!rect || event.newState !== "open") return;
                    const style = event.currentTarget.style;
                    style.top = `${rect.bottom + 4}px`;
                    style.right = `${Math.min(window.innerWidth - rect.right, Math.max(0, window.innerWidth - 300))}px`;
                  }}
                  onToggle={(event) => {
                    if (event.newState === "open")
                      event.currentTarget.querySelector("input")?.focus();
                  }}
                >
                  <label className="grid gap-1 text-sm">
                    別名（カンマ区切り）
                    <input
                      className="min-w-0 rounded-md border px-3 py-2"
                      value={draft.aliases}
                      onChange={(e) => change({ aliases: e.target.value })}
                    />
                  </label>
                </div>
              </>
            )}
            <NoteModes
              editing
              toggle={() => {
                leaving.current = true;
                void flush();
              }}
            />
            {error ? (
              <span role="alert" className="text-destructive text-xs">
                {conflict
                  ? "ノートが別の場所で更新されました。下書きをコピーして、最新版に反映してください。"
                  : draft.title.trim()
                    ? "保存できませんでした。"
                    : "タイトルを入力してください。"}
                {conflict ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void api.wiki
                        .get({ id: page.id })
                        .then((current) => {
                          pending.current = undefined;
                          onDone(current);
                        })
                        .catch(() => setError(true));
                    }}
                  >
                    下書きを破棄して最新版を開く
                  </Button>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void flush()}
                  >
                    再試行
                  </Button>
                )}
              </span>
            ) : (
              <span
                role="status"
                title={status}
                aria-label={status}
                className="inline-flex size-4 shrink-0 text-muted-foreground"
              >
                {status === "保存済み" ? (
                  <Check className="size-4" aria-hidden />
                ) : status === "未保存" ? (
                  <Clock className="size-4" aria-hidden />
                ) : (
                  <LoaderCircle className="size-4 animate-spin" aria-hidden />
                )}
              </span>
            )}
          </>,
        )}
      </div>
      {compact ? (
        <h2 className="truncate font-bold text-xl">{page.title}</h2>
      ) : (
        <input
          className="rounded-md border px-3 py-2 font-semibold text-lg"
          aria-label="ノートのタイトル"
          maxLength={200}
          value={draft.title}
          onChange={(e) => change({ title: e.target.value })}
        />
      )}
      {toolbar}
    </div>
  );
  return (
    <div
      data-note-scroll=""
      className={`flex h-full min-h-0 flex-col overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] ${compact ? "px-4" : ""}`}
      onScroll={(event) => {
        const node = bar.current;
        if (!node) return;
        const scroller = event.currentTarget;
        const top = Math.max(
          0,
          Math.min(
            scroller.scrollTop,
            scroller.scrollHeight - scroller.clientHeight,
          ),
        );
        const state = scroll.current;
        if (top === 0) {
          state.last = 0;
          reveal();
          return;
        }
        const delta = top - state.last;
        // トラックパッドの小さな逆方向の揺れで上部全体が戻らないようにする。
        if (delta < 0 && delta > -8) return;
        state.last = top;
        state.hidden =
          delta < 0
            ? 0
            : Math.min(node.offsetHeight, top, state.hidden + delta);
        node.style.transform = `translateY(-${state.hidden}px)`;
      }}
      onCompositionStart={() => {
        composing.current = true;
        clearTimeout(timer.current);
      }}
      onCompositionEnd={() => {
        composing.current = false;
        schedule();
      }}
    >
      {visualizationScope && (
        <VisualizationLibrary
          scope={visualizationScope}
          onInsert={(text) => {
            change({ body: [draft.body, text].filter(Boolean).join("\n\n") });
            setEditorKey((n) => n + 1);
          }}
        />
      )}
      <NoteEditor
        key={editorKey}
        visualizationScope={visualizationScope}
        renderToolbar={renderToolbar}
        value={draft.body}
        onChange={(body) => change({ body })}
        autoFocus={compact || focusBody}
        quoteActions={
          selectionActions?.onAsk === undefined
            ? undefined
            : {
                pageId: page.id,
                choices: selectionActions.continueChoices,
                // エディタの位置は閲覧時のレンダリング済み本文の位置とは一致しない。
                onAsk: (text, chatId) =>
                  selectionActions.onAsk?.(
                    {
                      text,
                      sourcePage: { id: page.id, title: draft.title },
                    },
                    chatId,
                  ),
              }
        }
      />
    </div>
  );
};
