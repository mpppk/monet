import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  ArrowLeft,
  FilePlus,
  History,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  Search,
  Star,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { NoteRefData, WikiPageQuote } from "../../chat/quote.ts";
import type { ChatDto, WikiPageDto, WikiVersionDto } from "../../router.ts";
import { searchPages } from "../../wiki/match.ts";
import { useColumnData } from "../lib/column-memory.ts";
import { originColorOf } from "../lib/column-origin.ts";
import { MAIN_COLUMN, useColumns } from "../lib/columns.ts";
import {
  appendQuotePairDraft,
  wikiQuoteDraftTarget,
} from "../lib/composer-drafts.ts";
import {
  type ConversationContextFor,
  type NoteColumnSource,
  scopedNoteQuestion,
} from "../lib/conversation-context.ts";
import type { ChatGroup } from "../lib/groups.ts";
import type { NoteGraphColumn } from "../lib/note-path-graph.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForWiki } from "../lib/route.ts";
import { MIN_SIDE_PANEL_WIDTH } from "../lib/side-panel-width.ts";
import { useSideQuoteNavigation } from "../lib/side-quote-navigation.ts";
import {
  type SetSideChatMarks,
  useSideChatMarks,
} from "../lib/use-report-side-chats.ts";
import { useScrollPosition } from "../lib/use-scroll-position.ts";
import { cn } from "../lib/utils.ts";
import {
  openedWikiChatId,
  useWikiConversations,
  wikiChatIdentity,
  wikiContinueChoices,
  wikiConversationFromGroups,
  wikiConversationTitle,
  wikiHistoryChoices,
} from "../lib/wiki-conversations.ts";
import {
  isWikiNoteListVisible,
  loadWikiNoteListOpen,
  saveWikiNoteListOpen,
} from "../lib/wiki-note-list.ts";
import { AskNoteMenu } from "./ask-note-menu.tsx";
import type {
  ChatViewProps,
  NoteAskRequest,
  WikiPaneOpenSource,
} from "./chat-view.tsx";
import { SideChat } from "./chat-workspace.tsx";
import { ColumnStack } from "./column-stack.tsx";
import {
  NotePopoutButton,
  useColumnWindowScope,
  useDetachedColumns,
  useRevealNoteQuestion,
} from "./column-window.tsx";
import { ExistingNoteEditor, NoteModes } from "./existing-note-editor.tsx";
import { NewNoteForm } from "./new-note-form.tsx";
import { NoteGraph } from "./note-graph.tsx";
import { MergedNoteSources, NoteMergeButton } from "./note-merge.tsx";
import { NoteRelationGraph } from "./note-relation-graph.tsx";
import { PageQaList } from "./page-qa-list.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";
import { WikiHistoryPanel, WikiHistoryToolbar } from "./wiki-history.tsx";
import {
  WikiOverviewButton,
  type WikiReferencingTask,
} from "./wiki-overview.tsx";
import {
  type WikiNoteTerms,
  WikiPageContent,
  WikiPane,
  type WikiSelectionActions,
} from "./wiki-pane.tsx";

/** ノートの右に開くカラム（#248）。 */
type WikiColumn =
  | {
      kind: "chat";
      pageId: string;
      chatId?: string | undefined;
      environmentWiki?: boolean | undefined;
      originChatId?: string | undefined;
    }
  | {
      kind: "page";
      pageId: string;
      /** 閉じたときにフォーカスを戻す要素（開いた用語）。 */
      returnFocus: HTMLElement | null;
    };

/** Wiki のページ一覧（検索つき）。Wiki 画面の左に出す。 */
const WikiPageList = ({
  api,
  pages,
  loadError,
  pageId,
  showWikiKind = false,
  onNavigate,
}: {
  api: ApiClient;
  /** undefined は読み込み中。 */
  pages: WikiPageDto[] | undefined;
  loadError: string | undefined;
  /** 開いているページ。 */
  pageId: string | undefined;
  /** 両方の Wiki を併用しているとき、各ノートの所属 Wiki を示す（#550）。 */
  showWikiKind?: boolean | undefined;
  onNavigate: (pageId: string) => void;
}) => {
  const [query, setQuery] = useState("");
  const [favoriteIds, setFavoriteIds] = useState<string[]>();
  const [saving, setSaving] = useState(false);
  const [favoriteError, setFavoriteError] = useState(false);
  useEffect(() => {
    let active = true;
    api.preferences.favoriteNoteIds().then(
      (ids) => {
        if (active) setFavoriteIds(ids);
      },
      () => {
        if (active) setFavoriteError(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api]);
  const favorites = new Set(favoriteIds);
  for (const page of pages ?? []) {
    if (page.redirectedPageIds?.some((id) => favorites.has(id)))
      favorites.add(page.id);
  }
  const results = pages === undefined ? [] : searchPages(pages, query);
  const found = [
    ...results.filter((page) => favorites.has(page.id)),
    ...results.filter((page) => !favorites.has(page.id)),
  ];
  const toggleFavorite = async (id: string) => {
    if (saving || favoriteIds === undefined) return;
    setSaving(true);
    setFavoriteError(false);
    try {
      setFavoriteIds(
        await api.preferences.setNoteFavorite({
          id,
          favorite: !favorites.has(id),
        }),
      );
    } catch {
      setFavoriteError(true);
    } finally {
      setSaving(false);
    }
  };
  const message =
    loadError ??
    (pages === undefined
      ? "読み込み中…"
      : pages.length === 0
        ? "まだノートがありません。「新しいノート」から作れます。"
        : found.length === 0
          ? "一致するノートはありません。"
          : undefined);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-3 pb-2">
        <label className="flex items-center gap-2 rounded-md border bg-background px-2 py-1">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            aria-label="Wiki を検索"
            placeholder="タイトル・別名・本文で絞り込む"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
      </div>
      {favoriteError && (
        <p role="alert" className="px-3 pb-1 text-destructive text-xs">
          お気に入りを読み込み・保存できませんでした。
          <button
            type="button"
            className="ml-1 underline"
            onClick={() => {
              api.preferences.favoriteNoteIds().then(
                (ids) => {
                  setFavoriteIds(ids);
                  setFavoriteError(false);
                },
                () => setFavoriteError(true),
              );
            }}
          >
            再読み込み
          </button>
        </p>
      )}
      <nav className="flex-1 overflow-y-auto px-2 pb-2" aria-label="ノート一覧">
        {message !== undefined ? (
          <p
            className={cn(
              "px-2 py-4 text-sm",
              loadError === undefined
                ? "text-muted-foreground"
                : "text-destructive",
            )}
            role={loadError === undefined ? undefined : "alert"}
          >
            {message}
          </p>
        ) : (
          <ul aria-label="ノート" className="flex flex-col gap-0.5">
            {found.map((p) => (
              <li
                key={p.id}
                data-note-favorite={favorites.has(p.id)}
                className="group flex items-start gap-0.5"
              >
                <button
                  type="button"
                  className={cn(
                    "flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                    p.id === pageId && "bg-accent font-medium",
                  )}
                  aria-current={p.id === pageId ? "page" : undefined}
                  onClick={() => onNavigate(p.id)}
                >
                  <span className="flex w-full items-center gap-1.5">
                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                    {showWikiKind && p.wikiKind !== undefined && (
                      <span className="shrink-0 rounded bg-muted px-1 py-0.5 font-normal text-[10px] text-muted-foreground">
                        {p.wikiKind === "task"
                          ? "タスク限定 Wiki"
                          : "環境の Wiki"}
                      </span>
                    )}
                  </span>
                  {p.aliases.length > 0 && (
                    <span className="w-full truncate font-normal text-muted-foreground text-xs">
                      別名: {p.aliases.join("、")}
                    </span>
                  )}
                </button>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className={cn(
                    "size-7 shrink-0 self-center",
                    favorites.has(p.id)
                      ? "text-amber-500"
                      : "text-muted-foreground [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100",
                  )}
                  aria-label={
                    favorites.has(p.id)
                      ? "お気に入りを解除"
                      : "お気に入りに登録"
                  }
                  title={
                    favorites.has(p.id)
                      ? "お気に入りを解除"
                      : "お気に入りに登録"
                  }
                  aria-pressed={favorites.has(p.id)}
                  disabled={favoriteIds === undefined || saving}
                  onClick={() => void toggleFavorite(p.id)}
                >
                  <Star
                    aria-hidden
                    className={favorites.has(p.id) ? "fill-current" : undefined}
                  />
                </Button>
              </li>
            ))}
          </ul>
        )}
      </nav>
    </div>
  );
};

/** タスクの Wiki（ページの一覧・検索・閲覧・作成・編集・削除）。 */
/** ノートの一覧の幅（w-60）。 */
const WIKI_PAGE_LIST_WIDTH = 240;

/** 環境の Wiki とタスク限定 Wiki を併用しているときの切り替え設定（#550）。 */
export type DualWikiSwitcher = {
  active: "environment" | "task";
  hasEnvironmentWiki: boolean;
  onSwitch: (target: "environment" | "task") => void;
};

export const WikiView = ({
  onGraphPageChange,
  graphSlot,
  graphOpen,
  graphGroups,
  onOpenGraph,
  onOpenGraphConversation,
  onOpenGraphNote,
  api,
  pages,
  loadError,
  refresh,
  taskId,
  wikiId,
  environmentWiki = false,
  dualWiki,
  taskName,
  wikiName,
  referencingTasks,
  autoTerms,
  headerActions,
  onOpenTask,
  pageId,
  models,
  chatRequest,
  onChatChange,
  hasPageChat,
  onChatActivity,
  taskContextFor,
  onChangeTask,
  liveChatById,
  onConversationChange,
  onSideChatMarksChange,
  relatedLinkPatterns,
  onNavigate,
  onOpenChat,
  returnTo,
  noteSource,
  onReturn,
  onAskInSourceChat,
  onOpenAnswer,
}: {
  /** ページの一覧（サイドバーと共有する）。undefined は読み込み中。 */
  pages: WikiPageDto[] | undefined;
  loadError: string | undefined;
  /** ページを変えたあとに一覧を読み直す。 */
  refresh: () => Promise<void>;
  api: ApiClient;
  taskId: string;
  wikiId?: string | null | undefined;
  environmentWiki?: boolean | undefined;
  /** 両方の Wiki を併用しているときの切り替え操作（#550）。 */
  dualWiki?: DualWikiSwitcher | undefined;
  taskName: string;
  /** Wiki の名前（無ければタスク名を使う）。 */
  wikiName?: string | undefined;
  /** この Wiki を参照しているタスク（開いているタスクを含む）。 */
  referencingTasks: readonly WikiReferencingTask[];
  /** 回答からの用語ページの自動作成が有効か。 */
  autoTerms: boolean;
  /** 画面上部のヘッダーの右側。Wiki の概要と操作ボタンをここに出す（#213）。 */
  headerActions: HTMLElement | null;
  /** タスクを開く（Wiki の概要の、参照しているタスクから）。 */
  onOpenTask: (taskId: string) => void;
  /** 自動作成の元になった会話を開く。 */
  onOpenChat: (chatId: string) => void;
  /** 回答から開いたときの戻り先（回答のある会話のパス）。 */
  returnTo?: string | undefined;
  /** チャットから「Wiki で開く」で遷移してきたときの元の会話・回答（#557）。 */
  noteSource?: WikiPaneOpenSource | undefined;
  onReturn: (path: string) => void;
  /** 元の会話へ移動して「追加」「分岐」の入力欄を開く（#557）。 */
  onAskInSourceChat?: ((request: NoteAskRequest) => void) | undefined;
  /** 開いているページ。undefined なら一覧。 */
  pageId: string | undefined;
  models: ModelInfo[];
  /** サイドバーでスレッドを選ぶたびに届く。 */
  chatRequest: { chatId: string } | undefined;
  onChatChange: (id: string | undefined) => void;
  hasPageChat: boolean;
  onChatActivity: () => void;
  taskContextFor?: ConversationContextFor | undefined;
  onChangeTask?: ChatViewProps["onChangeTask"];
  liveChatById?: ((id: string | undefined) => ChatDto | undefined) | undefined;
  onConversationChange?: ((chat: ChatDto) => void) | undefined;
  /** サイドチャットで開いている会話が変わったとき（左ペインの印。#1246）。 */
  onSideChatMarksChange?: SetSideChatMarks | undefined;
  relatedLinkPatterns?: readonly string[] | undefined;
  onNavigate: (
    pageId: string | undefined,
    environmentWiki?: boolean,
    source?: WikiPaneOpenSource,
  ) => void;
  /** 変更履歴の Claude の版から、元の会話・回答を開く（#166）。 */
  onGraphPageChange?: (page: WikiPageDto | undefined) => void;
  graphSlot?: HTMLElement | null | undefined;
  graphOpen?: boolean | undefined;
  graphGroups: readonly ChatGroup[];
  onOpenGraph: () => void;
  onOpenGraphConversation: (chatId: string, messageId?: string) => void;
  onOpenGraphNote: (id: string, environmentWiki: boolean) => void;
  onOpenAnswer?: (chatId: string, messageId?: string) => void;
}) => {
  const sideQuoteNavigation = useSideQuoteNavigation();
  const focusBody = useRef(false);
  const { active: activeWorkspace } = useColumnWindowScope();
  const detached = useDetachedColumns();
  const revealNoteQuestion = useRevealNoteQuestion();
  const [windowHeader, setWindowHeader] = useState<HTMLDivElement | null>(null);
  const mainDetached = detached?.has(MAIN_COLUMN) === true;
  const [mode, setMode] = useState<"view" | "new" | "edit">("view");
  const [deleting, setDeleting] = useState(false);
  const [graphSelection, setGraphSelection] = useState<{
    pageId: string;
    excerpt: string;
  }>();

  /** ノートを開いているとき、左側のノート一覧を展開しているか（既定は折りたたみ。#845）。 */
  const [noteListOpen, setNoteListOpen] = useState(() =>
    loadWikiNoteListOpen(),
  );
  const setAndSaveNoteListOpen = useCallback((open: boolean) => {
    setNoteListOpen(open);
    saveWikiNoteListOpen(open);
  }, []);
  const canCollapseNoteList = pageId !== undefined;
  const noteListVisible = isWikiNoteListVisible(pageId, noteListOpen);
  /**
   * 本文から選んで、次の質問に添える引用（引用元のノート ID ごと）。右側のペインで開いた
   * 別のノートからも引用して質問できる（#556）。
   */
  const workspace = `wiki:${taskId}:${wikiId ?? ""}:${pageId ?? ""}`;
  const [quotes, setQuotes] = useColumnData<WikiPageQuote>(workspace, "quotes");
  const setQuote = (id: string, quote: WikiPageQuote | undefined) =>
    setQuotes((current) =>
      current[id] === quote ? current : { ...current, [id]: quote },
    );
  const askButton = useRef<HTMLButtonElement>(null);
  /**
   * ノートの右に開くカラム（#248）。このノートについてのサイドチャットと、用語から開いたノート。
   * 開いた元のカラムのすぐ右に開き、それより右は別の経路として隠す（#254）。
   * 今の経路で開いているノート（ノート ID）なら、そのカラムに移る。
   */
  const stack = useColumns<WikiColumn>(
    workspace,
    pageId === undefined ? [] : [`page:${pageId}`],
    true,
  );
  const { open: openColumn, close: closeColumn } = stack;
  const [graphPreviewSlot, setGraphPreviewSlot] =
    useState<HTMLDivElement | null>(null);
  const [graphColumn, setGraphColumn] = useState<{
    workspace: string;
    key: string;
  }>();
  const activateGraphColumn = (key: string) => {
    setGraphColumn((current) =>
      current?.workspace === workspace && current.key === key
        ? current
        : { workspace, key },
    );
  };
  const reveal = stack.reveal;
  // Graph follows revealed columns and direct focus without moving the note itself.
  useEffect(() => {
    if (reveal !== undefined) setGraphColumn({ workspace, key: reveal.key });
  }, [reveal, workspace]);
  type SideNoteSource = NoteColumnSource;
  const [paneSources, setPaneSources] = useColumnData<SideNoteSource>(
    workspace,
    "sources",
  );
  const [sideNoteAsks, setSideNoteAsks] = useState<
    Readonly<Record<string, NoteAskRequest | undefined>>
  >({});
  /** 用語のノートを、from のカラム（メインなら MAIN_COLUMN）のすぐ右に開く。 */
  const openTermPane = useCallback(
    (termPageId: string, from: string, source?: SideNoteSource) => {
      const active = document.activeElement;
      const key = openColumn(
        [`page:${termPageId}`],
        {
          kind: "page",
          pageId: termPageId,
          returnFocus:
            active instanceof HTMLElement && active !== document.body
              ? active
              : null,
        },
        from,
      );
      const actualSource =
        source ??
        (from === MAIN_COLUMN && noteSource !== undefined
          ? { columnKey: MAIN_COLUMN, ...noteSource }
          : undefined);
      if (actualSource !== undefined) {
        setPaneSources((current) => ({ ...current, [key]: actualSource }));
      }
    },
    [openColumn, setPaneSources, noteSource],
  );
  const askInSideChat = (
    source: SideNoteSource,
    mode: "append" | "branch",
    note: NoteRefData,
  ) => {
    const request: NoteAskRequest = {
      chatId: source.chatId,
      mode,
      messageId: mode === "branch" ? source.messageId : undefined,
      note,
      nonce: Date.now() + Math.random(),
    };
    const visible = stack.columns.find((item) => item.key === source.columnKey);
    if (visible !== undefined) {
      stack.show(visible.key, false);
    } else {
      const hidden = stack.all.find((item) => item.key === source.columnKey);
      if (hidden !== undefined) stack.switchToPath(hidden.key);
      else {
        onAskInSourceChat?.(request);
        return;
      }
    }
    setSideNoteAsks((current) => ({ ...current, [source.columnKey]: request }));
  };
  const closeTermPane = (key: string, returnFocus: HTMLElement | null) => {
    closeColumn(key);
    requestAnimationFrame(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  };
  /** 変更履歴を開いているか（#166）。 */
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Wiki が変わるたびに増やす（元に戻せる変更・履歴・削除したノート・右側のノートを読み直す）。 */
  const [historyRevision, setHistoryRevision] = useState(0);
  const [paneRevision, setPaneRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: ノートの一覧が変わったら読み直す
  useEffect(() => {
    setHistoryRevision((revision) => revision + 1);
    setPaneRevision((revision) => revision + 1);
  }, [pages]);
  /** 削除したノート（版から復元できる）。 */
  const [deletedPages, setDeletedPages] = useState<WikiVersionDto[]>([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Wiki が変わったら読み直す
  useEffect(() => {
    let active = true;
    api.wiki.deletedPages({ taskId, environmentWiki }).then(
      (loaded) => active && setDeletedPages(loaded),
      () => {},
    );
    return () => {
      active = false;
    };
  }, [api, taskId, environmentWiki, historyRevision]);
  /** サイドチャットで質問・回答があるたびに増やす（Q&A を読み直す。#159）。 */
  const [qaRevision, setQaRevision] = useState(0);
  const closeChat = (key: string) => {
    closeColumn(key);
    setQuote(key, undefined);
    requestAnimationFrame(() => askButton.current?.focus());
  };
  /** このノートについてのサイドチャットを開く（開いていればそのカラムに移る）。 */
  const ask = (
    id: string,
    from = MAIN_COLUMN,
    chatId?: string,
    quote?: WikiPageQuote,
    targetEnvironmentWiki = environmentWiki,
  ) => {
    if (from !== MAIN_COLUMN && detached?.has(from)) stack.switchToPath(from);
    const key = openColumn(
      [
        wikiChatIdentity(
          taskId,
          id,
          chatId,
          from === MAIN_COLUMN ? noteSource?.chatId : paneSources[from]?.chatId,
        ),
      ],
      {
        kind: "chat",
        pageId: id,
        chatId,
        environmentWiki: targetEnvironmentWiki,
        originChatId:
          from === MAIN_COLUMN ? noteSource?.chatId : paneSources[from]?.chatId,
      },
      from,
    );
    if (quote !== undefined) {
      const existing = stack.all.find((column) => column.key === key);
      appendQuotePairDraft(
        chatId ??
          existing?.conversationId ??
          wikiQuoteDraftTarget(taskId, id, targetEnvironmentWiki),
        quote,
        existing === undefined,
      );
      setComposerFocus((current) => ({
        key,
        request: (current?.request ?? 0) + 1,
      }));
    }
    setQuote(key, quote);
    revealNoteQuestion(from, key);
    return key;
  };
  const [composerFocus, setComposerFocus] = useState<{
    key: string;
    request: number;
  }>();
  const askNote = (
    id: string,
    from = MAIN_COLUMN,
    chatId?: string,
    targetEnvironmentWiki = environmentWiki,
  ) => {
    const key = ask(id, from, chatId, undefined, targetEnvironmentWiki);
    setComposerFocus((current) => ({
      key,
      request: (current?.request ?? 0) + 1,
    }));
  };

  // ページを移ったら閲覧に戻す（開いたときは下書きの作成画面のまま）
  const openedPageId = useRef(pageId);
  useEffect(() => {
    if (openedPageId.current === pageId) return;
    openedPageId.current = pageId;
    setMode("view");
    setHistoryOpen(false);
    setSideNoteAsks({});
    setComposerFocus(undefined);
  }, [pageId]);

  // タスク限定ノートは Wiki の一覧に混ぜず、表示対象だけを同じタスクから補う。
  const wikiPage = pages?.find(
    (p) =>
      p.id === pageId ||
      (pageId !== undefined && p.redirectedPageIds?.includes(pageId)),
  );
  const [fallback, setFallback] = useState<{
    taskId: string;
    pageId: string;
    pages: WikiPageDto[];
    page?: WikiPageDto | undefined;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (pages === undefined || pageId === undefined || wikiPage !== undefined)
      return;
    let active = true;
    api.wiki.taskPages({ taskId }).then(
      (notes) => {
        if (active)
          setFallback({
            taskId,
            pageId,
            pages,
            page: notes.find(
              (note) =>
                note.id === pageId || note.redirectedPageIds?.includes(pageId),
            ),
          });
      },
      () => {
        if (active) setFallback({ taskId, pageId, pages, failed: true });
      },
    );
    return () => {
      active = false;
    };
  }, [api, taskId, pages, pageId, wikiPage]);
  const taskNote =
    fallback?.taskId === taskId &&
    fallback.pageId === pageId &&
    fallback.pages === pages
      ? fallback
      : undefined;
  const page = wikiPage ?? taskNote?.page;
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  // 編集画面は閲覧と高さが違い、戻ると閲覧で開くので覚えない
  useScrollPosition({
    memoryKey:
      mode === "view"
        ? pathForWiki(taskId, pageId, environmentWiki)
        : undefined,
    viewport,
    content,
  });
  useEffect(() => {
    if (
      chatRequest === undefined &&
      page !== undefined &&
      pageId !== undefined &&
      page.id !== pageId
    )
      onNavigate(page.id);
  }, [page, pageId, onNavigate, chatRequest]);
  useEffect(() => {
    if (!activeWorkspace) return;
    onGraphPageChange?.(mode === "new" ? undefined : page);
    return () => onGraphPageChange?.(undefined);
  }, [activeWorkspace, page, mode, onGraphPageChange]);
  const titleOf = (id: string) =>
    pages?.find((item) => item.id === id)?.title ??
    taskNote?.pages.find((item) => item.id === id)?.title ??
    "…";
  const [graphQuestions, setGraphQuestions] = useColumnData<string>(
    workspace,
    "wikiQuestions",
  );
  const onGraphConversation = useCallback(
    (chatId: string | undefined, question?: string) => {
      if (chatId === undefined || !question) return;
      setGraphQuestions((current) =>
        current[chatId] === question
          ? current
          : { ...current, [chatId]: question },
      );
    },
    [setGraphQuestions],
  );
  const labelOf = (item: (typeof stack.all)[number]) => {
    if (item.kind === "page") return `ノート「${titleOf(item.pageId)}」`;
    const chatId = item.conversationId ?? item.chatId;
    const question = chatId === undefined ? undefined : graphQuestions[chatId];
    return question
      ? `会話「${question}」`
      : `ノート「${titleOf(item.pageId)}」についての質問`;
  };
  const graphColumns: NoteGraphColumn[] = [
    ...stack.fullGraph.map(({ node, onPath }) => ({
      node,
      onPath,
      closed: false,
    })),
    ...stack.closed.map((node) => ({ node, onPath: false, closed: true })),
  ].map(({ node, onPath, closed }) => ({
    key: node.key,
    parent: node.parent,
    kind: node.kind === "page" ? "wiki" : "side-chat",
    label: labelOf(node),
    pageId: node.pageId,
    chatId:
      node.kind === "chat" ? (node.conversationId ?? node.chatId) : undefined,
    rootChatId: node.kind === "chat" ? openedWikiChatId(node) : undefined,
    onPath,
    closed,
    detached: detached?.has(node.key),
  }));
  const activeGraphKey =
    graphColumn?.workspace === workspace ? graphColumn.key : undefined;
  const currentGraphKey =
    activeGraphKey === MAIN_COLUMN
      ? MAIN_COLUMN
      : stack.columns.some((column) => column.key === activeGraphKey) ||
          (activeGraphKey !== undefined && detached?.has(activeGraphKey))
        ? activeGraphKey
        : (stack.columns.at(-1)?.key ?? MAIN_COLUMN);
  const selectGraphColumn = (key: string) => {
    activateGraphColumn(key);
    if (detached?.has(key)) detached.get(key)?.focus();
    else stack.switchToPath(key);
  };
  const selectGraphMain = () => {
    activateGraphColumn(MAIN_COLUMN);
    if (mainDetached) detached?.get(MAIN_COLUMN)?.focus();
    else stack.backToMain();
  };
  const openedIdFor = (id: string | undefined) =>
    openedWikiChatId(
      stack.columns.findLast(
        (column) =>
          column.kind === "chat" &&
          column.pageId === id &&
          openedWikiChatId(column) !== undefined,
      ),
    );
  useEffect(() => {
    if (pageId === undefined || chatRequest === undefined) return;
    const { chatId } = chatRequest;
    openColumn(
      [wikiChatIdentity(taskId, pageId, chatId)],
      { kind: "chat", pageId, chatId },
      MAIN_COLUMN,
      { direct: true, origin: null },
    );
  }, [chatRequest, openColumn, pageId, taskId]);

  const first = stack.columns[0];
  const selectedChatId =
    first?.kind === "chat" ? (first.conversationId ?? first.chatId) : undefined;
  useEffect(() => {
    if (!activeWorkspace) return;
    onChatChange(selectedChatId);
    return () => onChatChange(undefined);
  }, [onChatChange, selectedChatId, activeWorkspace]);
  useSideChatMarks(
    stack.columns.flatMap((column) => {
      const id =
        column.kind === "chat"
          ? (column.conversationId ?? column.chatId)
          : undefined;
      return id === undefined ? [] : [id];
    }),
    onSideChatMarksChange,
  );

  const currentConversationId = openedIdFor(pageId);
  const chatById = (id: string) => wikiConversationFromGroups(graphGroups, id);
  const { conversations, refresh: refreshConversations } = useWikiConversations(
    api,
    taskId,
    pageId,
    qaRevision,
    currentConversationId,
    chatById,
  );
  const continueChoices = wikiContinueChoices(
    conversations,
    currentConversationId,
  );
  // 本文の用語から、同じ Wiki の別のノートの説明を出し、この画面で開く（#210）
  const noteTerms = useMemo<WikiNoteTerms>(
    () => ({
      pages,
      load: (id) => api.wiki.get({ id }).catch(() => undefined),
      open: onNavigate,
      openScoped: (id, scope) => {
        const chatId = noteSource?.chatId ?? currentConversationId;
        if (scope === "thread" && chatId !== undefined)
          openTermPane(id, MAIN_COLUMN, { columnKey: MAIN_COLUMN, chatId });
        else onNavigate(id);
      },
      openBacklink: (source) => {
        const chatId = noteSource?.chatId ?? currentConversationId;
        if (
          source.scope === "task" ||
          pages?.some((p) => p.id === source.pageId)
        ) {
          onNavigate(source.pageId);
        } else {
          openTermPane(
            source.pageId,
            MAIN_COLUMN,
            chatId === undefined
              ? undefined
              : { columnKey: MAIN_COLUMN, chatId },
          );
        }
      },
      openLabel: "ノートを開く",
      openAlternatePane: (id, scope) => {
        const chatId = noteSource?.chatId ?? currentConversationId;
        openTermPane(
          id,
          MAIN_COLUMN,
          scope === "thread" && chatId !== undefined
            ? { columnKey: MAIN_COLUMN, chatId }
            : undefined,
        );
      },
    }),
    [
      api,
      pages,
      onNavigate,
      noteSource?.chatId,
      currentConversationId,
      openTermPane,
    ],
  );
  // Q&A の用語は、右側のペインで開く（#205）
  const qaTerms = useMemo<WikiNoteTerms>(
    () => ({
      ...noteTerms,
      open: (id: string) => openTermPane(id, MAIN_COLUMN),
      openScoped: (id, scope) => {
        const chatId = noteSource?.chatId ?? currentConversationId;
        openTermPane(
          id,
          MAIN_COLUMN,
          noteSource !== undefined
            ? { columnKey: MAIN_COLUMN, ...noteSource }
            : scope === "thread" && chatId !== undefined
              ? { columnKey: MAIN_COLUMN, chatId }
              : undefined,
        );
      },
      openLabel: undefined,
      openAlternatePane: undefined,
    }),
    [noteTerms, openTermPane, noteSource, currentConversationId],
  );
  /** 本文・Q&A の選択範囲から、質問・ノートの作成をするための設定。 */
  const selectionActions = (id: string): WikiSelectionActions => ({
    sourceChatId: noteSource?.chatId ?? currentConversationId,
    api,
    taskId,
    environmentWiki,
    onAsk: (selected, chatId) => ask(id, MAIN_COLUMN, chatId, selected),
    onCreateGraph: (excerpt) => setGraphSelection({ pageId: id, excerpt }),
    continueChoices,
    onPageCreated: () => void refresh(),
    onOpenPage: onNavigate,
  });
  const asking =
    pageId !== undefined &&
    stack.columns.some(
      (column) => column.kind === "chat" && column.pageId === pageId,
    );
  // 削除済み/見つからないノートでも以前の質問にたどり着けるフォールバック。
  const unavailableHistoryButton =
    pageId === undefined ||
    conversations.length === 0 ? null : conversations.length === 1 ? (
      <Button
        ref={page === undefined ? askButton : undefined}
        variant="outline"
        size="sm"
        aria-expanded={asking}
        onClick={() => askNote(pageId, MAIN_COLUMN, conversations[0]?.id)}
      >
        <MessageCircle className="size-3.5" />
        質問の履歴を開く
      </Button>
    ) : (
      <DropdownMenu
        label="質問の履歴を開く"
        icon={
          <>
            <MessageCircle className="size-3.5" />
            質問の履歴を開く
          </>
        }
        triggerVariant="outline"
        triggerSize="sm"
        triggerClassName="w-auto"
        items={conversations.map((chat) => ({
          label: wikiConversationTitle(chat),
          onSelect: () => askNote(pageId, MAIN_COLUMN, chat.id),
        }))}
      />
    );

  // Wiki の概要と操作ボタンは、画面上部のヘッダーの右側に出す（#213）
  const headerHost = mainDetached
    ? windowHeader
    : activeWorkspace
      ? headerActions
      : null;
  const header =
    headerHost !== null &&
    createPortal(
      <>
        <WikiOverviewButton
          wikiName={wikiName ?? taskName}
          tasks={referencingTasks}
          autoTerms={autoTerms}
          onOpenTask={onOpenTask}
        />
        {mode === "view" && (
          <>
            <WikiHistoryToolbar
              api={api}
              taskId={taskId}
              environmentWiki={environmentWiki}
              revision={historyRevision}
              onChanged={() => void refresh()}
            />
            <Button size="sm" onClick={() => setMode("new")}>
              <FilePlus className="size-4" />
              <span className="max-md:sr-only">新しいノート</span>
            </Button>
          </>
        )}
      </>,
      headerHost,
    );
  const historyButton = (
    <Button
      variant="outline"
      size="sm"
      aria-expanded={historyOpen}
      onClick={() => setHistoryOpen(!historyOpen)}
    >
      <History className="size-3.5" />
      履歴
    </Button>
  );
  const historyPanel = (id: string) =>
    historyOpen && (
      <WikiHistoryPanel
        api={api}
        taskId={taskId}
        environmentWiki={environmentWiki}
        pageId={id}
        revision={historyRevision}
        onRestored={() => void refresh()}
        onOpenAnswer={onOpenAnswer}
      />
    );

  const openNoteListButton =
    canCollapseNoteList && !noteListVisible ? (
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="ノート一覧を開く"
        title="ノート一覧を開く"
        aria-expanded={false}
        aria-controls="wiki-note-list"
        onClick={() => setAndSaveNoteListOpen(true)}
      >
        <PanelLeftOpen className="size-3.5" />
        ノート一覧
      </Button>
    ) : null;

  const body = (() => {
    if (loadError !== undefined || taskNote?.failed) {
      return (
        <div className="flex flex-col items-start gap-3">
          {openNoteListButton}
          <p className="text-destructive text-sm" role="alert">
            {loadError ?? "タスク限定ノートを読み込めませんでした。"}
          </p>
        </div>
      );
    }
    if (
      pages === undefined ||
      (pageId !== undefined && wikiPage === undefined && taskNote === undefined)
    ) {
      return (
        <div className="flex flex-col items-start gap-3">
          {openNoteListButton}
          <p className="text-muted-foreground text-sm">読み込み中…</p>
        </div>
      );
    }
    if (mode === "new") {
      return (
        <div className="flex flex-col gap-3">
          {openNoteListButton !== null && (
            <div className="flex items-center gap-1">{openNoteListButton}</div>
          )}
          <NewNoteForm
            onCancel={() => setMode("view")}
            onSave={async (draft) => {
              const created = await api.wiki.create({
                taskId,
                environmentWiki,
                title: draft.title,
                aliases: draft.aliases,
                body: draft.body,
              });
              await refresh();
              setMode("view");
              onNavigate(created.id);
            }}
          />
        </div>
      );
    }
    if (pageId === undefined) {
      return (
        <p className="text-muted-foreground text-sm">
          {pages.length === 0
            ? "「新しいノート」から最初のノートを作りましょう。"
            : `${pages.length} 件のノートがあります。左の一覧からノートを選んでください。`}
        </p>
      );
    }
    if (page === undefined) {
      const deleted = deletedPages.find((version) => version.pageId === pageId);
      return (
        <div className="flex flex-col items-start gap-3">
          {openNoteListButton}
          {deleted === undefined ? (
            <p className="text-muted-foreground">
              このノートは削除されたか、存在しません。
            </p>
          ) : (
            <>
              <h2 className="font-bold text-2xl">{deleted.title}</h2>
              <p className="text-muted-foreground">
                このノートは削除されています。変更履歴から復元できます。
              </p>
              <Button
                size="sm"
                onClick={async () => {
                  await api.wiki.restoreVersion({
                    taskId,
                    environmentWiki,
                    seq: deleted.seq,
                  });
                  await refresh();
                }}
              >
                <RotateCcw className="size-3.5" />
                削除前に復元
              </Button>
            </>
          )}
          {deleted !== undefined && historyButton}
          {deleted !== undefined && historyPanel(deleted.pageId)}
          {unavailableHistoryButton}
          <Button
            variant="outline"
            size="sm"
            onClick={() => onNavigate(undefined)}
          >
            <ArrowLeft className="size-4" />
            一覧に戻る
          </Button>
        </div>
      );
    }
    const askMenu = (
      <AskNoteMenu
        triggerRef={askButton}
        onOpen={refreshConversations}
        actions={{
          onAskNew: () => askNote(page.id),
          continueActions: continueChoices.map(({ label, chatId }) => ({
            id: chatId,
            label,
            onSelect: () => askNote(page.id, MAIN_COLUMN, chatId),
          })),
          historyActions: wikiHistoryChoices(
            conversations,
            currentConversationId,
          ).map(({ label, chatId }) => ({
            id: chatId,
            label,
            onSelect: () => askNote(page.id, MAIN_COLUMN, chatId),
          })),
          onAskAppend:
            noteSource !== undefined && onAskInSourceChat !== undefined
              ? () =>
                  onAskInSourceChat({
                    chatId: noteSource.chatId,
                    mode: "append",
                    note: { pageId: page.id, title: page.title },
                    nonce: Date.now() + Math.random(),
                  })
              : undefined,
          onAskBranch:
            noteSource?.messageId !== undefined &&
            noteSource.branchable !== false &&
            onAskInSourceChat !== undefined
              ? () =>
                  onAskInSourceChat({
                    chatId: noteSource.chatId,
                    mode: "branch",
                    messageId: noteSource.messageId,
                    note: { pageId: page.id, title: page.title },
                    nonce: Date.now() + Math.random(),
                  })
              : undefined,
          branchDisabledReason:
            noteSource?.messageId !== undefined &&
            noteSource.branchable === false &&
            onAskInSourceChat !== undefined
              ? "この回答からは分岐できません。回答が終わってから選んでください。"
              : undefined,
        }}
      />
    );
    if (mode === "edit") {
      return (
        <ExistingNoteEditor
          focusBody={focusBody.current}
          selectionActions={selectionActions(page.id)}
          key={page.id}
          api={api}
          page={page}
          visualizationScope={{
            api,
            noteId: page.id,
            taskId,
            chatId: noteSource?.chatId ?? currentConversationId,
            environmentWiki,
          }}
          header={(controls) => (
            <div className="flex flex-wrap items-center gap-1">
              {openNoteListButton}
              <div className="flex-1" />
              {askMenu}
              <NotePopoutButton />
              {controls}
            </div>
          )}
          onDone={async () => {
            await refresh();
            setMode("view");
          }}
        />
      );
    }
    return (
      <article className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-1">
          {openNoteListButton}
          {returnTo !== undefined && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => onReturn(returnTo)}
            >
              <ArrowLeft className="size-4" />
              回答に戻る
            </Button>
          )}
          <div className="flex-1" />
          {historyButton}
          <Button
            variant="ghost"
            size="sm"
            aria-label="ノートを削除"
            onClick={() => setDeleting(true)}
          >
            <Trash2 className="size-3.5" />
          </Button>
          {askMenu}
          <NotePopoutButton />
          <NoteModes
            editing={false}
            toggle={(fromPalette) => {
              focusBody.current = !!fromPalette;
              setMode("edit");
            }}
          />
        </div>
        <WikiPageContent
          page={page}
          onSectionUpdated={() => void refresh()}
          titleAction={
            <NoteMergeButton
              api={api}
              page={page}
              onMerged={async (target) => {
                await refresh();
                onNavigate(target.id);
              }}
            />
          }
          onOpenChat={onOpenChat}
          selectionActions={selectionActions(page.id)}
          terms={noteTerms}
          backlinkRevision={pages}
          quoteMarks={{
            api,
            taskId,
            revision: qaRevision,
            onOpen: (chatId) => ask(page.id, MAIN_COLUMN, chatId),
          }}
        />
        {historyPanel(page.id)}
        <MergedNoteSources
          api={api}
          page={page}
          onChanged={() => void refresh()}
          renderHistory={(id) => (
            <WikiHistoryPanel
              api={api}
              taskId={taskId}
              environmentWiki={environmentWiki}
              pageId={id}
              revision={historyRevision}
              onRestored={() => void refresh()}
              onOpenAnswer={onOpenAnswer}
            />
          )}
        />
        <PageQaList
          api={api}
          taskId={taskId}
          page={page}
          revision={qaRevision}
          selectionActions={selectionActions(page.id)}
          terms={qaTerms}
          onOpenAnswer={onOpenAnswer}
        />
        <Dialog
          open={deleting}
          onOpenChange={setDeleting}
          title="ノートを削除しますか？"
          description={`「${page.title}」を削除します。このノートを引用した過去の回答は、そのまま読めます。`}
        >
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleting(false)}>
              キャンセル
            </Button>
            <Button
              variant="destructive"
              onClick={async () => {
                await api.wiki.delete({ id: page.id });
                setDeleting(false);
                await refresh();
                if (!asking && !hasPageChat) onNavigate(undefined);
              }}
            >
              削除
            </Button>
          </DialogFooter>
        </Dialog>
      </article>
    );
  })();

  return (
    <div
      className="relative flex min-h-0 min-w-0 flex-1"
      ref={setGraphPreviewSlot}
    >
      <aside
        id="wiki-note-list"
        hidden={!noteListVisible}
        className={cn(
          "shrink-0 flex-col border-r pt-3",
          noteListVisible ? "flex" : "hidden",
        )}
        style={{ width: WIKI_PAGE_LIST_WIDTH }}
      >
        {canCollapseNoteList && (
          <div className="flex items-center justify-between gap-2 px-3 pb-2">
            <span className="font-medium text-muted-foreground text-xs">
              ノート一覧
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground"
              aria-label="ノート一覧を折りたたむ"
              title="ノート一覧を折りたたむ"
              aria-expanded={true}
              aria-controls="wiki-note-list"
              onClick={() => setAndSaveNoteListOpen(false)}
            >
              <PanelLeftClose className="size-4" />
            </Button>
          </div>
        )}
        {dualWiki !== undefined && (
          <fieldset
            aria-label="表示する Wiki の切り替え"
            className="mx-3 mb-2 grid grid-cols-2 gap-1 rounded-md bg-muted p-0.5 text-xs"
          >
            <button
              type="button"
              aria-pressed={dualWiki.active === "environment"}
              disabled={!dualWiki.hasEnvironmentWiki}
              title={
                dualWiki.hasEnvironmentWiki
                  ? "環境の Wiki を開く"
                  : "この環境には Wiki が設定されていません"
              }
              className={cn(
                "truncate rounded px-2 py-1 font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
                dualWiki.active === "environment"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => dualWiki.onSwitch("environment")}
            >
              環境の Wiki
            </button>
            <button
              type="button"
              aria-pressed={dualWiki.active === "task"}
              className={cn(
                "truncate rounded px-2 py-1 font-medium transition-colors",
                dualWiki.active === "task"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
              onClick={() => dualWiki.onSwitch("task")}
            >
              タスク限定 Wiki
            </button>
          </fieldset>
        )}
        <WikiPageList
          api={api}
          pages={pages}
          loadError={loadError}
          pageId={pageId}
          showWikiKind={dualWiki !== undefined}
          onNavigate={onNavigate}
        />
        {deletedPages.length > 0 && (
          <details className="border-t px-2 py-2 text-sm">
            <summary className="cursor-pointer px-2 text-muted-foreground">
              削除したノート（{deletedPages.length}）
            </summary>
            <ul
              aria-label="削除したノート"
              className="mt-1 flex flex-col gap-0.5"
            >
              {deletedPages.map((version) => (
                <li key={version.pageId}>
                  <button
                    type="button"
                    className={cn(
                      "w-full truncate rounded-md px-2 py-1 text-left text-muted-foreground line-through hover:bg-accent",
                      version.pageId === pageId && "bg-accent",
                    )}
                    onClick={() => onNavigate(version.pageId)}
                  >
                    {version.title}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </aside>
      <ColumnStack
        mainWindowTitle={
          pageId === undefined
            ? undefined
            : (pages?.find((p) => p.id === pageId)?.title ?? "ノート")
        }
        reveal={stack.reveal}
        highlight={stack.highlight}
        onColumnActivate={activateGraphColumn}
        // 左サイドバーを広げても、表示中のノート一覧・本文・右側のカラムが並ぶ幅を残す
        reserveMainWidth={
          noteListVisible
            ? WIKI_PAGE_LIST_WIDTH + MIN_SIDE_PANEL_WIDTH
            : MIN_SIDE_PANEL_WIDTH
        }
        main={
          <div
            data-note-pane=""
            tabIndex={-1}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto"
          >
            {/* 閲覧と編集で同じ最大幅の内側にスクロールバーの幅を確保する。 */}
            <div
              ref={viewport}
              className={`mx-auto flex max-w-3xl flex-col gap-4 px-4 py-6 ${mode === "view" ? "h-full overflow-y-auto [scrollbar-gutter:stable]" : mode === "edit" ? "h-full" : ""}`}
            >
              <div
                ref={content}
                className={
                  mode === "edit" ? "contents" : "flex shrink-0 flex-col gap-4"
                }
              >
                <div
                  ref={setWindowHeader}
                  className="flex items-center justify-end gap-1 empty:hidden"
                />
                {page !== undefined &&
                  mode !== "new" &&
                  loadError === undefined && (
                    <NoteRelationGraph
                      launchGraphId={
                        new URLSearchParams(window.location.search).get(
                          "graph",
                        ) ?? undefined
                      }
                      key={page.id}
                      api={api}
                      noteId={page.id}
                      title={page.title}
                      taskId={taskId}
                      environmentWiki={environmentWiki}
                      selectionRequest={
                        graphSelection?.pageId === page.id
                          ? graphSelection
                          : undefined
                      }
                      onUpdated={() => void refresh()}
                    />
                  )}
                {body}
              </div>
            </div>
            {header}
          </div>
        }
        columns={stack.all.map((column) => {
          const position = stack.columns.findIndex(
            (item) => item.key === column.key,
          );
          const siblings = stack.siblingsOf(column.key);
          return {
            key: column.key,
            windowTitle: labelOf(column),
            sideChatPopout: column.kind === "chat",
            position: position < 0 ? undefined : position,
            origin: column.origin,
            paths:
              siblings.length > 1
                ? {
                    options: siblings.map((sibling) => ({
                      key: sibling.key,
                      label: labelOf(sibling),
                    })),
                    onSwitch: stack.switchTo,
                    graph: {
                      onOpen: () => {
                        activateGraphColumn(column.key);
                        onOpenGraph();
                      },
                    },
                  }
                : undefined,
            node:
              column.kind === "chat" ? (
                <SideChat
                  onConversation={onGraphConversation}
                  rememberedConversationId={column.conversationId}
                  onRememberConversation={(id) =>
                    stack.rememberConversation(column.key, id)
                  }
                  sideQuoteOrigins={stack.columns.flatMap((item, index) =>
                    item.parent === column.key &&
                    item.origin?.kind === "sideQuote"
                      ? [
                          {
                            chatId: item.origin.chatId,
                            color: originColorOf(index),
                          },
                        ]
                      : [],
                  )}
                  quoteFocus={sideQuoteNavigation.focusFor(column.key)}
                  onQuoteFocusResult={sideQuoteNavigation.onResult}
                  onLocateQuoteElsewhere={(quote, source) => {
                    const parentId = source.parentId;
                    if (parentId === null) return;
                    const existing = [...stack.all, ...stack.closed].find(
                      (item) =>
                        item.conversationId === parentId ||
                        item.identities.includes(`chat:${parentId}`) ||
                        (item.kind === "chat" && item.chatId === parentId),
                    );
                    const key =
                      existing?.key ??
                      openColumn(
                        [wikiChatIdentity(taskId, column.pageId, parentId)],
                        {
                          kind: "chat",
                          pageId: column.pageId,
                          chatId: parentId,
                          environmentWiki: column.environmentWiki,
                        },
                        MAIN_COLUMN,
                        { origin: null },
                      );
                    if (existing) stack.switchToPath(existing.key);
                    sideQuoteNavigation.focus(key, quote, source.id);
                  }}
                  onOpenSideBranch={(id, origin) => {
                    const existing = [...stack.all, ...stack.closed].find(
                      (item) =>
                        item.conversationId === id ||
                        (item.conversationId === undefined &&
                          item.identities.includes(`chat:${id}`)),
                    );
                    if (
                      existing &&
                      !stack.columns.some((item) => item.key === existing.key)
                    ) {
                      stack.switchToPath(existing.key);
                      return;
                    }
                    openColumn(
                      [wikiChatIdentity(taskId, column.pageId, id)],
                      {
                        kind: "chat",
                        pageId: column.pageId,
                        chatId: id,
                        environmentWiki: column.environmentWiki,
                      },
                      column.key,
                      { origin },
                    );
                  }}
                  onBranchCreated={(id) =>
                    openColumn(
                      [wikiChatIdentity(taskId, column.pageId, id)],
                      {
                        kind: "chat",
                        pageId: column.pageId,
                        chatId: id,
                        environmentWiki: column.environmentWiki,
                      },
                      column.key,
                      { origin: null },
                    )
                  }
                  composerFocusRequest={
                    composerFocus?.key === column.key
                      ? composerFocus.request
                      : undefined
                  }
                  noteAskRequest={sideNoteAsks[column.key]}
                  request={{
                    kind: "wiki",
                    taskId,
                    environmentWiki: column.environmentWiki ?? environmentWiki,
                    pageId: column.pageId,
                    chatId: column.chatId,
                    originChatId: column.originChatId,
                    title: pages?.find((p) => p.id === column.pageId)?.title,
                    quote: quotes[column.key],
                  }}
                  api={api}
                  models={models}
                  liveConversation={liveChatById?.(
                    column.conversationId ?? column.chatId,
                  )}
                  taskContextFor={taskContextFor}
                  onChatChange={onConversationChange}
                  relatedLinkPatterns={relatedLinkPatterns}
                  wikiRevision={paneRevision}
                  onOpenTask={onOpenTask}
                  onOpenChat={onOpenChat}
                  onChangeTask={onChangeTask}
                  onActivity={() => {
                    onChatActivity();
                    setQaRevision((revision) => revision + 1);
                    // Claude が Wiki のページを編集・作成していれば、メインと右側のノートへ反映する（#646）
                    setPaneRevision((revision) => revision + 1);
                    void refresh();
                  }}
                  onClose={() => closeChat(column.key)}
                  onClearWikiQuote={() => setQuote(column.key, undefined)}
                  onOpenWikiPage={(_, id) => {
                    const chatId = column.conversationId ?? column.chatId;
                    void api.wiki
                      .get({ id })
                      .then((page) =>
                        onNavigate(
                          id,
                          page.wikiKind === "environment",
                          chatId === undefined ? undefined : { chatId },
                        ),
                      );
                  }}
                  onOpenWikiPane={(_, id, origin) =>
                    openTermPane(
                      id,
                      column.key,
                      origin === undefined
                        ? undefined
                        : { columnKey: column.key, ...origin },
                    )
                  }
                  onWikiPageCreated={() => {
                    setPaneRevision((revision) => revision + 1);
                    void refresh();
                  }}
                />
              ) : (
                (() => {
                  const paneSource = paneSources[column.key];
                  return (
                    <WikiPane
                      chatById={chatById}
                      chatId={paneSource?.chatId ?? noteSource?.chatId}
                      api={api}
                      taskId={taskId}
                      environmentWiki={environmentWiki}
                      pageId={column.pageId}
                      revision={paneRevision}
                      onClose={() =>
                        closeTermPane(column.key, column.returnFocus)
                      }
                      onOpenFull={(env) =>
                        onNavigate(column.pageId, env, paneSource)
                      }
                      onOpenChat={onOpenChat}
                      onOpenPage={(id) =>
                        openTermPane(id, column.key, paneSource)
                      }
                      onAskNote={(_, chatId, targetEnvironmentWiki) =>
                        askNote(
                          column.pageId,
                          column.key,
                          chatId,
                          targetEnvironmentWiki,
                        )
                      }
                      openNoteConversationId={openedIdFor(column.pageId)}
                      onAskAppend={
                        paneSource === undefined
                          ? undefined
                          : (note) => askInSideChat(paneSource, "append", note)
                      }
                      onAskBranch={
                        paneSource?.messageId !== undefined &&
                        paneSource.branchable !== false
                          ? (note) => askInSideChat(paneSource, "branch", note)
                          : undefined
                      }
                      branchDisabledReason={
                        paneSource?.messageId !== undefined &&
                        paneSource.branchable === false
                          ? "この回答からは分岐できません。回答が終わってから選んでください。"
                          : undefined
                      }
                      onAskSelection={(
                        selected,
                        scope,
                        chatId,
                        targetEnvironmentWiki,
                      ) => {
                        if (scope === "thread") {
                          if (chatId !== undefined)
                            void api.chats
                              .get({ id: chatId })
                              .then(({ messages }) =>
                                onAskInSourceChat?.(
                                  scopedNoteQuestion(
                                    chatId,
                                    selected,
                                    messages.findLast(
                                      (message) =>
                                        message.role === "assistant" &&
                                        message.parts.some(
                                          (part) =>
                                            (part as { type?: string }).type ===
                                            "text",
                                        ),
                                    )?.id,
                                  ),
                                ),
                              )
                              .catch(() => undefined);
                        } else
                          ask(
                            column.pageId,
                            column.key,
                            chatId,
                            selected,
                            targetEnvironmentWiki,
                          );
                      }}
                      onWikiPageCreated={() => void refresh()}
                    />
                  );
                })()
              ),
          };
        })}
      />
      {activeWorkspace &&
        graphOpen &&
        graphSlot != null &&
        page !== undefined &&
        mode !== "new" &&
        createPortal(
          <NoteGraph
            key={workspace}
            page={page}
            groups={graphGroups}
            api={api}
            onOpen={onOpenGraphConversation}
            onOpenNote={onOpenGraphNote}
            refreshSignal={pages}
            columns={graphColumns}
            current={
              currentGraphKey === MAIN_COLUMN
                ? `note:${page.id}`
                : (currentGraphKey ?? `note:${page.id}`)
            }
            detachedMain={mainDetached}
            quotes={quotes}
            previewSlot={graphPreviewSlot}
            onSelectColumn={selectGraphColumn}
            onSelectMain={selectGraphMain}
            onDismissNote={stack.dismissClosed}
          />,
          graphSlot,
        )}
    </div>
  );
};
