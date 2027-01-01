import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChartColumn,
  Check,
  ChevronsDownUp,
  ChevronsUpDown,
  Columns3,
  ExternalLink,
  FileText,
  Filter,
  FilterX,
  FolderInput,
  FolderMinus,
  FolderPlus,
  FolderTree,
  History,
  LayoutDashboard,
  LayoutList,
  ListChecks,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  Network,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sparkles,
  Tags,
  TextAlignJustify,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type AgentDefaults, agentDefaultsOf } from "../chat/chat-defaults.ts";
import type { ChatUIMessage } from "../chat/chat-service.ts";
import { isCos } from "../chat/cos.ts";
import { isLoopbackHost } from "../chrome-link.ts";
import { matchesPage, type RelatedHit } from "../chrome-related.ts";
import type { TaskWikiMode } from "../db/schema.ts";
import type {
  ChatDto,
  EnvironmentDto,
  HistoryPageDto,
  TaskDto,
  WikiDto,
  WikiPageDto,
} from "../router.ts";
import type { SearchFilters } from "../search/filters.ts";
import {
  agentDefaultsCommand,
  agentDefaultsLabel,
} from "./components/agent-defaults-command.tsx";
import { defaultRunOf } from "./components/agent-picker.tsx";
import type {
  NoteAskRequest,
  WikiPaneOpenSource,
} from "./components/chat-view.tsx";
import { ChatWorkspace } from "./components/chat-workspace.tsx";
import { ChromeExtensionNotice } from "./components/chrome-extension.tsx";
import { CloudThreadDialog } from "./components/cloud-thread-dialog.tsx";
import {
  currentChatPopouts,
  RetainedColumnView,
} from "./components/column-window.tsx";
import {
  type CommandItem,
  CommandPalette,
} from "./components/command-palette.tsx";
import type { EnvironmentInput } from "./components/environment-dialogs.tsx";
import { MobileDialog } from "./components/mobile-dialog.tsx";
import { PaneResizer } from "./components/pane-resizer.tsx";
import { QuickInput } from "./components/quick-input.tsx";
import {
  type FeedbackListScope,
  RecommendationFeedbackContext,
  RecommendationFeedbackListDialog,
} from "./components/recommendation-feedback-dialog.tsx";
import {
  allowRelationGraphNavigation,
  RELATION_GRAPH_TOGGLE_SIDEBAR,
} from "./components/relation-graph-workspace.tsx";
import { RoutinesDialog } from "./components/routines-dialog.tsx";
import { GeneralSettingsDialog } from "./components/settings-dialog.tsx";
import { Sidebar, type SidebarRequest } from "./components/sidebar.tsx";
import { TagsDialog } from "./components/tags.tsx";
import type { NewTaskInput } from "./components/task-dialogs.tsx";
import { ArchivedTaskList, TaskList } from "./components/task-list.tsx";
import { TaskOverview } from "./components/task-overview.tsx";
import { TaskStatusDialog } from "./components/task-status-dialog.tsx";
import { TeleportDialog } from "./components/teleport-dialog.tsx";
import { Button } from "./components/ui/button.tsx";
import { UsageDialog } from "./components/usage-dialog.tsx";
import { WikiView } from "./components/wiki-view.tsx";
import { AgentsContext } from "./lib/agents.ts";
import { useAnswerNotices } from "./lib/answer-notices.ts";
import {
  type AnswerToggleTarget,
  answerToggleAvailability,
  currentAnswerToggle,
} from "./lib/answer-toggle.ts";
import {
  ChatDefaultsContext,
  useChatDefaultsState,
} from "./lib/chat-defaults.ts";
import { listenPanel, notifyPanel } from "./lib/chrome-panel.ts";
import { currentColumnWidthAdjustment } from "./lib/column-widths.ts";
import {
  chatDraftIds,
  clearDraft,
  pruneChatDrafts,
  taskDraftKey,
} from "./lib/composer-drafts.ts";
import { activityRows, copyLink, desktop, parseLink } from "./lib/desktop.ts";
import { focusExternalLink } from "./lib/external-link.ts";
import {
  GitHubStatusContext,
  type GitHubStatusFetcher,
} from "./lib/github-status.ts";
import {
  groupChats,
  isBlankChat,
  listedChats,
  threadSendTargets,
} from "./lib/groups.ts";
import { lastView, rememberView } from "./lib/last-view.ts";
import {
  pushHistory,
  replaceHistory,
  useNavigationHistory,
} from "./lib/navigation-history.ts";
import {
  currentNoteGraph,
  NOTE_GRAPH_POPUP_PALETTE,
  type NoteGraphTarget,
} from "./lib/note-graph-target.ts";
import { currentNoteMode, type NoteModeTarget } from "./lib/note-mode.ts";
import {
  newlyAwaiting,
  notifyAwaitingApproval,
  titleFor,
} from "./lib/notify.ts";
import type { ApiClient } from "./lib/orpc.ts";
import { usePresenceReport } from "./lib/presence.ts";
import { describeRateLimit } from "./lib/rate-limit.ts";
import {
  loadRecentThreads,
  pruneRecentThreads,
  type RecentThreadEntry,
  recordRecentThread,
  saveRecentThreads,
} from "./lib/recent-threads.ts";
import {
  ARCHIVED_TASK_LIST_PATH,
  chatIdFromPath,
  isArchivedTaskListPath,
  isChromeReturnTab,
  isTaskListPath,
  pathForChat,
  pathForTask,
  pathForWiki,
  returnTabTitle,
  TASK_LIST_PATH,
  taskIdFromPath,
  wikiFromPath,
} from "./lib/route.ts";
import {
  currentSavedFilterSwitch,
  type SavedFilterSwitchTarget,
} from "./lib/saved-filter-switch.ts";
import { pendingAnchor } from "./lib/scroll-memory.ts";
import {
  type EditableTargetLike,
  hasOpenDialog,
  hasShortcutModifier,
  isNewUnassignedThreadShortcut,
  NOTE_MODE_SHORTCUT,
  USE_COMMAND_SHORTCUT,
} from "./lib/shortcut.ts";
import {
  SIDE_BY_SIDE_MIN_VIEWPORT,
  useReservedMainWidth,
} from "./lib/side-panel-width.ts";
import {
  clampSidebarWidth,
  DEFAULT_SIDEBAR_WIDTH,
  loadSidebarWidth,
  saveSidebarWidth,
  sidebarWidthRange,
} from "./lib/sidebar-width.ts";
import { TagsContext, useTagList } from "./lib/tags.ts";
import {
  ChromeFocusContext,
  type TaskLinks,
  TaskLinksContext,
} from "./lib/task-links.ts";
import {
  currentTaskThreadToggle,
  type TaskThreadToggleTarget,
} from "./lib/task-thread-toggle.ts";
import { applyTheme, loadTheme, type Theme } from "./lib/theme.ts";
import {
  SIDEBAR_GROUPING_COMMAND_LABELS,
  SIDEBAR_GROUPING_LABELS,
  type SidebarGrouping,
} from "./lib/thread-filter.ts";
import type { SideChatMarks } from "./lib/use-report-side-chats.ts";
import { useWikiPages } from "./lib/use-wiki-pages.ts";
import { cn } from "./lib/utils.ts";

function taskCreationNotice(
  task: Awaited<ReturnType<ApiClient["tasks"]["create"]>>,
) {
  return task.autoStartRun !== null && "error" in task.autoStartRun
    ? {
        taskId: task.id,
        message: `タスクを作成しましたが、推奨アクションで作業を始められませんでした: ${task.autoStartRun.error}`,
      }
    : undefined;
}

type Status = Awaited<ReturnType<ApiClient["system"]["status"]>>;

/** スレッド一覧の状態（生成中・承認待ち）を拾うための問い合わせ間隔。 */
const LIST_POLL_MS = 2000;

/**
 * Claude Code を使えないときだけ、ヘッダーで知らせる。
 * 使えるときのバージョン・契約プランは「設定 → 一般」に出す（#170）。
 */
const ClaudeStatusBadge = ({ status }: { status: Status | undefined }) => {
  if (status === undefined) {
    return <span className="text-muted-foreground text-xs">接続中…</span>;
  }
  const claude = status.claude;
  switch (claude.state) {
    case "checking":
      return (
        <span className="text-muted-foreground text-xs">
          Claude Code を確認中…
        </span>
      );
    case "ready":
      return null;
    case "not_installed":
    case "error":
      return (
        <span className="text-destructive text-xs" role="alert">
          {claude.message}
        </span>
      );
  }
};

// 改名前（#188）のキーのまま使い、ブラウザに保存した値を引き継ぐ
const SIDEBAR_KEY = "cc-manabu.sidebarOpen";

/** サイドバーを開いているか（ブラウザに覚える。既定は開く）。 */
const isMobileScreen = () =>
  (location.protocol === "https:" || window.parent !== window) &&
  window.innerWidth < 640;
const loadSidebarOpen = (): boolean => {
  if (isMobileScreen()) return location.pathname === "/";
  try {
    return localStorage.getItem(SIDEBAR_KEY) !== "0";
  } catch {
    return true;
  }
};

/** ウィンドウの幅。変わったら数え直す。 */
const useViewportWidth = (): number => {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
};

/** スレッド・タスクのタイトルの生成状態。 */
type TitleJob = { state: "running" } | { state: "failed"; message: string };

const TitleJobStatus = ({
  job,
  task = false,
  onDismiss,
}: {
  job: TitleJob | undefined;
  task?: boolean;
  onDismiss: () => void;
}) =>
  job === undefined ? null : job.state === "running" ? (
    <span
      role="status"
      className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
    >
      <Loader2 aria-hidden className="size-3 animate-spin" />
      {task ? "タスクのタイトルを生成中…" : "タイトルを生成中…"}
    </span>
  ) : (
    <span
      role="alert"
      className="flex min-w-0 items-center gap-1 text-destructive text-xs"
      title={job.message}
    >
      <span className="truncate">{job.message}</span>
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-6 shrink-0 text-muted-foreground"
        aria-label={
          task
            ? "タスクのタイトルの生成のエラーを閉じる"
            : "タイトルの生成のエラーを閉じる"
        }
        onClick={onDismiss}
      >
        <X aria-hidden />
      </Button>
    </span>
  );

const SIDEBAR_SHORTCUT = USE_COMMAND_SHORTCUT ? "⌘B" : "Ctrl+B";

/** 左ペインの保存済みの絞り込みを、コマンドパレットの 2 段目で切り替える（#690）。 */
const savedFilterCommands = (
  target: SavedFilterSwitchTarget | undefined,
  showSidebar: () => void,
): CommandItem[] => {
  if (target === undefined || (target.saved.length === 0 && target.isDefault))
    return [];
  const keywords = [
    "フィルタ",
    "絞り込み",
    "保存",
    "切り替え",
    "左ペイン",
    "filter",
  ];
  const clearKeywords = [
    "条件なし",
    "解除",
    "リセット",
    "クリア",
    "なし",
    "clear",
  ];
  const appliedName = target.saved.find(
    (item) => item.id === target.appliedId,
  )?.name;
  const apply = (id: string | undefined) => {
    target.apply(id);
    showSidebar();
  };
  return [
    {
      id: "change-filter",
      label: "フィルタを変更…",
      detail:
        appliedName === undefined
          ? target.isDefault
            ? "条件なし"
            : "未保存の絞り込み"
          : `${appliedName}${target.modified ? "（変更あり）" : ""}`,
      keywords: [
        ...keywords,
        ...clearKeywords,
        ...target.saved.map((item) => item.name),
      ],
      icon: <Filter />,
      submenu: {
        placeholder: "フィルタ名を入力",
        items: [
          ...target.saved.map((item): CommandItem => {
            const applied = item.id === target.appliedId;
            return {
              id: `saved-filter:${item.id}`,
              label: item.name,
              keywords,
              detail: applied
                ? target.modified
                  ? "適用中（変更あり）"
                  : "適用中"
                : undefined,
              icon: applied ? <Check /> : <Filter />,
              run: () => apply(item.id),
            };
          }),
          {
            id: "saved-filter:none",
            label: "条件なし",
            detail: target.isDefault ? "適用中" : undefined,
            keywords: clearKeywords,
            icon: target.isDefault ? <Check /> : <FilterX />,
            run: () => apply(undefined),
          },
        ],
      },
      run: () => {},
    },
  ];
};

const GROUPING_ICONS: Record<SidebarGrouping, ReactNode> = {
  environment: <FolderTree />,
  tag: <Tags />,
  none: <TextAlignJustify />,
};

/**
 * コマンドパレットの、左ペインのタスクのまとめ方を切り替える操作（#537）。トップレベルには
 * 「タスクのグルーピング」を 1 件だけ出し、選ぶと 2 段目の一覧でまとめ方を選ぶ（#548）。
 * 適用中の絞り込みのまとめ方だけを変え（未保存の変更になる）、左ペインを開く。いまのまとめ方には「選択中」と印を付ける。
 */
const groupingCommands = (
  target: SavedFilterSwitchTarget | undefined,
  showSidebar: () => void,
): CommandItem[] => {
  if (target === undefined) return [];
  const order: readonly SidebarGrouping[] = ["environment", "tag", "none"];
  const keywords = [
    "グルーピング",
    "グループ",
    "まとめ方",
    "まとめる",
    "左ペイン",
    "フィルタ",
    "group",
  ];
  return [
    {
      id: "grouping",
      label: "タスクのグルーピング",
      detail: SIDEBAR_GROUPING_LABELS[target.grouping],
      keywords: [...keywords, ...order.map((g) => SIDEBAR_GROUPING_LABELS[g])],
      icon: GROUPING_ICONS[target.grouping],
      submenu: {
        placeholder: "まとめ方を入力（例: タグ）",
        items: order.map((grouping): CommandItem => {
          const current = grouping === target.grouping;
          return {
            id: `grouping:${grouping}`,
            label: SIDEBAR_GROUPING_LABELS[grouping],
            detail: current ? "選択中" : undefined,
            keywords: [SIDEBAR_GROUPING_COMMAND_LABELS[grouping], ...keywords],
            icon: current ? <Check /> : GROUPING_ICONS[grouping],
            run: () => {
              target.setGrouping(grouping);
              showSidebar();
            },
          };
        }),
      },
      run: () => {},
    },
  ];
};

export const App = ({ api }: { api: ApiClient }) => {
  const fetchGitHubStatuses = useCallback<GitHubStatusFetcher>(
    (urls) => api.links.githubStatuses({ urls }),
    [api],
  );
  const [status, setStatus] = useState<Status>();
  const chatDefaults = useChatDefaultsState(api);
  const [theme, setTheme] = useState<Theme>(loadTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teleportOpen, setTeleportOpen] = useState(false);
  const [cloudThreadsOpen, setCloudThreadsOpen] = useState<{
    taskId: string | null;
    id?: string;
    environmentId?: string;
  }>();
  const [cloudThreadsRevision, setCloudThreadsRevision] = useState(0);
  const [cloudThreadIndex, setCloudThreadIndex] = useState<
    Awaited<ReturnType<ApiClient["cloudThreads"]["index"]>>
  >([]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: opening/closing the cloud dialog requests a fresh sidebar index.
  useEffect(() => {
    let cancelled = false;
    void api.cloudThreads
      .index()
      .then((rows) => {
        if (!cancelled) setCloudThreadIndex(rows);
      })
      .catch(() => {
        if (!cancelled) setCloudThreadIndex([]);
      });
    return () => {
      cancelled = true;
    };
  }, [api, cloudThreadsRevision]);

  const [mobileOpen, setMobileOpen] = useState(false);
  const [routinesOpen, setRoutinesOpen] = useState(false);
  const [routineId, setRoutineId] = useState<string>();
  const [routines, setRoutines] = useState<
    Awaited<ReturnType<ApiClient["routines"]["list"]>>
  >([]);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [usageOpen, setUsageOpen] = useState(false);
  const [feedbackList, setFeedbackList] = useState<{
    open: boolean;
    scope?: FeedbackListScope;
  }>({ open: false });
  const openFeedbackList = useCallback((scope?: FeedbackListScope) => {
    setFeedbackList({ open: true, scope });
  }, []);
  /** コマンドパレットの「進捗の状態を変更…」のダイアログ（#372）。 */
  const [statusRequestOpen, setStatusRequestOpen] = useState(false);
  const tagList = useTagList(api);
  /** ヘッダーの右側の、開いている画面が操作ボタンを出す場所（#213）。 */
  const [headerActions, setHeaderActions] = useState<HTMLDivElement | null>(
    null,
  );
  const [sidebarOpen, setSidebarOpen] = useState(loadSidebarOpen);
  const toggleSidebar = useCallback(() => setSidebarOpen((open) => !open), []);
  useEffect(() => {
    window.addEventListener(RELATION_GRAPH_TOGGLE_SIDEBAR, toggleSidebar);
    return () =>
      window.removeEventListener(RELATION_GRAPH_TOGGLE_SIDEBAR, toggleSidebar);
  }, [toggleSidebar]);

  // 左サイドバーの幅（#185）。保存していなければ既定の幅で開き、画面の幅に収めて表示する
  const [savedSidebarWidth, setSavedSidebarWidth] = useState(loadSidebarWidth);
  const viewportWidth = useViewportWidth();
  const mobileScreen =
    (location.protocol === "https:" || window.parent !== window) &&
    viewportWidth < 640;
  // 右側のペインを開いている間は、メインと右側のペインの操作に必要な幅を残す（#209）
  const reservedMainWidth = useReservedMainWidth();
  const sidebarReserved =
    viewportWidth >= SIDE_BY_SIDE_MIN_VIEWPORT ? reservedMainWidth : 0;
  const sidebarWidth = clampSidebarWidth(
    savedSidebarWidth ?? DEFAULT_SIDEBAR_WIDTH,
    viewportWidth,
    sidebarReserved,
  );
  useEffect(() => {
    try {
      localStorage.setItem(SIDEBAR_KEY, sidebarOpen ? "1" : "0");
    } catch {
      // 覚えられなくても開閉はできる
    }
  }, [sidebarOpen]);
  // ⌘B（Ctrl+B）でサイドバーを開閉する
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // ノートの見たまま編集の太字など、入力欄がすでに使ったキーでは開閉しない
      if (event.defaultPrevented) return;
      const hasShortcutModifier = USE_COMMAND_SHORTCUT
        ? event.metaKey && !event.ctrlKey
        : event.ctrlKey || event.metaKey;
      if (
        hasShortcutModifier &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "b"
      ) {
        event.preventDefault();
        toggleSidebar();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);
  // コマンドパレット（#243）。⌘K（Ctrl+K）で開閉する。入力欄にフォーカスがあっても開く
  // 開いた時点で、回答の一括開閉の対象にする会話を決める（#285）
  const [palette, setPalette] = useState<{
    open: boolean;
    chatPopouts?: ReturnType<typeof currentChatPopouts>;
    columnWidthAdjustment?: ReturnType<typeof currentColumnWidthAdjustment>;
    note?: NoteModeTarget | undefined;
    noteGraph?: NoteGraphTarget | undefined;
    ownerDocument?: Document | undefined;
    answers?: AnswerToggleTarget | undefined;
    /** 左ペインのタスクのスレッド一覧の開閉（#382）。 */
    threads?: TaskThreadToggleTarget | undefined;
    /** 左ペインの保存済みの絞り込み（#439）。 */
    filters?: SavedFilterSwitchTarget | undefined;
    /** 開いたときに直接出す 2 段目の一覧の操作（#510）。 */
    submenu?: string | undefined;
    /** 所属タスク変更を開いたヘッダーの会話。 */
    moveChatId?: string | undefined;
  }>({ open: false });
  const setPaletteOpen = useCallback(
    (open: boolean) =>
      setPalette((prev) =>
        open
          ? {
              open: true,
              chatPopouts: currentChatPopouts(),
              columnWidthAdjustment: currentColumnWidthAdjustment(),
              note: currentNoteMode(),
              noteGraph: currentNoteGraph(),
              answers: currentAnswerToggle(),
              threads: currentTaskThreadToggle(),
              filters: currentSavedFilterSwitch(),
            }
          : { ...prev, open },
      ),
    [],
  );
  const paletteOpen = palette.open;
  /** 操作の 2 段目の一覧を直接開く（#510。ヘッダーの「…」の「所属タスクを変更」）。 */
  const openPaletteSubmenu = useCallback(
    (submenu: string, moveChatId?: string, ownerDocument?: Document) =>
      setPalette({
        open: true,
        chatPopouts: currentChatPopouts(),
        columnWidthAdjustment: currentColumnWidthAdjustment(),
        note: currentNoteMode(),
        noteGraph: currentNoteGraph(),
        answers: currentAnswerToggle(),
        threads: currentTaskThreadToggle(),
        filters: currentSavedFilterSwitch(),
        submenu,
        moveChatId,
        ownerDocument,
      }),
    [],
  );
  // 画面が表示された時点でパレットのショートカットを受け付ける。
  useLayoutEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        hasShortcutModifier(event) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.isComposing &&
        event.keyCode !== 229 &&
        !event.defaultPrevented &&
        event.key.toLowerCase() === "p"
      ) {
        event.preventDefault();
        openPaletteSubmenu("recent-threads");
        return;
      }
      if (
        hasShortcutModifier(event) &&
        !event.shiftKey &&
        !event.altKey &&
        !event.isComposing &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        setPalette((prev) =>
          prev.open && prev.ownerDocument === undefined
            ? { ...prev, open: false }
            : {
                open: true,
                chatPopouts: currentChatPopouts(),
                columnWidthAdjustment: currentColumnWidthAdjustment(),
                note: currentNoteMode(),
                noteGraph: currentNoteGraph(),
                answers: currentAnswerToggle(),
                threads: currentTaskThreadToggle(),
                filters: currentSavedFilterSwitch(),
              },
        );
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [openPaletteSubmenu]);
  useEffect(() => {
    const onPopupPalette = (event: Event) => {
      const doc = (event as CustomEvent<Document>).detail;
      const noteGraph = currentNoteGraph(doc);
      if (noteGraph === undefined) return;
      setPalette((previous) =>
        previous.open && previous.ownerDocument === doc
          ? { ...previous, open: false }
          : { open: true, ownerDocument: doc, noteGraph },
      );
    };
    window.addEventListener(NOTE_GRAPH_POPUP_PALETTE, onPopupPalette);
    return () =>
      window.removeEventListener(NOTE_GRAPH_POPUP_PALETTE, onPopupPalette);
  }, []);
  useEffect(() => {
    const doc = palette.ownerDocument;
    if (doc === undefined) return;
    const close = () =>
      setPalette((previous) =>
        previous.ownerDocument === doc ? { open: false } : previous,
      );
    doc.defaultView?.addEventListener("pagehide", close);
    return () => doc.defaultView?.removeEventListener("pagehide", close);
  }, [palette.ownerDocument]);
  /** コマンドパレットからサイドバーに頼む操作（検索欄を開く・タスクを作る）。 */
  const [sidebarRequest, setSidebarRequest] = useState<SidebarRequest>();
  const requestSidebar = useCallback(
    (kind: "search" | "toggleSearch" | "createTask") =>
      setSidebarRequest((prev) => ({ kind, nonce: (prev?.nonce ?? 0) + 1 })),
    [],
  );
  const openFullTextSearch = useCallback(() => {
    setSidebarOpen(true);
    requestSidebar("search");
  }, [requestSidebar]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !hasShortcutModifier(event) ||
        !event.shiftKey ||
        event.altKey ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.defaultPrevented ||
        event.key.toLowerCase() !== "f" ||
        paletteOpen ||
        document.querySelector(
          'dialog[open], [role="dialog"], [role="alertdialog"]',
        )
      )
        return;
      event.preventDefault();
      if (event.repeat) return;
      // サイドバーが閉じているときは、検索欄を開く操作を優先する。
      setSidebarOpen(true);
      requestSidebar(sidebarOpen ? "toggleSearch" : "search");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, requestSidebar, sidebarOpen]);
  /** 環境の設定を開く（ダイアログはサイドバーが持つ。閉じていても開ける。#271）。 */
  const editEnvironment = (environmentId: string) =>
    setSidebarRequest((prev) => ({
      kind: "editEnvironment",
      environmentId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  /** 開いたらメインの入力欄にフォーカスする会話（左ペイン・コマンドパレットの「新しいスレッド」。#243・#468）。 */
  const [focusComposerOf, setFocusComposerOf] = useState<string>();
  const [composerFocusRequest, setComposerFocusRequest] = useState<number>();
  /** コマンドパレットから分岐・経路グラフを開く要求（#644・#863）。 */
  const [graphOpenRequest, setGraphOpenRequest] = useState(0);
  /** 左ペインに分岐・経路グラフを表示しているか（#863）。 */
  const [sidebarGraphOpen, setSidebarGraphOpen] = useState(false);
  /** 左ペインの分岐・経路グラフの描画先コンテナ（#863）。 */
  const [sidebarGraphSlot, setSidebarGraphSlot] = useState<HTMLElement | null>(
    null,
  );
  const [chats, setChats] = useState<ChatDto[]>([]);
  const [recentThreads, setRecentThreads] = useState<RecentThreadEntry[]>(() =>
    loadRecentThreads(),
  );
  const routineIds = JSON.stringify(
    [
      ...new Set(
        chats.flatMap((chat) => (chat.routineId ? [chat.routineId] : [])),
      ),
    ].sort(),
  );
  useEffect(() => {
    if (routineIds === "[]" || routinesOpen) return;
    let current = true;
    void api.routines
      .list()
      .then((rows) => {
        if (current) setRoutines(rows);
      })
      .catch(() => {
        if (current) setRoutines([]);
      });
    return () => {
      current = false;
    };
  }, [api, routineIds, routinesOpen]);
  const [chatsLoaded, setChatsLoaded] = useState(false);
  /** タイトルを AI で付け直すときの状態。スレッド（groupId）またはタスクごと。 */
  const [titleJobs, setTitleJobs] = useState<ReadonlyMap<string, TitleJob>>(
    () => new Map(),
  );
  const editTaskSettings = (taskId: string) =>
    setSidebarRequest((prev) => ({
      kind: "editTask",
      taskId,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  const [tasks, setTasks] = useState<TaskDto[]>();
  const [pinnedTaskIds, setPinnedTaskIds] = useState<string[]>();
  useEffect(() => {
    let cancelled = false;
    void api.preferences
      .pinnedTaskIds()
      .then((ids) => {
        if (!cancelled) setPinnedTaskIds(ids);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);
  const setTaskPinned = async (id: string, pinned: boolean) => {
    setPinnedTaskIds(await api.preferences.setTaskPinned({ id, pinned }));
  };
  const [path, setPath] = useState(() => window.location.pathname);
  const [search, setSearch] = useState(() => window.location.search);
  const { targets: historyTargets, traverse } = useNavigationHistory();
  const selectedId = chatIdFromPath(path);
  const wikiRoute = wikiFromPath(path);
  const wikiState = window.history.state as {
    returnTo?: string;
    noteSource?: WikiPaneOpenSource;
  } | null;
  // 回答から Wiki を開いている間も、元のチャットの表示（HEAD を含む）と入力を保つ。
  const chatViewId =
    selectedId ??
    (wikiRoute === undefined
      ? undefined
      : chatIdFromPath(wikiState?.returnTo ?? ""));
  const [current, setCurrent] = useState<{
    chat: ChatDto;
    messages: ChatUIMessage[];
    page: HistoryPageDto | undefined;
  }>();
  const [loadError, setLoadError] = useState<string>();
  // 開いている会話の所属タスクが画面の外で変わったら（Claude がスレッドを移したときなど。#494）、
  // 取り直した一覧に合わせる（入力欄の下の環境名・タスクの情報を読み直さずに変える）
  useEffect(() => {
    setCurrent((previous) => {
      if (previous === undefined) return previous;
      const listed = chats.find((chat) => chat.id === previous.chat.id);
      return listed === undefined || listed.taskId === previous.chat.taskId
        ? previous
        : { ...previous, chat: { ...previous.chat, taskId: listed.taskId } };
    });
  }, [chats]);

  useEffect(() => {
    applyTheme(theme);
  }, [theme]);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      const next = await api.system.status();
      if (cancelled) return;
      setStatus(next);
      if (
        next.claude.state === "checking" ||
        Object.values(next.agents).some((agent) => agent.state === "checking")
      ) {
        setTimeout(poll, 1000);
      }
    };
    poll().catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [api]);

  const previousStatuses = useRef(new Map<string, string>());

  // この画面がアクティブかをサーバに知らせる（アクティブなら通知を省く。#350）
  usePresenceReport(api);
  const refreshChats = useCallback(async () => {
    const drafted = chatDraftIds();
    const next = await api.chats.list();
    // 承認待ちになった会話があれば、monet がアクティブでなかったときだけ通知する（#350）。
    // 出すかはサーバが承認待ちごとに 1 回だけ決めるので、タブが複数あっても重複しない
    for (const chat of newlyAwaiting(previousStatuses.current, next)) {
      void api.presence
        .claimApprovalNotice({ chatId: chat.id })
        .then(({ notify }) => {
          if (notify && !desktop) notifyAwaitingApproval(chat.title);
        })
        .catch(() => {});
    }
    previousStatuses.current = new Map(next.map((c) => [c.id, c.status]));
    // 削除した会話（ほかのタブで削除したものも）の下書きを消す（#490）
    pruneChatDrafts(
      next.map((c) => c.id),
      drafted,
    );
    setChats(next);
    setChatsLoaded(true);
  }, [api]);

  const archiveThread = async (id: string, archived: boolean) => {
    await api.chats.setArchived({ id, archived });
    await refreshChats();
  };

  const returnTaskId = isChromeReturnTab(search)
    ? taskIdFromPath(path)
    : undefined;
  const returnTaskName =
    returnTaskId === undefined
      ? undefined
      : tasks?.find((task) => task.id === returnTaskId)?.name;

  useEffect(() => {
    if (returnTaskId !== undefined) {
      document.title = returnTabTitle(returnTaskName);
      return;
    }
    document.title = titleFor(
      chats.filter((chat) => chat.status === "awaiting_approval").length,
    );
  }, [chats, returnTaskId, returnTaskName]);

  // 一覧は定期的に取り直す（別の会話の生成中・承認待ちを表示するため）
  useEffect(() => {
    void refreshChats();
    const timer = setInterval(() => void refreshChats(), LIST_POLL_MS);
    return () => clearInterval(timer);
  }, [refreshChats]);

  const [wikis, setWikis] = useState<WikiDto[]>([]);
  const [environments, setEnvironments] = useState<EnvironmentDto[]>([]);
  const taskMatchBasis = useMemo(
    () =>
      JSON.stringify([
        tasks
          ?.filter((task) => task.archivedAt === null)
          .map(({ id, updatedAt, progressUpdatedAt }) => [
            id,
            updatedAt,
            progressUpdatedAt,
          ]),
        environments.map(({ id, name }) => [id, name]),
      ]),
    [tasks, environments],
  );
  const refreshTasks = useCallback(async () => {
    const [nextTasks, nextWikis, nextEnvironments] = await Promise.all([
      api.tasks.list(),
      api.wikis.list(),
      api.environments.list(),
    ]);
    setTasks(nextTasks);
    setWikis(nextWikis);
    setEnvironments(nextEnvironments);
  }, [api]);

  useEffect(() => {
    void refreshTasks();
    // 外部の MCP サーバーが保存したタスクの変更も表示中の画面に反映する。
    const refreshVisible = () => {
      if (document.visibilityState === "visible") {
        void refreshTasks().catch(() => {});
      }
    };
    const timer = setInterval(refreshVisible, 5_000);
    document.addEventListener("visibilitychange", refreshVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshVisible);
    };
  }, [refreshTasks]);

  /**
   * 会話の送信・回答のあと。Claude がツールでタスクの進捗や名前を変えることがあるので（#187）、
   * スレッドと一緒にタスクも取り直す。
   */
  const refreshAfterActivity = useCallback(async () => {
    await Promise.all([refreshChats(), refreshTasks()]);
  }, [refreshChats, refreshTasks]);

  /** 検索結果から開いた発言（#115）。開いた会話でその発言へ移動する。 */
  const [focus, setFocus] = useState<{ chatId: string; messageId: string }>();
  const focusRef = useRef(focus);
  focusRef.current = focus;
  /** Wiki 画面から「元のチャットに追加」「元のチャットから分岐」を選んだときの指示（#557）。 */
  const [pendingNoteAsk, setPendingNoteAsk] = useState<NoteAskRequest>();

  const [wikiChatRequest, setWikiChatRequest] = useState<{ chatId: string }>();
  const [wikiChatId, setWikiChatId] = useState<string>();
  const navigationVersion = useRef(0);
  // 選んだ会話・タスクを URL に反映し、ブラウザの戻る・進むにも対応する
  const navigate = useCallback(
    (
      next: string,
      state?: { returnTo?: string; noteSource?: WikiPaneOpenSource },
    ) => {
      if (!allowRelationGraphNavigation()) return false;
      navigationVersion.current++;
      setWikiChatRequest(undefined);
      setFocus(undefined);
      if (isMobileScreen()) setSidebarOpen(false);
      if (window.location.pathname !== next) {
        pushHistory(next, state);
      }
      setPath(next);
      setSearch(window.location.search);
      return true;
    },
    [],
  );
  // 回答の中のタスクへのリンク（#363）。アーカイブしたタスクも開ける
  const taskIds = (tasks ?? []).map((task) => task.id).join(",");
  const taskLinks = useMemo<TaskLinks>(
    () => ({
      known: new Set(taskIds === "" ? [] : taskIds.split(",")),
      href: pathForTask,
      onOpen: (id) => navigate(pathForTask(id)),
    }),
    [taskIds, navigate],
  );
  const select = useCallback(
    (id: string | undefined) => {
      if (!navigate(pathForChat(id))) return;
      // スレッドを開き直したときにこの会話を表示する（#76）
      if (id !== undefined) {
        void api.chats
          .select({ id })
          .then(() => refreshChats())
          .catch(() => {});
      }
    },
    [navigate, api, refreshChats],
  );
  const selectThread = async (id: string) => {
    const chat = chats.find((item) => item.id === id);
    const task = tasks?.find((item) => item.id === chat?.taskId);
    if (chat?.wikiPageId == null || task === undefined) {
      select(id);
      return;
    }
    const pageId = chat.wikiPageId;
    // タスク限定 Wiki と環境の Wiki が異なる場合は、ノートの所属先を確認する。
    let environment = false;
    if (
      task.environmentWikiId !== null &&
      task.environmentWikiId !== task.wikiId
    ) {
      const version = ++navigationVersion.current;
      const page = await api.wiki.get({ id: pageId }).catch(() => undefined);
      if (version !== navigationVersion.current) return;
      environment = page?.wikiId === task.environmentWikiId;
    }
    if (!environment && task.wikiId === null) {
      select(id);
      return;
    }
    navigate(pathForWiki(task.id, pageId, environment));
    setWikiChatRequest({ chatId: id });
  };
  // 回答完了の通知を、開いているタブからブラウザの通知で出す。クリックでそのスレッドを開く（#495）
  useAnswerNotices(api, select);

  const searchChats = useCallback(
    (q: string, filters: SearchFilters) =>
      api.search.query({
        q,
        ...filters,
        kinds: filters.kinds === undefined ? undefined : [...filters.kinds],
        statuses:
          filters.statuses === undefined ? undefined : [...filters.statuses],
      }),
    [api],
  );
  const openSearchHit = useCallback(
    (chatId: string, messageId?: string) => {
      select(chatId);
      if (messageId !== undefined) setFocus({ chatId, messageId });
    },
    [select],
  );

  useEffect(() => {
    const onPopState = () => {
      navigationVersion.current++;
      setWikiChatRequest(undefined);
      setFocus(undefined);
      setPath(window.location.pathname);
      setSearch(window.location.search);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    setLoadError(undefined);
    if (chatViewId === undefined) {
      setCurrent(undefined);
      return;
    }
    let cancelled = false;
    // 履歴の一部だけを読み込む会話でも、これから表示する発言を含める
    const target = focusRef.current;
    const through =
      target?.chatId === chatViewId
        ? target.messageId
        : pendingAnchor(pathForChat(chatViewId));
    api.chats
      .get({ id: chatViewId, page: through === undefined ? {} : { through } })
      .then(({ chat, messages, page }) => {
        if (!cancelled) {
          setCurrent({ chat, messages: messages as ChatUIMessage[], page });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setCurrent(undefined);
          setLoadError("会話が見つかりません。");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [api, chatViewId]);

  // 一覧に出すタスク。会話を開いていればその所属先、そうでなければ URL のタスク
  const selectedChat =
    chats.find((chat) => chat.id === selectedId) ??
    (current?.chat.id === selectedId ? current?.chat : undefined);
  const routeTaskId = taskIdFromPath(path) ?? wikiRoute?.taskId;
  const taskId =
    selectedId !== undefined
      ? (selectedChat?.taskId ?? null)
      : routeTaskId !== undefined &&
          (tasks === undefined || tasks.some((task) => task.id === routeTaskId))
        ? routeTaskId
        : null;

  const task = tasks?.find((p) => p.id === taskId);
  /**
   * 作成と同時に作業を始めて、始められなかったときの理由（#402・#483・#607）。作ったタスクの概要に出す。
   */
  const [createNotice, setCreateNotice] = useState<{
    taskId: string;
    message: string;
  }>();
  useEffect(() => {
    if (window.parent === window || !tasks) return;
    const names = new Map(environments.map(({ id, name }) => [id, name]));
    const directory = {
      type: "monet:directory",
      environments: environments.map(({ id, name }) => ({ id, name })),
      tasks: tasks.map(
        ({ id, name, status, environmentId, updatedAt, archivedAt }) => ({
          id,
          name,
          status,
          updatedAt,
          archived: archivedAt !== null,
          environment: environmentId ? names.get(environmentId) : undefined,
        }),
      ),
    };
    notifyPanel(directory);
    return listenPanel((data) => {
      if (data.type === "monet:directory-request") notifyPanel(directory);
    });
  }, [tasks, environments]);
  useEffect(() => {
    if (window.parent === window) return;
    const selected = task
      ? { id: task.id, name: task.name, status: task.status }
      : null;
    const update = () =>
      notifyPanel({ type: "monet:selected", task: selected });
    update();
    return listenPanel((data) => {
      if (data.type === "monet:current") update();
      if (data.type === "monet:open") {
        const hit = data.hit as RelatedHit;
        if (hit.kind === "chat") openSearchHit(hit.id, hit.messageId);
        if (hit.kind === "task") navigate(pathForTask(hit.id));
        if (hit.kind === "wiki" && hit.taskId)
          navigate(pathForWiki(hit.taskId, hit.id, hit.environment));
      }
      if (
        data.type === "monet:create-linked" &&
        typeof data.name === "string" &&
        typeof data.url === "string" &&
        typeof data.requestId === "string"
      ) {
        const create = async () => {
          const created = await api.tasks.create({
            name: String(data.name),
            requestId: String(data.requestId),
            ...(typeof data.environmentId === "string" && data.environmentId
              ? { environmentId: data.environmentId }
              : {}),
            links: [
              {
                url: String(data.url),
                label: String(data.title || data.name).slice(0, 100),
              },
            ],
          });
          setCreateNotice(taskCreationNotice(created));
          notifyPanel({ type: "monet:added", created: created.id });
          await Promise.all([refreshTasks(), refreshChats()]).catch(() =>
            notifyPanel({
              type: "monet:notice",
              message: "タスクを作成しましたが、一覧を更新できませんでした。",
            }),
          );
        };
        void create().catch(() =>
          notifyPanel({
            type: "monet:notice",
            message: "タスクを作成できませんでした。",
          }),
        );
      }
      if (data.type === "monet:add-link" && typeof data.url === "string") {
        const targetTask = tasks?.find((item) => item.id === data.taskId);
        if (!targetTask) {
          notifyPanel({
            type: "monet:notice",
            message: "タスクが見つかりません。",
          });
          return;
        }
        const url = data.url;
        const add = async () => {
          const target = new URL(url);
          const links = await api.links.list({ taskId: targetTask.id });
          if (!links.some((link) => matchesPage(target, link.url)))
            await api.links.create({
              taskId: targetTask.id,
              url,
              label: String(data.title || target.hostname).slice(0, 100),
              description: "",
            });
          window.dispatchEvent(
            new CustomEvent("monet:links-updated", { detail: targetTask.id }),
          );
          notifyPanel({ type: "monet:added" });
        };
        void add().catch(() =>
          notifyPanel({
            type: "monet:notice",
            message: "関連リンクを追加できませんでした。",
          }),
        );
      }
    });
  }, [api, task, tasks, navigate, openSearchHit, refreshTasks, refreshChats]);
  /** 開いているタスクのスレッド（タスク概要に出す）。 */
  const taskGroups = useMemo(
    () =>
      task === undefined
        ? []
        : groupChats(listedChats(chats, selectedId)).filter(
            (group) => group.primary.taskId === task.id,
          ),
    [chats, selectedId, task],
  );
  const environmentWiki = wikiRoute?.environmentWiki ?? false;
  const wikiId = environmentWiki ? task?.environmentWikiId : task?.wikiId;
  const showWiki =
    wikiRoute !== undefined && task !== undefined && wikiId !== null;
  const wikiUnavailable =
    wikiRoute !== undefined && task !== undefined && wikiId === null;
  const wikiName = wikis.find((wiki) => wiki.id === wikiId)?.name;
  /** ヘッダーに出す、いま開いているものの名前。 */
  const headerTitle = isTaskListPath(path)
    ? "タスク一覧"
    : isArchivedTaskListPath(path)
      ? "アーカイブ済みのタスク"
      : showWiki
        ? `Wiki: ${wikiName ?? task.name}`
        : selectedId !== undefined
          ? selectedChat === undefined
            ? ""
            : selectedChat.title === ""
              ? "新しいスレッド"
              : selectedChat.title
          : (task?.name ?? "");
  const headerTitleRef = useRef<HTMLSpanElement>(null);
  const [headerTitleTruncated, setHeaderTitleTruncated] = useState(false);
  const showThreadTitleTooltip = selectedChat !== undefined && !showWiki;
  useLayoutEffect(() => {
    const title = headerTitleRef.current;
    if (title === null || !showThreadTitleTooltip || headerTitle === "") return;
    const measure = () => {
      setHeaderTitleTruncated(title.scrollWidth > title.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(title);
    return () => observer.disconnect();
  }, [headerTitle, showThreadTitleTooltip]);
  // Wiki のページ一覧（サイドバーの一覧とメインのページ表示で共有する）
  const wiki = useWikiPages(
    api,
    showWiki ? task.id : undefined,
    environmentWiki,
    wikiId,
  );
  const navigateWiki = (
    pageId: string | undefined,
    envWiki = environmentWiki,
    source = wikiState?.noteSource,
  ) => {
    if (task === undefined) return;
    // ページを移っても、実際に開いた会話と Wiki を維持する。
    navigate(
      pathForWiki(task.id, pageId, envWiki && task.wikiMode !== "environment"),
      {
        ...(wikiState?.returnTo === undefined
          ? {}
          : { returnTo: wikiState.returnTo }),
        ...(source === undefined ? {} : { noteSource: source }),
      },
    );
  };
  const models = status?.claude.state === "ready" ? status.claude.models : [];
  // 右側のペインで開いている会話。メインの会話とともに、新しい回答の印を外す（#234）
  const [sideChatIds, setSideChatIds] = useState<string[]>([]);
  // 画面ごとのサイドチャット（別ウィンドウも含む）。左ペインの印だけに使う（#1246）
  const [sideChatMarks, setSideChatMarks] = useState<SideChatMarks>({});
  // 初回の / だけで復元する。読み込み中の操作や明示的なリンクを上書きしない（#924）。
  const restorePending = useRef(path === "/" && search === "");
  useEffect(() => {
    if (!restorePending.current || !chatsLoaded || !tasks) return;
    restorePending.current = false;
    if (navigationVersion.current !== 0 || path !== "/") return;
    const next = lastView(chats, tasks);
    if (!next) return;
    replaceHistory(next);
    setPath(next);
    if (isMobileScreen()) setSidebarOpen(false);
  }, [chatsLoaded, chats, tasks, path]);

  const loadedChatId = current?.chat.id;
  const loadedTaskId = task?.id;
  useEffect(() => {
    if (returnTaskId !== undefined) return;
    if (selectedId && selectedId === loadedChatId) {
      rememberView(pathForChat(sideChatIds.at(-1) ?? selectedId));
    } else if (loadedTaskId && taskIdFromPath(path) === loadedTaskId) {
      rememberView(pathForTask(loadedTaskId));
    } else if (path === "/" && navigationVersion.current > 0) {
      rememberView(null);
    }
  }, [selectedId, loadedChatId, sideChatIds, loadedTaskId, path, returnTaskId]);

  const browserChatId = showWiki ? wikiChatId : chatViewId;
  const browserThread =
    chats.find((chat) => chat.id === browserChatId)?.groupId ||
    (current?.chat.id === browserChatId && current?.chat.groupId) ||
    browserChatId ||
    "";
  useLayoutEffect(() => {
    desktop?.postMessage({ kind: "browserThread", id: browserThread });
  }, [browserThread]);

  const openChatIds = [
    showWiki ? wikiChatId : chatViewId,
    ...sideChatIds,
  ].filter((id): id is string => id !== undefined);
  const unreadChatIds = new Set(
    chats.filter((chat) => chat.unreadToken).map((chat) => chat.id),
  );
  const [foreground, setForeground] = useState(() => document.hasFocus());
  const [limits, setLimits] = useState<string[]>([]);
  useEffect(() => {
    if (!desktop) return;
    const update = () => setForeground(document.hasFocus() && !document.hidden);
    document.addEventListener("visibilitychange", update);
    window.addEventListener("focus", update);
    window.addEventListener("blur", update);
    const refresh = () =>
      void api.limits
        .get({ agent: "claude-code" })
        .then((snapshot) =>
          setLimits(
            snapshot
              ? describeRateLimit(snapshot, Date.now()).details.slice(0, -1)
              : [],
          ),
        )
        .catch(() => {});
    refresh();
    const timer = setInterval(refresh, 60000);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", update);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", update);
    };
  }, [api]);
  const visibleKey = JSON.stringify(desktop && !foreground ? [] : openChatIds);
  useEffect(() => {
    if (desktop && chatsLoaded)
      desktop.postMessage({
        kind: "activity",
        visible: JSON.parse(visibleKey),
        rows: activityRows(chats, JSON.parse(visibleKey)),
        limits,
      });
  }, [chats, chatsLoaded, visibleKey, limits]);
  const reading = useRef(new Set<string>());
  useEffect(() => {
    const visible = new Set<string>(JSON.parse(visibleKey));
    for (const { id, unreadToken } of chats) {
      if (!unreadToken || !visible.has(id) || reading.current.has(unreadToken))
        continue;
      reading.current.add(unreadToken);
      void api.chats
        .markRead({ id, token: unreadToken })
        .then(() => {
          setChats((current) =>
            current.map((chat) => {
              if (chat.id !== id || chat.unreadToken !== unreadToken)
                return chat;
              const { unreadToken: _, ...read } = chat;
              return read;
            }),
          );
        })
        .catch(() => {})
        .finally(() => reading.current.delete(unreadToken));
    }
  }, [api, chats, visibleKey]);
  useEffect(() => {
    if (!desktop || !tasks || !chatsLoaded) return;
    const receive = async (event: Event) => {
      const detail = (event as CustomEvent).detail;
      if (detail?.kind !== "link") return;
      const target = parseLink(detail.url);
      if (!target) return;
      const { kind, id, child } = target;
      if (kind === "environment" && environments.some((e) => e.id === id)) {
        setSidebarRequest((prev) => ({
          kind: "editEnvironment",
          environmentId: id,
          nonce: (prev?.nonce ?? 0) + 1,
        }));
      } else if (kind === "thread") {
        const row = await api.chats.get({ id }).catch(() => null);
        if (row && (!child || row.messages.some((m) => m.id === child)))
          openSearchHit(id, child);
        else setLoadError("リンク先の会話または発言が見つかりません。");
      } else if (tasks.some((t) => t.id === id)) {
        if (kind === "task") navigate(pathForTask(id));
        if (
          (kind === "wiki" || kind === "environment-wiki") &&
          child &&
          (await api.wiki.get({ id: child }).catch(() => null))
        )
          navigate(pathForWiki(id, child, kind === "environment-wiki"));
      }
    };
    const copyMessage = (event: MouseEvent) => {
      if (!event.altKey || !(event.target instanceof Element)) return;
      const data = event.target.closest<HTMLElement>(
        "[data-message-chat]",
      )?.dataset;
      if (!data?.messageChat || !data.messageId) return;
      event.preventDefault();
      copyLink("thread/" + data.messageChat + "/message/" + data.messageId);
    };
    document.addEventListener("contextmenu", copyMessage);
    window.addEventListener("monet-desktop", receive);
    desktop.postMessage({ kind: "ready" });
    return () => {
      document.removeEventListener("contextmenu", copyMessage);
      window.removeEventListener("monet-desktop", receive);
    };
  }, [api, tasks, environments, chatsLoaded, openSearchHit, navigate]);
  const workspace = chatViewId === undefined ? undefined : current;
  const isThreadScreen = workspace !== undefined && !showWiki;
  // 環境共通のノートも、Wiki を開いた経路のタスクを使う。スレッド限定ノートは
  // ChatWorkspace 内のカラムなので、従来の経路グラフに現在地が表示される。
  const [graphPage, setGraphPage] = useState<WikiPageDto>();
  const isNoteScreen =
    showWiki && graphPage !== undefined && graphPage.id === wikiRoute.pageId;
  const canShowGraph = isThreadScreen || isNoteScreen;
  useEffect(() => {
    // ノートへの移動直後はページが未読込でもグラフ表示を維持する（#1091）。
    if (
      !canShowGraph &&
      selectedId === undefined &&
      wikiRoute?.pageId === undefined
    )
      setSidebarGraphOpen(false);
  }, [canShowGraph, selectedId, wikiRoute?.pageId]);
  /** タスクに所属している間はタスクの環境を使う。 */
  const environmentOf = (chat: ChatDto): EnvironmentDto | undefined => {
    const environmentId =
      chat.taskId === null
        ? chat.environmentId
        : tasks?.find((item) => item.id === chat.taskId)?.environmentId;
    return environments.find((environment) => environment.id === environmentId);
  };
  const taskContextFor = (chat: ChatDto) => ({
    task: tasks?.find((item) => item.id === chat.taskId),
    environment: environmentOf(chat),
    taskWikiId: tasks?.find((item) => item.id === chat.taskId)?.wikiId,
    onEditEnvironment: editEnvironment,
    onEditTaskSettings: editTaskSettings,
  });
  const openMoveThread = (chatId: string, ownerDocument?: Document) =>
    openPaletteSubmenu("move-thread", chatId, ownerDocument);
  const liveChatById = (id: string | undefined) =>
    chats.find((chat) => chat.id === id);

  const workspaceGroup =
    chats.find((chat) => chat.id === chatViewId)?.groupId ??
    workspace?.chat.groupId;

  const openTaskListView = (view: "active" | "archived") =>
    navigate(view === "active" ? TASK_LIST_PATH : ARCHIVED_TASK_LIST_PATH);
  /** タスクごとのスレッドの数（アーカイブ済みの一覧に出す）。 */
  const threadCounts = new Map<string, number>();
  for (const group of groupChats(listedChats(chats, undefined))) {
    const owner = group.primary.taskId;
    if (owner !== null)
      threadCounts.set(owner, (threadCounts.get(owner) ?? 0) + 1);
  }

  /**
   * 同じタスクにまだ何も送っていない会話があれば、新しく作らずにそれを開く。
   * 開いた会話の id を返す。
   */
  const newChat = async (owner: string | null): Promise<string> => {
    const blank = chats.find(
      (chat) => chat.taskId === owner && isBlankChat(chat),
    );
    if (
      blank !== undefined &&
      (owner !== null ||
        blank.environmentId ===
          (await api.preferences.defaultUnassignedEnvironment()))
    ) {
      select(blank.id);
      return blank.id;
    }
    // 既定の AI とモデル（#554。使えなければ Claude Code と最後に選んだモデル）で作る
    const chat = await api.chats.create({
      taskId: owner,
      ...defaultRunOf(
        status?.agents,
        chatDefaults.defaults,
        models,
        chatDefaults.agentDefaults,
        chatDefaults.modelEfforts,
      ),
    });
    await refreshChats();
    select(chat.id);
    return chat.id;
  };

  // 左ペインやコマンドパレットの「新しいスレッド」・Ctrl+N で開いた会話は、表示できたら入力欄に移る（#243・#468・#656）
  const shownChatId =
    current?.chat.id === chatViewId && !showWiki ? chatViewId : undefined;
  useEffect(() => {
    if (focusComposerOf === undefined || shownChatId !== focusComposerOf) {
      return;
    }
    const frame = requestAnimationFrame(() => {
      setFocusComposerOf(undefined);
      setComposerFocusRequest((count) => (count ?? 0) + 1);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusComposerOf, shownChatId]);

  // Ctrl+N で未所属の新しいスレッド（または未送信の未所属スレッド）を開き、入力欄にフォーカスする（#656）
  const creatingUnassignedRef = useRef(false);
  const openUnassignedThreadRef = useRef<() => void>(() => {});
  openUnassignedThreadRef.current = () => {
    if (creatingUnassignedRef.current) return;
    creatingUnassignedRef.current = true;
    void newChat(null)
      .then(setFocusComposerOf)
      .finally(() => {
        creatingUnassignedRef.current = false;
      });
  };
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target =
        event.target instanceof Node
          ? (event.target as EditableTargetLike)
          : null;
      const activeElement =
        document.activeElement instanceof Node
          ? (document.activeElement as EditableTargetLike)
          : null;
      if (
        !isNewUnassignedThreadShortcut(
          {
            key: event.key,
            ctrlKey: event.ctrlKey,
            metaKey: event.metaKey,
            altKey: event.altKey,
            shiftKey: event.shiftKey,
            isComposing: event.isComposing,
            repeat: event.repeat,
            defaultPrevented: event.defaultPrevented,
            target,
          },
          {
            paletteOpen,
            dialogOpen: hasOpenDialog(document),
            activeElement,
          },
        )
      ) {
        return;
      }
      event.preventDefault();
      openUnassignedThreadRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen]);

  /** 回答の一括開閉（#285）。パレットを開いた時点の対象の会話で、できる操作だけを有効にする。 */
  const answerToggles = answerToggleAvailability(palette.answers);
  /** タスクのスレッド一覧の一括開閉（#382）。パレットを開いた時点の左ペインの状態で決める。 */
  const threadToggles = answerToggleAvailability(palette.threads);
  /** コマンドパレットの「新しいスレッド」の作成先（#379）。 */
  const newThreadTargetName =
    taskId === null
      ? "未所属"
      : tasks?.find((item) => item.id === taskId)?.name;
  const newThreadTarget =
    newThreadTargetName === undefined
      ? undefined
      : `作成先: ${newThreadTargetName}`;
  /**
   * コマンドパレットの「所属タスクを変更」（#476）の対象。操作を呼び出した会話のスレッド。
   * タスク管理スレッド（#391）は移せないので対象にしない（操作ごと出さない）。
   */
  const moveChatId = palette.moveChatId ?? palette.answers?.chatId;
  const moveChat =
    moveChatId === undefined
      ? selectedChat
      : chats.find((chat) => chat.id === moveChatId);
  const movingChat =
    moveChat !== undefined &&
    !isCos(moveChat) &&
    moveChat.managesTaskId === null &&
    moveChat.wikiPageId === null
      ? moveChat
      : undefined;
  /**
   * コマンドパレットの「スレッドのタイトルをAIで更新」（#547）の対象。メインのチャットで開いている会話。
   * Wiki・タスク概要などを開いているときは undefined（操作を出さない）。
   */
  const titleTarget =
    selectedChat !== undefined && !showWiki ? selectedChat : undefined;
  /** ヘッダーに出す、開いているスレッドのタイトルの生成の状態（#547）。 */
  const headerTitleJob =
    titleTarget === undefined ? undefined : titleJobs.get(titleTarget.groupId);
  const taskTitleKey = task === undefined ? undefined : `task:${task.id}`;
  const taskTitleJob =
    taskTitleKey === undefined ? undefined : titleJobs.get(taskTitleKey);
  const isManagerThread = moveChat?.managesTaskId != null;
  // メインのチャットで通常のスレッドを開いたら直近の閲覧履歴へ記録する（#789）
  useEffect(() => {
    if (
      selectedChat === undefined ||
      showWiki ||
      selectedChat.managesTaskId !== null ||
      selectedChat.wikiPageId !== null
    ) {
      return;
    }
    const groupId =
      selectedChat.groupId === "" ? selectedChat.id : selectedChat.groupId;
    setRecentThreads((current) => {
      const head = current[0];
      if (head?.groupId === groupId && head.chatId === selectedChat.id) {
        return current;
      }
      const next = recordRecentThread(current, {
        groupId,
        chatId: selectedChat.id,
      });
      saveRecentThreads(next);
      return next;
    });
  }, [selectedChat, showWiki]);
  // 読み込み完了後に、削除されたスレッドを履歴から除外して localStorage も整える（#789）
  useEffect(() => {
    if (!chatsLoaded) return;
    const existing = new Set(
      chats
        .filter(
          (item) => item.managesTaskId === null && item.wikiPageId === null,
        )
        .map((item) => (item.groupId === "" ? item.id : item.groupId)),
    );
    setRecentThreads((current) => {
      const pruned = pruneRecentThreads(current, existing);
      if (pruned.length === current.length) return current;
      saveRecentThreads(pruned);
      return pruned;
    });
  }, [chats, chatsLoaded]);
  const threadMenu = (() => {
    if (!paletteOpen) return { items: [], searchItems: [], initialIndex: 0 };
    const eligible = chats.filter(
      (item) => item.managesTaskId === null && item.wikiPageId === null,
    );
    const groups = new Map(
      groupChats(eligible).map((group) => [group.groupId, group]),
    );
    const tasksById = new Map((tasks ?? []).map((item) => [item.id, item]));
    const routinesById = new Map(routines.map((item) => [item.id, item]));
    const currentGroupId =
      selectedChat !== undefined && !showWiki
        ? selectedChat.groupId === ""
          ? selectedChat.id
          : selectedChat.groupId
        : undefined;
    const items: CommandItem[] = [];
    const recent: CommandItem[] = [];
    const history = new Set(recentThreads.map((entry) => entry.groupId));
    const entries = [
      ...recentThreads,
      ...Array.from(groups.values())
        .filter((group) => !history.has(group.groupId))
        .map((group) => ({ groupId: group.groupId, chatId: group.primary.id })),
    ];
    for (const entry of entries) {
      const group = groups.get(entry.groupId);
      if (group === undefined) continue;
      const target =
        group.branches.find(
          (branch) =>
            branch.id === entry.chatId && branch.branchArchivedAt === null,
        ) ?? group.primary;
      const label = target.title === "" ? "新しいスレッド" : target.title;
      const ownerTask =
        target.taskId === null ? undefined : tasksById.get(target.taskId);
      const env = environmentOf(target);
      const routine =
        target.taskId === null && target.routineId != null
          ? routinesById.get(target.routineId)
          : undefined;
      const originParts: string[] = [];
      const keywords: string[] = [];
      if (ownerTask !== undefined) {
        originParts.push(ownerTask.name);
        keywords.push(ownerTask.name);
        if (env !== undefined && env.name !== ownerTask.name) {
          originParts.push(env.name);
          keywords.push(env.name);
        }
      } else if (target.routineId != null) {
        const routineLabel =
          routine !== undefined ? `ルーティン: ${routine.name}` : "ルーティン";
        originParts.push(routineLabel);
        keywords.push("ルーティン", "routine");
        if (routine !== undefined) keywords.push(routine.name);
        if (env !== undefined) {
          originParts.push(env.name);
          keywords.push(env.name);
        }
      } else {
        originParts.push("未所属");
        keywords.push("未所属", "unassigned");
        if (env !== undefined) {
          originParts.push(env.name);
          keywords.push(env.name);
        }
      }
      if (target.archivedAt !== null) {
        originParts.push("アーカイブ済み");
        keywords.push("アーカイブ", "archived");
      }
      if (currentGroupId === entry.groupId) {
        originParts.push("表示中");
      }
      const item: CommandItem = {
        id: `recent-thread:${entry.groupId}`,
        label,
        detail: originParts.join("・"),
        keywords,
        icon: <MessageSquareText />,
        run: () => navigate(pathForChat(target.id)),
      };
      items.push(item);
      if (history.has(entry.groupId)) recent.push(item);
    }
    return {
      items: recent,
      searchItems: items,
      initialIndex:
        recent.length > 1 && recent[0]?.id === `recent-thread:${currentGroupId}`
          ? 1
          : 0,
    };
  })();
  const [moveSuggestions, setMoveSuggestions] = useState<{
    chatId: string;
    taskId: string | null;
    suggestions: { taskId: string; reason?: string }[];
  }>();
  const moveRequest = useRef(0);
  const loadMoveSuggestions = (chat: ChatDto) => {
    const request = ++moveRequest.current;
    setMoveSuggestions(undefined);
    void api.chats.moveSuggestions({ id: chat.id }).then(
      (suggestions) => {
        if (request === moveRequest.current) {
          setMoveSuggestions({
            chatId: chat.id,
            taskId: chat.taskId,
            suggestions,
          });
        }
      },
      () => {},
    );
  };
  /** 「所属タスクを変更」の移動先（#476）。アーカイブしていないタスクと「未所属にする」。 */
  const moveTargets = (chat: ChatDto): CommandItem[] => {
    const environmentName = (environmentId: string | null) =>
      environments.find((environment) => environment.id === environmentId)
        ?.name;
    const eligible = (tasks ?? []).filter((item) => item.archivedAt === null);
    const byId = new Map(eligible.map((item) => [item.id, item]));
    const suggestions =
      moveSuggestions?.chatId === chat.id &&
      moveSuggestions.taskId === chat.taskId
        ? moveSuggestions.suggestions
        : [];
    const recommended = suggestions.flatMap(({ taskId, reason }) => {
      const item = byId.get(taskId);
      if (item === undefined || taskId === chat.taskId) return [];
      byId.delete(taskId);
      return [toCommand(item, true, reason)];
    });

    function toCommand(
      item: (typeof eligible)[number],
      recommended = false,
      reason?: string,
    ): CommandItem {
      const isCurrent = item.id === chat.taskId;
      const environment = environmentName(item.environmentId);
      return {
        id: `move-thread:${item.id}`,
        label: item.name,
        detail:
          [environment, isCurrent ? "現在の所属" : undefined, reason]
            .filter((text) => text !== undefined)
            .join("・") || undefined,
        keywords: environment === undefined ? [] : [environment],
        icon: isCurrent ? <Check /> : <LayoutDashboard />,
        recommended,
        returnFocus: true,
        run: () => {
          if (!isCurrent) void moveThread(chat.id, item.id);
        },
      };
    }

    return [
      ...recommended,
      ...Array.from(byId.values(), (item) => toCommand(item)),
      {
        id: "move-thread:none",
        label: "未所属にする",
        detail: chat.taskId === null ? "現在の所属" : undefined,
        keywords: ["未所属", "なし", "外す", "unassigned", "none"],
        icon: chat.taskId === null ? <Check /> : <FolderMinus />,
        returnFocus: true,
        run: () => {
          if (chat.taskId !== null) void moveThread(chat.id, null);
        },
      },
    ];
  };
  /** コマンドパレットの操作（#243）。どれも画面にある同じ操作と同じ処理を使う。 */
  /** 既定の AI とモデル（#554）を保存した・保存できなかったことを、少しのあいだ画面の下に出す。 */
  const [agentDefaultsNotice, setAgentDefaultsNotice] = useState<{
    tone: "info" | "error";
    text: string;
  }>();
  useEffect(() => {
    if (agentDefaultsNotice === undefined) return;
    const timer = setTimeout(() => setAgentDefaultsNotice(undefined), 6000);
    return () => clearTimeout(timer);
  }, [agentDefaultsNotice]);
  const chooseAgentDefaults = async (next: AgentDefaults | null) => {
    try {
      await chatDefaults.setAgentDefaults(next);
      setAgentDefaultsNotice({
        tone: "info",
        text:
          next === null
            ? "デフォルトで使うAI・モデルを初期値（Claude Code と、最後に選んだモデル）に戻しました。"
            : `デフォルトで使うAI・モデルを「${agentDefaultsLabel(next, status?.agents, models)}」にしました。`,
      });
    } catch (failure) {
      setAgentDefaultsNotice({
        tone: "error",
        text: `デフォルトで使うAI・モデルを保存できませんでした: ${
          failure instanceof Error ? failure.message : String(failure)
        }`,
      });
    }
  };
  const taskWikiCommands: CommandItem[] = (() => {
    const keywords = ["Wiki", "ノート", "一覧", "タスク", "wiki", "note"];
    const openWikiList = (environment: boolean) => {
      if (task === undefined) return;
      // 同じ一覧ならナビゲーションも表示状態のリセットも行わない。
      if (
        wikiRoute?.taskId === task.id &&
        wikiRoute.pageId === undefined &&
        environmentWiki === environment
      )
        return;
      // チャットから開いた Wiki と同様、元の会話の入力・HEAD・経路を保持する。
      navigate(
        pathForWiki(task.id, undefined, environment),
        wikiRoute !== undefined
          ? (wikiState ?? undefined)
          : selectedId !== undefined
            ? { returnTo: path }
            : undefined,
      );
    };
    const primary = task !== undefined && task.wikiId !== null;
    // 環境 Wiki だけを使うタスクの代表 Wiki は /wiki にある。
    // タスク限定モードでは環境に Wiki があっても候補に出さない。
    const additional =
      task?.wikiMode === "both" && task.environmentWikiId !== null;
    if (!primary && !additional) {
      return [
        {
          id: "open-task-wiki",
          label: "タスクのWiki一覧を開く",
          detail: task === undefined ? "所属タスクなし" : "利用できるWikiなし",
          keywords,
          icon: <BookOpen />,
          disabled: true,
          run: () => {},
        },
      ];
    }
    const both = primary && additional;
    const item = (environment: boolean, label: string): CommandItem => ({
      id: environment ? "open-environment-wiki" : "open-task-wiki",
      label,
      keywords,
      icon: <BookOpen />,
      run: () => openWikiList(environment),
    });
    return [
      ...(primary
        ? [
            item(
              false,
              both ? "タスク限定Wikiの一覧を開く" : "タスクのWiki一覧を開く",
            ),
          ]
        : []),
      ...(additional
        ? [item(true, both ? "環境のWiki一覧を開く" : "タスクのWiki一覧を開く")]
        : []),
    ];
  })();
  const openCos = async (id: string) => {
    try {
      const chat = await api.environments.openCos({ id });
      await refreshChats();
      select(chat.id);
    } catch {
      setAgentDefaultsNotice({
        tone: "error",
        text: "CoSを開けませんでした。環境を確認してください。",
      });
    }
  };
  const cosEnvironment = selectedChat
    ? environmentOf(selectedChat)
    : environments.find((e) => e.id === task?.environmentId);
  const cosCommand: CommandItem = {
    id: "open-cos",
    run: () => {},
    label: "CoSを開く",
    keywords: ["chief of staff", "環境", "窓口"],
    icon: <Sparkles />,
    submenu: {
      placeholder: "CoSを開く環境を選択",
      // 現在の環境を先頭に置き、残りは元の並びを保つ。keywords は付けない
      // （環境名だけで絞り込み、一致する限り現在の環境が先頭に残るようにする）
      items: [
        ...environments.filter((e) => e.id === cosEnvironment?.id),
        ...environments.filter((e) => e.id !== cosEnvironment?.id),
      ].map((e) => ({
        id: `cos:${e.id}`,
        keywords: [],
        label: e.name,
        ...(e.id === cosEnvironment?.id ? { detail: "現在の環境" } : {}),
        icon: <Sparkles />,
        run: () => void openCos(e.id),
      })),
    },
  };
  const commands: CommandItem[] = [
    ...(palette.chatPopouts ?? []).map((target) => ({
      id: `popout:${target.id}`,
      label: `${target.label}を別ウィンドウで開く`,
      detail: target.title,
      keywords: ["ポップアウト", "別窓", "popout", "window"],
      icon: <ExternalLink />,
      run: target.open,
    })),
    ...(palette.columnWidthAdjustment === undefined
      ? []
      : [
          {
            id: "adjust-column-widths",
            label: "カラム幅を一括調整",
            keywords: [
              "カラム",
              "幅",
              "一括",
              "調整",
              "column",
              "width",
              "resize",
            ],
            icon: <Columns3 />,
            run: palette.columnWidthAdjustment,
          },
        ]),
    ...(palette.noteGraph
      ? [
          {
            id: "open-note-relation-graph",
            label: "ノートの関係図を開く",
            detail: palette.noteGraph.title,
            keywords: ["関係図", "ノート", "relation graph", "note"],
            icon: <Network />,
            run: palette.noteGraph.open,
          },
        ]
      : []),
    ...(palette.note
      ? [
          {
            id: "toggle-note-mode",
            label: palette.note.editing
              ? "ノートを閲覧モードに切り替える"
              : "ノートを編集モードに切り替える",
            keywords: [
              "ノート",
              "note",
              palette.note.editing ? "read" : "edit",
            ],
            icon: <FileText />,
            shortcut: NOTE_MODE_SHORTCUT,
            run: () => palette.note?.toggle(),
          },
        ]
      : []),
    {
      id: "new-thread",
      label: "新しいスレッド",
      // 作成先（#379）。実行したときと同じ taskId から決める（タスクを読み込む前は出さない）
      detail: newThreadTarget,
      keywords: [
        "スレッド",
        "会話",
        "チャット",
        "新規",
        "作成",
        "new",
        "thread",
        "chat",
      ],
      icon: <MessageSquarePlus />,
      run: () => {
        void newChat(taskId).then(setFocusComposerOf);
      },
    },
    {
      id: "cloud-threads",
      label: "Claudeのクラウドスレッドを開く・登録する",
      ...(task === undefined ? {} : { detail: `タスク: ${task.name}` }),
      keywords: ["claude", "cloud", "クラウド", "セッション", "登録"],
      icon: <ExternalLink />,
      run: () => setCloudThreadsOpen({ taskId }),
    },
    // 上の操作はタスクを開いているとそのタスクの一覧になるので、未所属の一覧も開けるようにする。
    // 「未所属」は操作名に入れず補足に出す（「所属」の検索で「所属タスクを変更」より先に当たるため）
    ...(taskId === null
      ? []
      : [
          {
            id: "unassigned-cloud-threads",
            label: "Claudeのクラウドスレッドを開く・登録する",
            detail: "未所属",
            keywords: ["claude", "cloud", "クラウド", "セッション", "登録"],
            icon: <ExternalLink />,
            run: () => setCloudThreadsOpen({ taskId: null }),
          },
        ]),
    {
      id: "teleport-claude-cloud",
      label: "Claudeのクラウドセッションを取り込む",
      keywords: ["claude", "cloud", "teleport", "クラウド", "取り込み"],
      icon: <ExternalLink />,
      run: () => setTeleportOpen(true),
    },
    {
      id: "recent-threads",
      label: "スレッドへ移動",
      shortcut: USE_COMMAND_SHORTCUT ? "⌘P" : "Ctrl+P",
      keywords: [
        "最近",
        "直近開いたスレッド",
        "直近",
        "履歴",
        "スレッド",
        "会話",
        "戻る",
        "切り替え",
        "recent",
        "history",
        "thread",
      ],
      icon: <History />,
      submenu: {
        placeholder: "スレッド名・タスク名・環境名・ルーティン名を入力",
        ...threadMenu,
      },
      run: () => {},
    },
    {
      id: "search-threads",
      label: "スレッド・タスク・ノートを検索",
      keywords: [
        "検索",
        "探す",
        "スレッド",
        "会話",
        "タスク",
        "ノート",
        "Wiki",
        "search",
        "find",
      ],
      icon: <Search />,
      shortcut: USE_COMMAND_SHORTCUT ? "⌘⇧F" : "Ctrl+Shift+F",
      run: openFullTextSearch,
    },
    {
      id: "task-list",
      label: "タスク一覧",
      keywords: ["タスク", "一覧", "カンバン", "進捗", "tasks", "kanban"],
      icon: <LayoutList />,
      run: () => navigate(TASK_LIST_PATH),
    },
    ...(environments.length ? [cosCommand] : []),
    ...taskWikiCommands,
    ...(desktop
      ? [
          ...(selectedId ? [["スレッド", "thread/" + selectedId]] : []),
          ...(taskId ? [["タスク", "task/" + taskId]] : []),
          ...(wikiRoute?.pageId
            ? [
                [
                  "ノート",
                  (wikiRoute.environmentWiki ? "environment-wiki/" : "wiki/") +
                    wikiRoute.taskId +
                    "/" +
                    wikiRoute.pageId,
                ],
              ]
            : []),
          ...environments.map((e) => [
            "環境「" + e.name + "」",
            "environment/" + e.id,
          ]),
        ].map(([label, path]) => ({
          id: "monet-" + path,
          label: label + "のmonetリンクをコピー",
          keywords: ["リンク", "コピー"],
          icon: <LayoutList />,
          run: () => copyLink(String(path)),
        }))
      : []),
    {
      id: "new-task",
      label: "新しいタスク",
      keywords: ["タスク", "新規", "作成", "new", "task"],
      icon: <FolderPlus />,
      run: () => requestSidebar("createTask"),
    },
    {
      id: "change-task-status",
      label: "進捗の状態を変更…",
      keywords: [
        "進捗",
        "状態",
        "ステータス",
        "完了",
        "変更",
        "status",
        "progress",
      ],
      icon: <ListChecks />,
      // 今開いているタスク（タスク画面か、タスクに属するスレッド）があるときだけ（#372）
      disabled: task === undefined,
      run: () => setStatusRequestOpen(true),
    },
    {
      id: "conversation-path-graph",
      label: "分岐・経路グラフを表示",
      keywords: [
        "分岐",
        "経路",
        "グラフ",
        "会話",
        "サイドチャット",
        "カラム",
        "Wiki",
        "branch",
        "path",
        "graph",
      ],
      icon: <Network />,
      disabled: !canShowGraph,
      run: () => {
        setSidebarOpen(true);
        setSidebarGraphOpen(true);
        setGraphOpenRequest((count) => count + 1);
      },
    },
    // 開いているスレッドのタイトルを AI で付け直す（#547）。スレッドを開いているときだけ出す
    ...(titleTarget === undefined
      ? []
      : [
          {
            id: "regenerate-thread-title",
            label: "スレッドのタイトルをAIで更新",
            detail:
              titleJobs.get(titleTarget.groupId)?.state === "running"
                ? "生成中…"
                : undefined,
            keywords: [
              "スレッド",
              "タイトル",
              "名前",
              "AI",
              "更新",
              "付け直す",
              "生成",
              "title",
              "rename",
            ],
            icon: <Sparkles />,
            // 会話にメッセージがないとき・生成中は押せない
            disabled:
              isBlankChat(titleTarget) ||
              titleJobs.get(titleTarget.groupId)?.state === "running",
            run: () => void regenerateTitle(titleTarget),
          } satisfies CommandItem,
        ]),
    ...(task === undefined || taskTitleKey === undefined
      ? []
      : [
          {
            id: "regenerate-task-title",
            label: "タスクのタイトルをAIで更新",
            detail: taskTitleJob?.state === "running" ? "生成中…" : undefined,
            keywords: ["タスク", "名前", "付け直す", "生成", "title", "rename"],
            icon: <Sparkles />,
            disabled: taskTitleJob?.state === "running",
            run: () =>
              void runTitleJob(
                taskTitleKey,
                () => api.tasks.generateTitle({ id: task.id }),
                refreshTasks,
                "タスクのタイトルを生成できませんでした。",
              ),
          } satisfies CommandItem,
        ]),
    // 新規スレッド・推奨アクションの自動実行に使う AI とモデル（#554）
    agentDefaultsCommand({
      current: agentDefaultsOf(
        chatDefaults.agentDefaults,
        chatDefaults.defaults,
      ),
      explicit: chatDefaults.agentDefaults != null,
      agents: status?.agents,
      claudeModels: models,
      onChoose: (next) => void chooseAgentDefaults(next),
    }),
    // 開いているスレッドの所属タスクを変える（#476）。タスク管理スレッドでは出さない
    ...(isManagerThread || (moveChat && isCos(moveChat))
      ? []
      : [
          {
            id: "move-thread",
            label: "所属タスクを変更",
            keywords: [
              "スレッド",
              "タスク",
              "所属",
              "移動",
              "移す",
              "変更",
              "未所属",
              "move",
              "task",
            ],
            icon: <FolderInput />,
            // スレッドを開いていないとき（タスク概要・Wiki など）は押せない
            disabled: movingChat === undefined,
            submenu:
              movingChat === undefined
                ? undefined
                : {
                    placeholder: "移動先のタスク名・環境名を入力",
                    description: `「${movingChat.title}」のスレッド全体（すべての分岐を含む）を移動します。`,
                    items: moveTargets(movingChat),
                    onOpen: () => loadMoveSuggestions(movingChat),
                  },
            run: () => {},
          } satisfies CommandItem,
        ]),
    {
      id: "expand-task-threads",
      label: "タスクのスレッド一覧をすべて展開",
      keywords: [
        "スレッド",
        "タスク",
        "左ペイン",
        "展開",
        "開く",
        "すべて",
        "一括",
        "expand",
        "threads",
      ],
      icon: <ChevronsUpDown />,
      disabled: !threadToggles.expand,
      run: () => palette.threads?.setAll(true),
    },
    {
      id: "collapse-task-threads",
      label: "タスクのスレッド一覧をすべて折りたたむ",
      keywords: [
        "スレッド",
        "タスク",
        "左ペイン",
        "折りたたむ",
        "閉じる",
        "すべて",
        "一括",
        "collapse",
        "threads",
      ],
      icon: <ChevronsDownUp />,
      disabled: !threadToggles.collapse,
      run: () => palette.threads?.setAll(false),
    },
    {
      id: "expand-answers",
      label: "すべての回答を展開",
      keywords: ["回答", "展開", "開く", "すべて", "一括", "expand", "answers"],
      icon: <ChevronsUpDown />,
      disabled: !answerToggles.expand,
      run: () => palette.answers?.setAll(true),
    },
    {
      id: "collapse-answers",
      label: "すべての回答を折りたたむ",
      keywords: [
        "回答",
        "折りたたむ",
        "閉じる",
        "すべて",
        "一括",
        "collapse",
        "answers",
      ],
      icon: <ChevronsDownUp />,
      disabled: !answerToggles.collapse,
      run: () => palette.answers?.setAll(false),
    },
    // 処理の種類・モデルごとの使用量（#489）
    {
      id: "usage",
      label: "使用量",
      keywords: [
        "使用量",
        "トークン",
        "費用",
        "コスト",
        "モデル",
        "usage",
        "tokens",
        "cost",
      ],
      icon: <ChartColumn />,
      run: () => setUsageOpen(true),
    },
    // 推奨アクションへのフィードバック一覧（#611）
    {
      id: "recommendation-feedback",
      label: "推奨アクションのフィードバック",
      keywords: [
        "推奨アクション",
        "フィードバック",
        "提案",
        "振り返り",
        "feedback",
        "recommendations",
      ],
      icon: <MessageSquareText />,
      run: () => openFeedbackList(),
    },
    // 左ペインの保存済みの絞り込みの切り替え（#439）。フィルタパネルで選んだときと同じ処理で適用する
    ...savedFilterCommands(palette.filters, () => setSidebarOpen(true)),
    // 左ペインのタスクのまとめ方の切り替え（#537）
    ...groupingCommands(palette.filters, () => setSidebarOpen(true)),
  ];

  /** environmentId を渡すとその環境に、無ければ同じ名前の環境を新しく作って入れる。 */
  const createTask = async (input: NewTaskInput) => {
    const description = input.description?.trim() ?? "";
    const task = await api.tasks.create({
      name: input.name,
      ...(input.environmentId === undefined
        ? {}
        : { environmentId: input.environmentId }),
      ...(input.tagId === undefined ? {} : { tagIds: [input.tagId] }),
      ...(description === "" ? {} : { description }),
      ...(input.links === undefined || input.links.length === 0
        ? {}
        : { links: input.links }),
      ...(input.requestId === undefined ? {} : { requestId: input.requestId }),
      ...(input.urlDraft === undefined ? {} : { urlDraft: input.urlDraft }),
    });
    setCreateNotice(taskCreationNotice(task));
    await Promise.all([refreshTasks(), refreshChats()]);
    // URL からのバックグラウンド自動入力のときは、いま開いている画面で作業を続けられるように移動しない（#465）
    if (input.urlDraft === undefined) {
      navigate(pathForTask(task.id));
    }
  };
  // バックグラウンド自動入力が進んでいるタスクがあれば、完了をすぐ画面に反映する（#465）
  const hasRunningUrlDraft =
    tasks?.some((item) => item.urlDraft?.status === "running") ?? false;
  useEffect(() => {
    if (!hasRunningUrlDraft) return;
    const timer = setInterval(() => {
      void refreshTasks().catch(() => {});
      void refreshChats().catch(() => {});
    }, 1_500);
    return () => clearInterval(timer);
  }, [hasRunningUrlDraft, refreshTasks, refreshChats]);
  /** タスク作成時に推奨アクションで作業を始めるか（#402・#483・#607）。 */
  const [startGoalOnCreate, setStartGoalOnCreate] = useState(false);
  const refreshStartGoalOnCreate = useCallback(() => {
    api.preferences
      .startGoalOnCreate()
      .then(setStartGoalOnCreate)
      .catch(() => {});
  }, [api]);
  useEffect(() => refreshStartGoalOnCreate(), [refreshStartGoalOnCreate]);

  const [relatedLinkPatterns, setRelatedLinkPatterns] = useState<
    string[] | null
  >();
  useEffect(() => {
    let cancelled = false;
    api.preferences
      .relatedLinkPatterns()
      .then((patterns) => {
        if (!cancelled) setRelatedLinkPatterns(patterns);
      })
      .catch(() => {
        if (!cancelled) setRelatedLinkPatterns(null);
      });
    return () => {
      cancelled = true;
    };
  }, [api]);

  const createEnvironment = async (input: EnvironmentInput) => {
    await api.environments.create(input);
    await refreshTasks();
  };

  const updateEnvironment = async (id: string, input: EnvironmentInput) => {
    await api.environments.update({ id, ...input });
    await refreshTasks();
  };

  const deleteEnvironment = async (id: string) => {
    await api.environments.delete({ id });
    setCloudThreadsRevision((value) => value + 1);
    await refreshTasks();
  };

  const setTaskEnvironment = async (id: string, environmentId: string) => {
    await api.tasks.setEnvironment({ id, environmentId });
    setCloudThreadsRevision((value) => value + 1);
    await refreshTasks();
  };

  const pickDirectory = async () => (await api.system.pickDirectory()).path;

  const renameTask = async (id: string, name: string) => {
    await api.tasks.rename({ id, name });
    await refreshTasks();
  };

  const deleteTask = async (id: string) => {
    await api.tasks.delete({ id });
    setCloudThreadsRevision((value) => value + 1);
    clearDraft(taskDraftKey(id));
    await Promise.all([refreshTasks(), refreshChats()]);
    // 開いているタスク（またはその会話）を消したときだけ移動する
    if (id === taskId) navigate(pathForTask(null));
  };

  /** タスクをアーカイブする・復元する（#241）。開いている画面はそのまま。 */
  const setTaskArchived = async (id: string, archived: boolean) => {
    await api.tasks.setArchived({ id, archived });
    await refreshTasks();
  };

  const renameWiki = async (id: string, name: string) => {
    await api.wikis.rename({ id, name });
    await refreshTasks();
  };

  const setWikiMode = async (id: string, wikiMode: TaskWikiMode) => {
    await api.tasks.setWikiMode({ id, wikiMode });
    await refreshTasks();
  };

  const setAutoTerms = async (id: string, enabled: boolean) => {
    await api.tasks.setAutoTerms({ id, enabled });
    await refreshTasks();
  };

  /**
   * コマンドパレットから、開いているスレッドの所属タスクを変える（#476）。左ペインの操作と同じ
   * `chats.setTask` を使う。スレッドは開いたまま（所属先の表示はスレッドに合わせて変わる）。
   */
  const moveThread = async (chatId: string, next: string | null) => {
    const moved = await api.chats.setTask({ id: chatId, taskId: next });
    // 開いている会話の所属（入力欄の下の環境名・タスクの情報）も、読み直さずにすぐ変える
    setCurrent((previous) =>
      previous !== undefined && previous.chat.groupId === moved.groupId
        ? { ...previous, chat: { ...previous.chat, taskId: moved.taskId } }
        : previous,
    );
    await refreshChats();
  };

  /**
   * 開いている会話の設定（未所属のスレッドのディレクトリ。#509）を変えたあと。スレッドで共有する値を
   * 読み直さずに反映し、一覧も取り直す。
   */
  const applyChatChange = (changed: ChatDto) => {
    setCurrent((previous) =>
      previous !== undefined && previous.chat.groupId === changed.groupId
        ? {
            ...previous,
            chat: {
              ...previous.chat,
              cwd: changed.cwd,
              taskId: changed.taskId,
              environmentId: changed.environmentId,
              additionalDirectories: changed.additionalDirectories,
            },
          }
        : previous,
    );
    void refreshChats();
  };

  const setTask = async (chatId: string, next: string | null) => {
    await api.chats.setTask({ id: chatId, taskId: next });
    // 開いている会話を今の一覧から外したら、一覧ごと移動せずにこのタスクに留まる
    if (chatId === selectedId && next !== taskId) {
      navigate(pathForTask(taskId));
    }
    await refreshChats();
  };

  const rename = async (id: string, title: string) => {
    await api.chats.rename({ id, title });
    await refreshChats();
  };

  /**
   * 開いている会話の質問と回答から、スレッドのタイトルを AI で付け直す（#547）。結果は実行したときのスレッドに
   * 反映する（サーバがスレッドを決めるので、生成中にほかのスレッドへ移ってもよい）。生成中に利用者が名前を
   * 変えていたら、サーバが変えた名前を残す。
   */
  const regenerateTitle = (chat: ChatDto) =>
    runTitleJob(
      chat.groupId,
      () => api.chats.generateTitle({ id: chat.id }),
      refreshChats,
      "スレッドのタイトルを生成できませんでした。",
    );

  const runTitleJob = async (
    key: string,
    generate: () => Promise<unknown>,
    refresh: () => Promise<unknown>,
    failureMessage: string,
  ) => {
    setTitleJobs((previous) =>
      new Map(previous).set(key, { state: "running" }),
    );
    try {
      await generate();
      dismissTitleJob(key);
    } catch (error) {
      setTitleJobs((previous) =>
        new Map(previous).set(key, {
          state: "failed",
          message:
            error instanceof Error && error.message !== ""
              ? error.message
              : failureMessage,
        }),
      );
    }
    await refresh();
  };
  const dismissTitleJob = (key: string) =>
    setTitleJobs((previous) => {
      const next = new Map(previous);
      next.delete(key);
      return next;
    });

  const remove = async (id: string) => {
    await api.chats.delete({ id });
    if (id === selectedId) {
      select(undefined);
    }
    await refreshChats();
  };

  const chrome =
    status?.canFocusChromeTab &&
    isLoopbackHost(location.hostname) &&
    !navigator.userAgent.includes("MonetDesktop/")
      ? api.chrome
      : undefined;
  const content = (
    <ChatDefaultsContext.Provider value={chatDefaults}>
      <AgentsContext.Provider value={status?.agents}>
        <TaskLinksContext.Provider value={taskLinks}>
          <TagsContext.Provider value={tagList}>
            <RecommendationFeedbackContext.Provider value={openFeedbackList}>
              {/* biome-ignore lint/a11y/noStaticElementInteractions: 子のリンク（別窓の Portal を含む）のクリックを委譲するだけ。 */}
              {/* biome-ignore lint/a11y/useKeyWithClickEvents: リンクの Enter 操作も click が発生する。 */}
              <div
                onClick={(event) => void focusExternalLink(event, chrome)}
                className={
                  mobileScreen
                    ? "flex h-full [&>#sidebar]:fixed [&>#sidebar]:inset-y-0 [&>#sidebar]:left-0 [&>#sidebar]:z-40"
                    : "flex h-full"
                }
              >
                <Sidebar
                  api={api}
                  id="sidebar"
                  hidden={!sidebarOpen}
                  width={
                    mobileScreen
                      ? Math.min(viewportWidth - 48, 320)
                      : sidebarWidth
                  }
                  chats={listedChats(chats, selectedId)}
                  tasks={tasks ?? []}
                  snoozeNoticesReady={tasks !== undefined && chatsLoaded}
                  onAcknowledgeSnoozeExpiry={async (id, expiredAt) => {
                    await api.tasks.acknowledgeSnoozeExpiry({ id, expiredAt });
                    await refreshTasks();
                  }}
                  pinnedTaskIds={pinnedTaskIds}
                  onSetTaskPinned={setTaskPinned}
                  environments={environments}
                  wikis={wikis}
                  defaultDirectory={status?.cwd}
                  taskId={taskId}
                  selectedId={showWiki ? wikiChatId : selectedId}
                  openChatIds={openChatIds}
                  sideChatIds={Object.values(sideChatMarks).flat()}
                  openTaskId={
                    selectedId === undefined && wikiRoute === undefined
                      ? task?.id
                      : undefined
                  }
                  openWikiTaskId={
                    showWiki && !environmentWiki ? task.id : undefined
                  }
                  openEnvironmentWikiId={
                    showWiki && environmentWiki ? task.environmentId : null
                  }
                  onNewInTask={(id) =>
                    void newChat(id).then(setFocusComposerOf)
                  }
                  onSelect={selectThread}
                  onRename={rename}
                  onDelete={remove}
                  onOpenTask={(id) => navigate(pathForTask(id))}
                  onOpenWiki={(id, environment) =>
                    navigate(pathForWiki(id, undefined, environment))
                  }
                  onOpenWikiPage={(id, pageId, environment) =>
                    navigate(pathForWiki(id, pageId, environment))
                  }
                  onCreateTask={createTask}
                  onDraftTaskFromUrl={(url) => api.tasks.draftFromUrl({ url })}
                  startGoalOnCreate={startGoalOnCreate}
                  onCreateEnvironment={createEnvironment}
                  onUpdateEnvironment={updateEnvironment}
                  onDeleteEnvironment={deleteEnvironment}
                  onPickDirectory={pickDirectory}
                  onSetTaskEnvironment={setTaskEnvironment}
                  onSetTaskAdditionalDirectories={async (id, directories) => {
                    const saved = await api.tasks.setAdditionalDirectories({
                      id,
                      directories,
                    });
                    setTasks((current) =>
                      current?.map((item) =>
                        item.id === id
                          ? {
                              ...item,
                              additionalDirectories:
                                saved.additionalDirectories,
                              updatedAt: saved.updatedAt,
                            }
                          : item,
                      ),
                    );
                  }}
                  onRenameWiki={renameWiki}
                  onRenameTask={renameTask}
                  onDeleteTask={deleteTask}
                  onArchiveTask={(id) => setTaskArchived(id, true)}
                  onArchiveThread={archiveThread}
                  unreadChatIds={unreadChatIds}
                  cosChats={chats.filter(isCos)}
                  onLoadThreadPreview={(chatId) =>
                    api.chats.preview({ id: chatId })
                  }
                  onSetTask={setTask}
                  onSetAutoTerms={setAutoTerms}
                  onSetWikiMode={setWikiMode}
                  onOpenGeneralSettings={() => setSettingsOpen(true)}
                  cloudThreads={cloudThreadIndex}
                  selectedCloudThreadId={cloudThreadsOpen?.id}
                  onOpenCloudThreads={(id, thread) =>
                    setCloudThreadsOpen({
                      taskId: id,
                      ...(thread
                        ? { id: thread.id, environmentId: thread.environmentId }
                        : {}),
                    })
                  }
                  onOpenMobile={() => setMobileOpen(true)}
                  routines={routines}
                  onReadRoutine={async (id) => {
                    await api.routines.markAllRead({ id });
                    await refreshChats();
                  }}
                  onOpenRoutines={(id) => {
                    setRoutineId(id);
                    setRoutinesOpen(true);
                  }}
                  onOpenTagSettings={() => setTagsOpen(true)}
                  onOpenUsage={() => setUsageOpen(true)}
                  onOpenRecommendationFeedback={() => openFeedbackList()}
                  onOpenCos={openCos}
                  onSearch={searchChats}
                  onOpenSearchHit={openSearchHit}
                  request={sidebarRequest}
                  graphOpen={sidebarGraphOpen && canShowGraph}
                  graphSlotRef={setSidebarGraphSlot}
                  canShowGraph={canShowGraph}
                  onCloseGraph={() => setSidebarGraphOpen(false)}
                  onOpenGraph={() => {
                    setSidebarOpen(true);
                    setSidebarGraphOpen(true);
                    setGraphOpenRequest((count) => count + 1);
                  }}
                />
                {sidebarOpen && mobileScreen && (
                  <button
                    type="button"
                    aria-label="会話に戻る"
                    className="fixed inset-0 z-30 bg-black/30"
                    onClick={toggleSidebar}
                  />
                )}
                {sidebarOpen && !mobileScreen && (
                  <PaneResizer
                    side="left"
                    label="サイドバーの幅"
                    title="ドラッグしてサイドバーの幅を変える（←→ キーでも変えられます）"
                    controls="sidebar"
                    width={sidebarWidth}
                    {...sidebarWidthRange(viewportWidth, sidebarReserved)}
                    onResize={setSavedSidebarWidth}
                    onCommit={saveSidebarWidth}
                  />
                )}
                <main
                  className="relative flex min-w-0 flex-1 flex-col"
                  data-claude-state={status?.claude.state ?? "connecting"}
                >
                  <header className="flex h-12 shrink-0 items-center gap-2 border-b px-2">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 text-muted-foreground"
                      aria-label={
                        sidebarOpen ? "サイドバーを閉じる" : "サイドバーを開く"
                      }
                      title={`${sidebarOpen ? "サイドバーを閉じる" : "サイドバーを開く"}（${SIDEBAR_SHORTCUT}）`}
                      aria-expanded={sidebarOpen}
                      aria-controls="sidebar"
                      onClick={toggleSidebar}
                    >
                      {sidebarOpen ? <PanelLeftClose /> : <PanelLeftOpen />}
                    </Button>
                    <div className="flex shrink-0 items-center">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground"
                        aria-label="戻る"
                        title="戻る"
                        disabled={historyTargets.back === undefined}
                        onClick={() => traverse(historyTargets.back)}
                      >
                        <ArrowLeft aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 text-muted-foreground"
                        aria-label="進む"
                        title="進む"
                        disabled={historyTargets.forward === undefined}
                        onClick={() => traverse(historyTargets.forward)}
                      >
                        <ArrowRight aria-hidden />
                      </Button>
                    </div>
                    <div className="flex min-w-0 flex-1 items-center gap-1">
                      <div className="group/header-title relative min-w-0">
                        <span
                          ref={headerTitleRef}
                          className="block truncate font-medium text-sm"
                        >
                          {headerTitle}
                        </span>
                        {showThreadTitleTooltip && headerTitleTruncated && (
                          <span
                            role="tooltip"
                            aria-hidden
                            className="pointer-events-none invisible absolute top-full left-0 z-40 mt-1 w-max max-w-full rounded-md border bg-popover px-2 py-1 text-popover-foreground text-sm shadow-md [overflow-wrap:anywhere] group-hover/header-title:visible"
                          >
                            {headerTitle}
                          </span>
                        )}
                      </div>
                      {titleTarget !== undefined && (
                        <TitleJobStatus
                          job={headerTitleJob}
                          onDismiss={() => dismissTitleJob(titleTarget.groupId)}
                        />
                      )}
                      {taskTitleKey !== undefined && (
                        <TitleJobStatus
                          job={taskTitleJob}
                          task
                          onDismiss={() => dismissTitleJob(taskTitleKey)}
                        />
                      )}
                      {selectedId !== undefined && task !== undefined && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="size-8 text-muted-foreground"
                          title={`「${task.name}」のタスク概要を開く`}
                          aria-label={`「${task.name}」のタスク概要を開く`}
                          onClick={() => navigate(pathForTask(task.id))}
                        >
                          <FileText aria-hidden />
                        </Button>
                      )}
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {/* 開いている画面の操作（Wiki の概要と操作ボタンなど。#213） */}
                      <div
                        ref={setHeaderActions}
                        className="flex items-center gap-1 empty:hidden"
                      />
                      {!mobileScreen && <ClaudeStatusBadge status={status} />}
                    </div>
                  </header>
                  {mobileScreen && (
                    <div className="px-2 break-words empty:hidden">
                      <ClaudeStatusBadge status={status} />
                    </div>
                  )}
                  <RetainedColumnView
                    view={
                      workspace !== undefined
                        ? {
                            identity: workspace.chat.id,
                            activate: () => {
                              if (
                                window.location.pathname !==
                                pathForChat(workspace.chat.id)
                              )
                                select(workspace.chat.id);
                            },
                            loading: workspace.chat.id !== chatViewId,
                            family: workspaceGroup || workspace.chat.id,
                            node: (
                              <div
                                className={
                                  showWiki ? "hidden" : "flex min-h-0 flex-1"
                                }
                              >
                                <ChatWorkspace
                                  onAddTaskThread={(id) =>
                                    void newChat(id).then(setFocusComposerOf)
                                  }
                                  key={workspaceGroup || workspace.chat.id}
                                  api={api}
                                  relatedLinkPatterns={
                                    relatedLinkPatterns ?? []
                                  }
                                  chat={workspace.chat}
                                  initialMessages={workspace.messages}
                                  initialPage={workspace.page}
                                  loading={workspace.chat.id !== chatViewId}
                                  models={models}
                                  cwd={workspace.chat.cwd}
                                  environment={environmentOf(workspace.chat)}
                                  onEditEnvironment={editEnvironment}
                                  onEditTaskSettings={editTaskSettings}
                                  taskContextFor={taskContextFor}
                                  onActivity={refreshAfterActivity}
                                  branches={chats.filter(
                                    (chat) =>
                                      chat.groupId === workspace.chat.groupId,
                                  )}
                                  chatById={(id) =>
                                    chats.find((chat) => chat.id === id)
                                  }
                                  onArchiveThread={archiveThread}
                                  onArchiveBranch={async (id, archived) => {
                                    const { rootId } =
                                      await api.chats.setBranchArchived({
                                        id,
                                        archived,
                                      });
                                    if (
                                      archived &&
                                      window.location.pathname ===
                                        pathForChat(id)
                                    ) {
                                      select(rootId);
                                    }
                                    await refreshChats();
                                  }}
                                  onSelectBranch={select}
                                  onOpenChat={select}
                                  onFocusMessage={openSearchHit}
                                  onWikiPageCreated={() => void wiki.refresh()}
                                  {...(focus?.chatId === workspace.chat.id
                                    ? { focusMessage: focus }
                                    : {})}
                                  onOpenWikiPage={(
                                    taskId,
                                    pageId,
                                    noteSource,
                                    envWiki,
                                  ) => {
                                    const targetTask = tasks?.find(
                                      (t) => t.id === taskId,
                                    );
                                    const openEnv =
                                      envWiki === true &&
                                      targetTask?.wikiMode !== "environment";
                                    navigate(
                                      pathForWiki(taskId, pageId, openEnv),
                                      {
                                        returnTo: path,
                                        ...(noteSource === undefined
                                          ? {}
                                          : { noteSource }),
                                      },
                                    );
                                  }}
                                  headerSlot={showWiki ? null : headerActions}
                                  task={tasks?.find(
                                    (item) => item.id === workspace.chat.taskId,
                                  )}
                                  taskMatchBasis={taskMatchBasis}
                                  onOpenTask={(id) => navigate(pathForTask(id))}
                                  // 開いているスレッドの所属タスクを、ヘッダーの「…」から変える（#510）
                                  onChangeTask={openMoveThread}
                                  onChatChange={applyChatChange}
                                  unreadChatIds={unreadChatIds}
                                  composerFocusRequest={composerFocusRequest}
                                  taskGroups={taskGroups}
                                  graphOpenRequest={graphOpenRequest}
                                  graphOpen={sidebarGraphOpen && !showWiki}
                                  onGraphOpenChange={(open) => {
                                    if (open) setSidebarOpen(true);
                                    setSidebarGraphOpen(open);
                                  }}
                                  graphSlot={showWiki ? null : sidebarGraphSlot}
                                  noteAskRequest={pendingNoteAsk}
                                  onSideChatsChange={setSideChatIds}
                                  onSideChatMarksChange={setSideChatMarks}
                                />
                              </div>
                            ),
                          }
                        : undefined
                    }
                  />
                  {isTaskListPath(path) ? (
                    <TaskList
                      tasks={tasks ?? []}
                      onOpen={(id) => navigate(pathForTask(id))}
                      onMove={async (id, status) => {
                        await api.tasks.updateProgress({
                          id,
                          status,
                          source: "kanban",
                        });
                        await refreshTasks();
                      }}
                      onOpenView={openTaskListView}
                    />
                  ) : isArchivedTaskListPath(path) ? (
                    <ArchivedTaskList
                      tasks={tasks ?? []}
                      environments={environments}
                      threadCounts={threadCounts}
                      onOpen={(id) => navigate(pathForTask(id))}
                      onRestore={(id) => setTaskArchived(id, false)}
                      onOpenView={openTaskListView}
                    />
                  ) : showWiki ||
                    workspace !== undefined ||
                    (selectedId === undefined &&
                      wikiRoute === undefined &&
                      task !== undefined) ? null : (
                    <section className="flex flex-1 items-center justify-center text-muted-foreground">
                      {loadError ??
                        (wikiUnavailable
                          ? "このタスクの環境は Wiki を使っていません。"
                          : selectedId === undefined
                            ? "スレッドを選ぶか、新しいスレッドを始めてください。"
                            : "読み込み中…")}
                    </section>
                  )}
                  <RetainedColumnView
                    view={
                      showWiki
                        ? {
                            identity: JSON.stringify([
                              task.id,
                              wikiId,
                              environmentWiki,
                              wikiRoute.pageId,
                            ]),
                            family: JSON.stringify([
                              task.id,
                              wikiId,
                              environmentWiki,
                            ]),
                            activate: () => {
                              const target = pathForWiki(
                                task.id,
                                wikiRoute.pageId,
                                environmentWiki,
                              );
                              if (window.location.pathname !== target) {
                                navigate(target, wikiState ?? undefined);
                              }
                            },
                            node: (
                              <WikiView
                                onGraphPageChange={setGraphPage}
                                graphOpen={sidebarGraphOpen && isNoteScreen}
                                graphSlot={sidebarGraphSlot}
                                graphGroups={taskGroups}
                                onOpenGraph={() => {
                                  setSidebarOpen(true);
                                  setSidebarGraphOpen(true);
                                }}
                                onOpenGraphConversation={openSearchHit}
                                onOpenGraphNote={(id, openEnvironment) =>
                                  navigate(
                                    pathForWiki(
                                      task.id,
                                      id,
                                      openEnvironment &&
                                        task.wikiMode !== "environment",
                                    ),
                                    wikiState?.returnTo === undefined
                                      ? undefined
                                      : { returnTo: wikiState.returnTo },
                                  )
                                }
                                key={`${task.id}:${wikiId ?? ""}:${environmentWiki}`}
                                api={api}
                                pages={wiki.pages}
                                loadError={wiki.loadError}
                                refresh={wiki.refresh}
                                taskId={task.id}
                                wikiId={wikiId}
                                taskName={task.name}
                                wikiName={wikiName}
                                environmentWiki={environmentWiki}
                                dualWiki={
                                  task.wikiMode === "both"
                                    ? {
                                        active: environmentWiki
                                          ? "environment"
                                          : "task",
                                        hasEnvironmentWiki:
                                          task.environmentWikiId !== null,
                                        onSwitch: (target) =>
                                          navigate(
                                            pathForWiki(
                                              task.id,
                                              undefined,
                                              target === "environment",
                                            ),
                                          ),
                                      }
                                    : undefined
                                }
                                referencingTasks={(tasks ?? [])
                                  .filter(
                                    (p) =>
                                      p.wikiId === wikiId ||
                                      (p.wikiMode === "both" &&
                                        p.environmentWikiId === wikiId),
                                  )
                                  .map((p) => ({ id: p.id, name: p.name }))}
                                autoTerms={task.autoTerms}
                                headerActions={headerActions}
                                onOpenTask={(id) => navigate(pathForTask(id))}
                                pageId={wikiRoute.pageId}
                                chatRequest={wikiChatRequest}
                                onChatChange={setWikiChatId}
                                taskContextFor={taskContextFor}
                                onChangeTask={openMoveThread}
                                liveChatById={liveChatById}
                                onConversationChange={applyChatChange}
                                onSideChatMarksChange={setSideChatMarks}
                                relatedLinkPatterns={relatedLinkPatterns ?? []}
                                models={models}
                                hasPageChat={chats.some(
                                  (chat) =>
                                    chat.taskId === task.id &&
                                    chat.parentId === null &&
                                    chat.wikiPageId === wikiRoute.pageId,
                                )}
                                onChatActivity={refreshAfterActivity}
                                onOpenChat={select}
                                returnTo={wikiState?.returnTo}
                                noteSource={wikiState?.noteSource}
                                onReturn={(to) => navigate(to)}
                                onAskInSourceChat={(request) => {
                                  setPendingNoteAsk(request);
                                  select(request.chatId);
                                }}
                                onNavigate={navigateWiki}
                                onOpenAnswer={openSearchHit}
                              />
                            ),
                          }
                        : undefined
                    }
                  />
                  <RetainedColumnView
                    view={
                      !showWiki &&
                      workspace === undefined &&
                      selectedId === undefined &&
                      wikiRoute === undefined &&
                      task !== undefined &&
                      !isTaskListPath(path) &&
                      !isArchivedTaskListPath(path)
                        ? {
                            identity: task.id,
                            family: task.id,
                            node: (
                              <TaskOverview
                                key={task.id}
                                api={api}
                                task={task}
                                environmentName={
                                  environments.find(
                                    (item) => item.id === task.environmentId,
                                  )?.name
                                }
                                relatedLinkPatterns={relatedLinkPatterns ?? []}
                                threads={taskGroups}
                                cloudThreadsRevision={cloudThreadsRevision}
                                onOpenCloudThreads={(id) =>
                                  setCloudThreadsOpen({
                                    taskId: task.id,
                                    ...(id === undefined ? {} : { id }),
                                  })
                                }
                                unreadChatIds={unreadChatIds}
                                sendTargets={threadSendTargets(taskGroups)}
                                managerChat={chats.find(
                                  (chat) => chat.id === task.managerChatId,
                                )}
                                notice={
                                  createNotice?.taskId === task.id
                                    ? createNotice.message
                                    : undefined
                                }
                                onDismissNotice={() =>
                                  setCreateNotice(undefined)
                                }
                                onOpenChat={select}
                                onOpenMessage={openSearchHit}
                                onOpenTask={(id) => navigate(pathForTask(id))}
                                taskContextFor={taskContextFor}
                                onChangeTask={openMoveThread}
                                liveChatById={liveChatById}
                                onConversationChange={applyChatChange}
                                onSideChatMarksChange={setSideChatMarks}
                                onChatActivity={refreshAfterActivity}
                                onAskInSourceChat={(request) => {
                                  setPendingNoteAsk(request);
                                  select(request.chatId);
                                }}
                                onOpenWiki={() =>
                                  navigate(pathForWiki(task.id))
                                }
                                onOpenEnvironmentWiki={() =>
                                  navigate(
                                    pathForWiki(task.id, undefined, true),
                                  )
                                }
                                onOpenWikiPage={(pageId, envWiki) =>
                                  navigate(
                                    pathForWiki(
                                      task.id,
                                      pageId,
                                      envWiki === true &&
                                        task.wikiMode !== "environment",
                                    ),
                                  )
                                }
                                models={models}
                                onStarted={(chatId) => {
                                  // 生成中の回答は、移った先の会話が chat.reconnect で受け取る（#371）
                                  void refreshChats();
                                  select(chatId);
                                }}
                                onChanged={refreshTasks}
                                onRestore={() =>
                                  setTaskArchived(task.id, false)
                                }
                                onManageTags={() => setTagsOpen(true)}
                                onEditSettings={() => editTaskSettings(task.id)}
                              />
                            ),
                          }
                        : undefined
                    }
                  />
                </main>
              </div>
              <CommandPalette
                open={paletteOpen}
                onOpenChange={setPaletteOpen}
                commands={
                  palette.ownerDocument === undefined
                    ? commands
                    : commands.filter(
                        (command) =>
                          command.id === "open-note-relation-graph" ||
                          (palette.submenu === "move-thread" &&
                            command.id === "move-thread"),
                      )
                }
                ownerDocument={palette.ownerDocument}
                initialSubmenu={palette.submenu}
              />
              {agentDefaultsNotice !== undefined && (
                <div
                  role={
                    agentDefaultsNotice.tone === "error" ? "alert" : "status"
                  }
                  className={cn(
                    "fixed top-14 left-1/2 z-50 flex max-w-[min(36rem,calc(100vw-2rem))] -translate-x-1/2 items-center gap-2 rounded-md border bg-background px-3 py-2 text-sm shadow-lg",
                    agentDefaultsNotice.tone === "error" &&
                      "border-destructive/50 text-destructive",
                  )}
                >
                  <span className="min-w-0 flex-1">
                    {agentDefaultsNotice.text}
                  </span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-6 shrink-0 text-muted-foreground"
                    aria-label="お知らせを閉じる"
                    onClick={() => setAgentDefaultsNotice(undefined)}
                  >
                    <X />
                  </Button>
                </div>
              )}
              {cloudThreadsOpen &&
                (cloudThreadsOpen.taskId === null ||
                  tasks?.some(
                    (item) => item.id === cloudThreadsOpen.taskId,
                  )) && (
                  <CloudThreadDialog
                    // 開いたままパレットで対象を切り替えたとき、前の対象の選択・環境を残さない
                    key={JSON.stringify([
                      cloudThreadsOpen.taskId,
                      cloudThreadsOpen.environmentId,
                      cloudThreadsOpen.id,
                    ])}
                    api={api}
                    environments={environments}
                    task={tasks?.find(
                      (item) => item.id === cloudThreadsOpen.taskId,
                    )}
                    initialId={cloudThreadsOpen.id}
                    initialEnvironmentId={cloudThreadsOpen.environmentId}
                    onClose={() => {
                      setCloudThreadsOpen(undefined);
                      setCloudThreadsRevision((value) => value + 1);
                    }}
                  />
                )}
              {teleportOpen && (
                <TeleportDialog
                  api={api}
                  open={teleportOpen}
                  environments={environments}
                  onClose={() => setTeleportOpen(false)}
                  onImported={(chatId) => {
                    void refreshChats().then(() => select(chatId));
                  }}
                />
              )}
              <RoutinesDialog
                api={api}
                key={routinesOpen ? (routineId ?? "list") : "closed"}
                initialRoutine={routines.find((row) => row.id === routineId)}
                open={routinesOpen}
                onClose={() => setRoutinesOpen(false)}
                onDeleted={() => void refreshChats()}
                environments={environments}
                models={models}
                onOpenChat={openSearchHit}
              />
              {mobileOpen && (
                <MobileDialog api={api} close={() => setMobileOpen(false)} />
              )}
              <GeneralSettingsDialog
                open={settingsOpen}
                onClose={() => {
                  setSettingsOpen(false);
                  // 「タスク作成時に作業を開始」を変えていたら、作成ダイアログの表示に反映する（#402）
                  refreshStartGoalOnCreate();
                }}
                version={status?.version}
                claude={status?.claude}
                theme={theme}
                onThemeChange={setTheme}
                relatedLinkPatterns={relatedLinkPatterns}
                onRelatedLinkPatternsChange={setRelatedLinkPatterns}
                environments={environments}
                canManageChromeExtension={
                  status?.canManageChromeExtension ?? false
                }
                api={api}
              />
              {/* 拡張のパネルに埋め込まれた画面では、パネル側の「更新を適用」で案内する */}
              {status?.canManageChromeExtension && window.parent === window && (
                <ChromeExtensionNotice
                  api={api}
                  onOpenSettings={() => setSettingsOpen(true)}
                />
              )}
              {desktop && (
                <QuickInput
                  api={api}
                  chats={chats}
                  tasks={tasks ?? []}
                  environments={environments}
                  owner={taskId}
                  current={selectedId}
                  defaults={defaultRunOf(
                    status?.agents,
                    chatDefaults.defaults,
                    models,
                    chatDefaults.agentDefaults,
                    chatDefaults.modelEfforts,
                  )}
                  refresh={() =>
                    void Promise.all([refreshChats(), refreshTasks()]).catch(
                      () => {},
                    )
                  }
                />
              )}
              <TaskStatusDialog
                open={statusRequestOpen}
                onClose={() => setStatusRequestOpen(false)}
                api={api}
                task={task}
                onChanged={refreshTasks}
              />
              <TagsDialog
                open={tagsOpen}
                onClose={() => setTagsOpen(false)}
                api={api}
                onChanged={refreshTasks}
              />
              <UsageDialog
                open={usageOpen}
                onClose={() => setUsageOpen(false)}
                api={api}
              />
              <RecommendationFeedbackListDialog
                open={feedbackList.open}
                scope={feedbackList.scope}
                onClose={() => setFeedbackList({ open: false })}
                api={api}
                onOpenTask={(taskId) => navigate(pathForTask(taskId))}
                onOpenChat={(chatId) => select(chatId)}
              />
            </RecommendationFeedbackContext.Provider>
          </TagsContext.Provider>
        </TaskLinksContext.Provider>
      </AgentsContext.Provider>
    </ChatDefaultsContext.Provider>
  );
  return (
    <GitHubStatusContext value={fetchGitHubStatuses}>
      <ChromeFocusContext value={chrome}>{content}</ChromeFocusContext>
    </GitHubStatusContext>
  );
};
