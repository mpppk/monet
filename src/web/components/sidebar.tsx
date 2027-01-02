import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  BookOpen,
  Boxes,
  CalendarClock,
  ChartColumn,
  Check,
  CheckCheck,
  ChevronRight,
  Cloud,
  FileText,
  FolderPlus,
  GitBranch,
  LayoutDashboard,
  LayoutList,
  ListPlus,
  Loader2,
  MessageSquarePlus,
  MessageSquareText,
  MessagesSquare,
  Network,
  PackagePlus,
  Pencil,
  Pin,
  PinOff,
  Search,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Tag,
  Trash2,
  X,
} from "lucide-react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react";
import { cosChatId } from "../../chat/cos.ts";
import { cloudThreadDisplayName } from "../../claude/cloud-thread.ts";
import type {
  SnoozeExpiry,
  TaskStatus,
  TaskWikiMode,
} from "../../db/schema.ts";
import type {
  ChatDto,
  EnvironmentDto,
  TaskDto,
  WikiDto,
} from "../../router.ts";
import type { SearchFilters } from "../../search/filters.ts";
import { formatStartTime } from "../lib/date-time.ts";
import { activeBranchesOf, type ChatGroup, groupChats } from "../lib/groups.ts";
import {
  openRowNote,
  SIDE_CHAT_TASK_NOTE,
  SIDE_CHAT_THREAD_NOTE,
  sideChatGroupIds,
} from "../lib/open-row-mark.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { registerSavedFilterSwitch } from "../lib/saved-filter-switch.ts";
import { TagsContext } from "../lib/tags.ts";
import { useTaskSnoozeNotices } from "../lib/task-snooze-notices.ts";
import { sortsByStartAt, sortTasks } from "../lib/task-sort.ts";
import { limitThreads, TASK_THREADS_STEP } from "../lib/task-thread-limit.ts";
import {
  registerTaskThreadToggle,
  type TaskThreadToggleTarget,
} from "../lib/task-thread-toggle.ts";
import {
  applySavedFilter,
  type FilterGroup,
  type FilterState,
  type FilterSubject,
  fieldsOf,
  isDefaultFilterState,
  isEmptyFilter,
  legacyFilterState,
  nextWithinHoursExpiry,
  parseFilterState,
  sameFilter,
  sameFilterState,
  sanitizeFilterState,
  selectedGroupExceptions,
  showsTaskWithoutThreads,
  showsThread,
  threadStateOf,
} from "../lib/thread-filter.ts";
import { unreadBranchOf } from "../lib/unread.ts";
import { cn } from "../lib/utils.ts";
import {
  ChatStatusBadge,
  PromptCacheMark,
  SidebarActivityDot,
} from "./chat-status-badge.tsx";
import {
  type EnvironmentDialog,
  EnvironmentDialogs,
  type EnvironmentInput,
} from "./environment-dialogs.tsx";
import { useReplyCounts } from "./reply-inbox.tsx";
import {
  SearchBox,
  type SearchResult,
  SearchResults,
  useSearch,
} from "./search-results.tsx";
import { TagChips } from "./tags.tsx";
import { ChecklistProgressBadge } from "./task-checklist.tsx";
import {
  AddThreadsDialog,
  type NewTaskInput,
  type TaskDialog,
  TaskDialogs,
  type TaskDraftResult,
  type ThreadPreviewDto,
} from "./task-dialogs.tsx";
import { TaskPriorityIcon } from "./task-priority-icon.tsx";
import { ThreadFilterPanel } from "./thread-filter-panel.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

type PromptCacheLifetime = {
  expiresAt: number;
  ttlSeconds: number;
  source: ChatDto["promptCacheSource"];
};

/** スレッド（会話のまとまり）の最終更新日時（有効な会話のうち最も新しい更新日時。#856）。 */
const threadUpdatedAt = (group: ChatGroup): Date => {
  const active = activeBranchesOf(group.branches);
  const candidates = active.length > 0 ? active : group.branches;
  let latest = candidates[0]?.updatedAt ?? group.primary.updatedAt;
  let latestMs = new Date(latest).getTime();
  for (const chat of candidates) {
    const ms = new Date(chat.updatedAt).getTime();
    if (ms > latestMs) {
      latest = chat.updatedAt;
      latestMs = ms;
    }
  }
  return latest;
};

/** 会話のうち、キャッシュがいちばん長く残る期限と TTL。 */
const latestPromptCache = (
  chats: readonly ChatDto[],
): PromptCacheLifetime | undefined => {
  let latest: PromptCacheLifetime | undefined;
  for (const chat of chats) {
    const { promptCacheExpiresAt, promptCacheTtlSeconds } = chat;
    if (
      promptCacheExpiresAt !== undefined &&
      promptCacheTtlSeconds !== undefined &&
      (latest === undefined || promptCacheExpiresAt > latest.expiresAt)
    ) {
      latest = {
        expiresAt: promptCacheExpiresAt,
        ttlSeconds: promptCacheTtlSeconds,
        source: chat.promptCacheSource,
      };
    }
  }
  return latest;
};

/** 行の名前のツールチップ。省略した名前と、行の説明（#1246）を 1 つにまとめる。 */
const RowTooltip = ({
  label,
  note,
}: {
  label: string | undefined;
  note: string | undefined;
}) => (
  <>
    {label}
    {note !== undefined && (
      <span
        className={cn(
          "block",
          label !== undefined && "mt-1 text-muted-foreground text-xs",
        )}
      >
        {note}
      </span>
    )}
  </>
);

/**
 * サイドチャットで開いている印の、行の左端の縦線（#1246）。
 * 同じ内容を、行のボタンの説明（aria-describedby）とツールチップで伝える。
 */
const SIDE_CHAT_LINE =
  "after:pointer-events-none after:absolute after:inset-y-1 after:left-0 after:w-0.5 after:rounded-full after:bg-sidebar-foreground/60 forced-colors:after:bg-[Highlight] after:content-['']";

const ChatItem = ({
  chat,
  selected,
  side = false,
  note,
  onSelect,
  onRename,
  onDelete,
  onArchive,
  branchCount = 1,
  unread = false,
  cache,
  now = 0,
}: {
  chat: ChatDto;
  /** スレッドのプロンプトキャッシュの期限（会話のうちいちばん遅いもの。#515）。 */
  cache?: PromptCacheLifetime | undefined;
  /** キャッシュの残りを数える時刻。 */
  now?: number;
  /** まだ見ていない回答があるか（スレッド内のどれかの会話。#234）。 */
  unread?: boolean;
  /** スレッドをアーカイブする・復元する（#256）。 */
  onArchive?: ((archived: boolean) => void) | undefined;
  /** スレッド内の会話の数（2 以上なら表示する）。 */
  branchCount?: number;
  selected: boolean;
  /** サイドチャットだけで開いているか（#1246）。 */
  side?: boolean;
  /** サイドチャットの印と、開いている間だけ表示している理由の説明（#1246）。 */
  note?: string | undefined;
  onSelect: () => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => void;
}) => {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(chat.title);
  const noteId = useId();
  const labelRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const label = chat.title === "" ? "新しいスレッド" : chat.title;
  const showUnread =
    unread && (chat.status === "idle" || chat.status === "error");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (title.trim() !== "") {
      await onRename(title.trim());
    }
    setEditing(false);
  };

  if (editing) {
    return (
      <form className="flex items-center gap-1 px-1 py-0.5" onSubmit={submit}>
        <input
          className="min-w-0 flex-1 rounded border bg-background px-2 py-1 text-sm"
          aria-label="スレッドの名前"
          value={title}
          // biome-ignore lint/a11y/noAutofocus: 名前の編集を始めた直後に入力できるようにする
          autoFocus
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Escape") setEditing(false);
          }}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="保存"
        >
          <Check />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-7"
          aria-label="キャンセル"
          onClick={() => setEditing(false)}
        >
          <X />
        </Button>
      </form>
    );
  }

  return (
    <div
      className={cn(
        "group relative flex items-center gap-1 rounded-md px-2 py-1.5 text-sm hover:bg-sidebar-accent",
        selected && "bg-sidebar-accent font-medium",
        side && ["bg-sidebar-accent/60", SIDE_CHAT_LINE],
      )}
      data-side-chat={side || undefined}
    >
      {note !== undefined && (
        <span id={noteId} hidden>
          {note}
        </span>
      )}
      <button
        type="button"
        className="flex min-w-0 flex-1 items-center text-left before:absolute before:inset-0 before:rounded-md before:content-['']"
        onMouseEnter={() => {
          const span = labelRef.current;
          if (span) setTruncated(span.scrollWidth > span.clientWidth);
        }}
        onMouseLeave={() => setTruncated(false)}
        onClick={() => {
          setTruncated(false);
          onSelect();
        }}
        aria-current={selected ? "page" : undefined}
        aria-describedby={note === undefined ? undefined : noteId}
      >
        <span className="relative flex min-w-0 flex-1 items-center gap-2">
          {chat.wikiPageId !== null && (
            <span
              className="shrink-0 text-muted-foreground"
              title="ノートから質問したスレッド"
            >
              <BookOpen aria-hidden className="size-3.5" />
            </span>
          )}
          <Tooltip
            asChild
            enabled={truncated || note !== undefined}
            describeTrigger={false}
            interactive={false}
            triggerContent={
              <span
                className={cn(
                  "flex min-w-0 items-center",
                  note !== undefined && "flex-1",
                )}
              >
                <span ref={labelRef} className="truncate">
                  {label}
                </span>
              </span>
            }
          >
            <RowTooltip label={truncated ? label : undefined} note={note} />
          </Tooltip>
          {branchCount > 1 && (
            <span
              className="shrink-0 text-muted-foreground text-xs"
              title={`${branchCount} 個の会話`}
            >
              <GitBranch className="inline size-3" />
              {branchCount}
            </span>
          )}
          {chat.archivedAt !== null && (
            <span className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground">
              アーカイブ済み
            </span>
          )}
          <ChatStatusBadge status={chat.status} />
          {showUnread && <SidebarActivityDot />}
        </span>
      </button>
      {/* ボタンの外に置き、スレッド名（ボタンの名前）にキャッシュの残りを混ぜない（#515） */}
      {!showUnread &&
        chat.status !== "running" &&
        chat.status !== "awaiting_approval" &&
        cache !== undefined && <PromptCacheMark {...cache} now={now} />}
      <div className="relative hidden shrink-0 group-hover:flex group-focus-within:flex">
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={`「${label}」の名前を変える`}
          onClick={() => {
            setTitle(chat.title);
            setEditing(true);
          }}
        >
          <Pencil className="size-3.5" />
        </Button>
        {onArchive !== undefined && (
          <Button
            variant="ghost"
            size="icon"
            className="size-6"
            aria-label={
              chat.archivedAt === null
                ? `「${label}」をアーカイブ`
                : `「${label}」を復元`
            }
            title={
              chat.archivedAt === null
                ? "アーカイブ（一覧から隠す。フィルタで見つけられます）"
                : "復元"
            }
            onClick={() => onArchive(chat.archivedAt === null)}
          >
            {chat.archivedAt === null ? (
              <Archive className="size-3.5" />
            ) : (
              <ArchiveRestore className="size-3.5" />
            )}
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          className="size-6"
          aria-label={`「${label}」を削除`}
          onClick={onDelete}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
    </div>
  );
};

// 改名前（#188）のキーのまま使い、ブラウザに保存した値を引き継ぐ
const EXPANDED_KEY = "cc-manabu.sidebarExpanded";
const FILTER_COLLAPSED_PREFIX = "filter-collapsed:";

/**
 * 行（`env:<id>` / `task:<id>` / `unassigned`）を開閉した記録。絞り込み中に閉じた記録もブラウザに覚える。
 * 記録の無い行は、環境と未所属は開き、タスクは閉じる。
 */
type Expanded = Record<string, boolean>;

const loadExpanded = (): Expanded => {
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(EXPANDED_KEY) ?? "{}",
    );
    return typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed)
      ? Object.fromEntries(
          Object.entries(parsed).filter(
            (entry): entry is [string, boolean] =>
              typeof entry[1] === "boolean",
          ),
        )
      : {};
  } catch {
    return {};
  }
};

const saveExpanded = (expanded: Expanded) => {
  try {
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(expanded));
  } catch {
    // 覚えられなくても開閉はできる
  }
};

const isExpanded = (expanded: Expanded, key: string): boolean =>
  expanded[key] ?? !key.startsWith("task:");

/** スレッドの条件で絞り込んでいる間、閉じた記録があっても開いて出す行か（タスクは自動では開かない）。 */
const opensWhileThreadFiltering = (key: string): boolean =>
  !key.startsWith("task:");

/**
 * スレッドの行の字下げ。親の行（環境・タスク・未所属）の名前の位置にそろえる
 * （親の字下げ＋開閉の矢印とアイコンの幅。行の内側の余白 extra を足す）。
 */
const threadIndent = (level: number, extra = 0): string =>
  `${0.25 + (level - 1) * 0.75 + 1.75 + extra}rem`;

/** 行の右端に出す操作（ホバー・フォーカス中だけ表示）。 */
const RowAction = ({
  current,
  label,
  title,
  onClick,
  children,
}: {
  current?: boolean;
  label: string;
  title?: string;
  onClick: () => void;
  children: ReactNode;
}) => (
  <Button
    variant="ghost"
    size="icon"
    className="size-6"
    aria-label={label}
    aria-current={current ? "page" : undefined}
    title={title ?? label}
    onClick={onClick}
  >
    {children}
  </Button>
);

/**
 * 開閉できる行（環境・タスク・未所属）。ふだんは行を押すと開閉する。
 * onOpen があれば（タスク。#312）、名前を押すと onOpen を呼び、左の矢印で開閉する。
 * expandable が false なら（表示するスレッドが無いタスク）、矢印を出さず開閉もしない。
 */
const TreeRow = ({
  level,
  expanded,
  onToggle,
  onOpen,
  expandable = true,
  icon,
  prefix,
  label,
  badge,
  trailing,
  selected = false,
  side = false,
  note,
  actions,
}: {
  level: number;
  expanded: boolean;
  onToggle: () => void;
  onOpen?: () => void;
  expandable?: boolean;
  icon: ReactNode;
  /** 名前の直前に置く印（優先度アイコンなど。#406）。 */
  prefix?: ReactNode;
  label: string;
  badge?: ReactNode;
  trailing?: ReactNode;
  selected?: boolean;
  /** サイドチャットの印を出すか（隠れたスレッドを開いているとき。#1246）。 */
  side?: boolean;
  /** 行の説明（開いている間だけ表示している理由など。#1246）。 */
  note?: string | undefined;
  actions?: ReactNode;
}) => {
  const noteId = useId();
  const labelRef = useRef<HTMLSpanElement>(null);
  const [truncated, setTruncated] = useState(false);
  const checkTruncated = () => {
    const span = labelRef.current;
    if (span) setTruncated(span.scrollWidth > span.clientWidth);
  };
  const chevron = (
    <ChevronRight
      aria-hidden
      className={cn(
        "size-3.5 shrink-0 text-muted-foreground transition-transform",
        expanded && "rotate-90",
      )}
    />
  );
  const name = (
    <>
      <span className="shrink-0 text-muted-foreground [&_svg]:size-3.5">
        {icon}
      </span>
      {prefix}
      <Tooltip
        asChild
        enabled={truncated || note !== undefined}
        describeTrigger={false}
        interactive={false}
        triggerContent={
          <span
            className={cn(
              "flex min-w-0 items-center",
              note !== undefined && "flex-1",
            )}
          >
            <span
              ref={labelRef}
              className={cn("truncate", selected && "font-medium")}
            >
              {label}
            </span>
          </span>
        }
      >
        <RowTooltip label={truncated ? label : undefined} note={note} />
      </Tooltip>
      {badge}
    </>
  );
  return (
    <div
      className={cn(
        "group relative flex items-center gap-1 rounded-md py-1 pr-1 text-sm hover:bg-sidebar-accent",
        selected && "bg-sidebar-accent",
        side && SIDE_CHAT_LINE,
      )}
      data-side-chat={side || undefined}
      style={{ paddingLeft: `${0.25 + level * 0.75}rem` }}
    >
      {note !== undefined && (
        <span id={noteId} hidden>
          {note}
        </span>
      )}
      {onOpen === undefined ? (
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center text-left before:absolute before:inset-0 before:rounded-md before:content-['']"
          aria-expanded={expanded}
          onMouseEnter={checkTruncated}
          onMouseLeave={() => setTruncated(false)}
          onClick={() => {
            setTruncated(false);
            onToggle();
          }}
        >
          <span className="relative flex min-w-0 flex-1 items-center gap-1.5">
            {chevron}
            {name}
          </span>
        </button>
      ) : (
        <>
          {expandable ? (
            <button
              type="button"
              className="relative z-1 -my-1 -ml-0.5 flex shrink-0 items-center self-stretch rounded px-0.5 hover:bg-sidebar-accent-foreground/10"
              aria-expanded={expanded}
              aria-label={`「${label}」のスレッド一覧`}
              title={expanded ? "スレッド一覧を閉じる" : "スレッド一覧を開く"}
              onClick={onToggle}
            >
              {chevron}
            </button>
          ) : (
            // 矢印の分の幅をあけて、ほかの行と名前の位置をそろえる
            <span aria-hidden className="w-4 shrink-0" />
          )}
          <button
            type="button"
            className="flex min-w-0 flex-1 items-center text-left before:absolute before:inset-0 before:rounded-md before:content-['']"
            aria-current={selected ? "page" : undefined}
            aria-describedby={note === undefined ? undefined : noteId}
            onMouseEnter={checkTruncated}
            onMouseLeave={() => setTruncated(false)}
            onClick={() => {
              setTruncated(false);
              onOpen();
            }}
          >
            <span className="relative flex min-w-0 flex-1 items-center gap-1.5">
              {name}
            </span>
          </button>
        </>
      )}
      {trailing}
      {actions !== undefined && (
        <div className="relative hidden shrink-0 items-center group-focus-within:flex group-hover:flex">
          {actions}
        </div>
      )}
    </div>
  );
};

/** コマンドパレット（#243）からサイドバーに頼む操作。 */
export type SidebarRequest = (
  | { kind: "search" | "toggleSearch" | "createTask" }
  /** 環境の設定を開く（入力欄の左下の環境名から。#271）。 */
  | { kind: "editEnvironment"; environmentId: string }
  | { kind: "editTask"; taskId: string }
) & {
  /** 同じ操作を続けて頼んだときも反応するよう、頼むたびに変える。 */
  nonce: number;
};

type CloudThreadIndexEntry = {
  id: string;
  environmentId: string;
  taskId: string | null;
  title: string;
  updatedAt: Date;
};
export const Sidebar = ({
  api,
  id,
  hidden = false,
  width,
  chats,
  tasks,
  pinnedTaskIds,
  onSetTaskPinned,
  listsLoaded,
  onAcknowledgeSnoozeExpiry,
  environments,
  wikis,
  defaultDirectory,
  taskId,
  selectedId,
  openChatIds,
  sideChatIds = [],
  openTaskId,
  openWikiTaskId,
  openEnvironmentWikiId,
  onNewInTask,
  onSelect,
  onRename,
  onDelete,
  onOpenTask,
  onOpenWiki,
  onOpenWikiPage,
  onCreateTask,
  onDraftTaskFromUrl,
  startGoalOnCreate,
  onCreateEnvironment,
  onUpdateEnvironment,
  onDeleteEnvironment,
  onPickDirectory,
  onRenameWiki,
  onRenameTask,
  onDeleteTask,
  onArchiveTask,
  onArchiveThread,
  unreadChatIds,
  cosChats,
  onSetTask,
  onLoadThreadPreview,
  onSetAutoTerms,
  onSetWikiMode,
  onSetTaskEnvironment,
  onSetTaskAdditionalDirectories,
  onOpenGeneralSettings,
  onOpenCloudThreads,
  cloudThreads = [],
  selectedCloudThreadId,
  onOpenMobile,
  routines,
  onOpenRoutines,
  onReadRoutine,
  onOpenTagSettings,
  onOpenUsage,
  onOpenRecommendationFeedback,
  onOpenCos,
  onSearch,
  onOpenSearchHit,
  request,
  graphOpen = false,
  graphSlotRef,
  canShowGraph = false,
  onOpenGraph,
  onCloseGraph,
}: {
  id?: string;
  /** 畳んでいるか（⌘B）。畳んでも状態（検索・開閉）は保つ。 */
  hidden?: boolean;
  /** 幅（px、#185）。省略すると既定の幅。 */
  width?: number;
  /** すべての会話。 */
  chats: ChatDto[];
  /** すべてのタスク。アーカイブしたタスク（#241）は一覧に出さない。 */
  tasks: TaskDto[];
  pinnedTaskIds: readonly string[] | undefined;
  onSetTaskPinned: (taskId: string, pinned: boolean) => Promise<void>;
  api: ApiClient;
  listsLoaded: boolean;
  onAcknowledgeSnoozeExpiry: (
    taskId: string,
    expiredAt: number,
  ) => Promise<void>;
  /** 環境。サイドバーでは環境 → タスク → スレッドの順に入れ子にする。 */
  environments: EnvironmentDto[];
  /** Wiki（環境の設定で選ぶ）。 */
  wikis: WikiDto[];
  /** 新しい環境に最初から入れておくディレクトリ（起動したディレクトリ）。 */
  defaultDirectory: string | undefined;
  /** いま開いている会話・画面の所属先のタスク（null は未所属）。 */
  taskId: string | null;
  selectedId: string | undefined;
  /** いま開いている会話（メインとサイドチャット。絞り込みで離れるまで残すのに使う。#466）。 */
  openChatIds?: readonly string[] | undefined;
  /** サイドチャットで開いている会話。行に印を付けるだけで、残す行の判定には使わない（#1246）。 */
  sideChatIds?: readonly string[] | undefined;
  /** メインに概要を出しているタスク。 */
  openTaskId: string | undefined;
  /** メインに Wiki を出しているタスク（その環境の行を強調する）。 */
  openWikiTaskId: string | undefined;
  openEnvironmentWikiId: string | null;
  /** タスク（null は未所属）に新しいスレッドを作る。 */
  onNewInTask: (taskId: string | null) => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  /** タスクの概要を開く。 */
  onOpenTask: (taskId: string) => void;
  /** タスクの Wiki（ページ一覧）を開く。 */
  onOpenWiki: (taskId: string, environmentWiki?: boolean) => void;
  /** タスクの Wiki 画面で、ノートを開く（検索結果から。#365）。 */
  onOpenWikiPage: (
    taskId: string,
    pageId: string,
    environmentWiki?: boolean,
  ) => void;
  /** タスクを作る（タグ・説明・関連リンクも。#395・#402）。 */
  onCreateTask: (input: NewTaskInput) => Promise<void>;
  /** URL からタスクの下書きを作る（#402）。 */
  onDraftTaskFromUrl?: ((url: string) => Promise<TaskDraftResult>) | undefined;
  /** 作成と同時に推奨アクションの自動実行を始める設定か（#402・#483・#607）。 */
  startGoalOnCreate?: boolean | undefined;
  onCreateEnvironment: (input: EnvironmentInput) => Promise<void>;
  onUpdateEnvironment: (
    environmentId: string,
    input: EnvironmentInput,
  ) => Promise<void>;
  onDeleteEnvironment: (environmentId: string) => Promise<void>;
  /** OS のフォルダを選ぶダイアログを開く（キャンセルなら null）。 */
  onPickDirectory: () => Promise<string | null>;
  onRenameWiki: (wikiId: string, name: string) => Promise<void>;
  onRenameTask: (taskId: string, name: string) => Promise<void>;
  onDeleteTask: (taskId: string) => Promise<void>;
  /** タスクをアーカイブする（#241）。 */
  onArchiveTask: (taskId: string) => Promise<void>;
  /** スレッドをアーカイブする・復元する（#256）。 */
  onArchiveThread: (chatId: string, archived: boolean) => Promise<void>;
  /** 新しい回答の印が付いた会話（スレッドの状態の未読・既読に使う。#256）。 */
  unreadChatIds: ReadonlySet<string>;
  /** 環境の CoS の会話。スレッドの一覧には出さず、未読の印だけに使う（#1261）。 */
  cosChats: readonly ChatDto[];
  /** スレッドの所属を変える（null で未所属に戻す）。 */
  onSetTask: (chatId: string, taskId: string | null) => Promise<void>;
  /** 「既存のスレッドを追加」の候補の会話のプレビューを読む（#383）。 */
  onLoadThreadPreview?:
    | ((chatId: string) => Promise<ThreadPreviewDto>)
    | undefined;
  onSetAutoTerms: (taskId: string, enabled: boolean) => Promise<void>;
  onSetWikiMode: (taskId: string, mode: TaskWikiMode) => Promise<void>;
  onSetTaskEnvironment: (
    taskId: string,
    environmentId: string,
  ) => Promise<void>;
  onSetTaskAdditionalDirectories: (
    taskId: string,
    directories: string[],
  ) => Promise<void>;
  /** 設定の「タグ」を開く（#361）。 */
  onOpenTagSettings: () => void;
  /** 使用量の画面を開く（#489）。 */
  onOpenUsage: () => void;
  /** 推奨アクションのフィードバック一覧を開く（#611）。 */
  onOpenRecommendationFeedback?: () => void;
  onOpenCos: (id: string) => void;
  /** 設定の「一般」を開く（#170）。 */
  onOpenGeneralSettings: () => void;
  cloudThreads?: readonly CloudThreadIndexEntry[];
  selectedCloudThreadId?: string | undefined;
  onOpenCloudThreads?: (
    taskId: string | null,
    thread?: CloudThreadIndexEntry,
  ) => void;
  onOpenMobile: () => void;
  routines: readonly { id: string; name: string }[];
  onReadRoutine: (id: string) => Promise<void>;
  onOpenRoutines: (id?: string) => void;
  /** スレッド・タスク・ノートを検索する（#115, #365）。 */
  onSearch: (q: string, filters: SearchFilters) => Promise<SearchResult>;
  /** 検索結果を開く。messageId があればその発言へ移動する。 */
  onOpenSearchHit: (chatId: string, messageId?: string) => void;
  /**
   * コマンドパレット（#243）からの操作。nonce が変わるたびに、検索欄を開く・タスクの作成を始める。
   */
  request?: SidebarRequest | undefined;
  /** 左ペインに分岐・経路グラフを表示しているか（#863）。 */
  graphOpen?: boolean | undefined;
  /** 分岐・経路グラフを差し込むコンテナの ref（#863）。 */
  graphSlotRef?: ((node: HTMLElement | null) => void) | undefined;
  /** スレッド画面を表示中で、左ペインから分岐・経路グラフへ切り替えられるか（#863）。 */
  canShowGraph?: boolean | undefined;
  /** 左ペインのボタンから分岐・経路グラフへ切り替える（#863）。 */
  onOpenGraph?: (() => void) | undefined;
  onCloseGraph: () => void;
}) => {
  const replyCounts = useReplyCounts(api);
  const [deleting, setDeleting] = useState<ChatDto>();
  // スレッドのキャッシュの印（#515）および時刻ベースの絞り込み（#443・#856）に使う現在時刻。
  const hasPromptCache = chats.some(
    (chat) => chat.promptCacheExpiresAt !== undefined,
  );
  const [now, setNow] = useState(() => Date.now());
  const [savingPin, setSavingPin] = useState(false);
  const [actionError, setActionError] = useState<string>();
  const changePin = async (task: TaskDto, pinned: boolean) => {
    setActionError(undefined);
    setSavingPin(true);
    try {
      await onSetTaskPinned(task.id, pinned);
    } catch {
      setActionError(`「${task.name}」のピン留めを変更できませんでした。`);
    } finally {
      setSavingPin(false);
    }
  };
  const [query, setQuery] = useState("");
  const [searchFilters, setSearchFilters] = useState<SearchFilters>({});
  const searching = query.trim() !== "";
  const search = useSearch(query, searchFilters, onSearch);
  const [searchOpen, setSearchOpen] = useState(false);
  const { tags: tagGroups } = useContext(TagsContext);
  /**
   * 絞り込み（#256）。環境・タスクの進捗・スレッドの状態・アーカイブを AND／OR で組み合わせる。
   * 以前の進捗の絞り込み（#195）は、そのどれかに当てはまる条件として引き継ぐ。
   */
  const [filterState, setFilterState] = useState<FilterState>(() =>
    parseFilterState(null, null),
  );
  const [filterReady, setFilterReady] = useState(false);
  const [filterError, setFilterError] = useState<string>();
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    let cancelled = false;
    const legacy = legacyFilterState();
    api.preferences
      .threadFilter({ legacy })
      .then((state) => {
        if (cancelled) return;
        if (state) setFilterState(state);
        setFilterReady(true);
      })
      .catch(() => {
        if (!cancelled)
          setFilterError(
            "フィルタを読み込めませんでした。再読み込みしてください。",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [api]);
  const changeFilter = useCallback(
    (next: FilterState) => {
      setFilterState(next);
      // 入力中も一覧には即時反映し、DB への書き込みだけを直列化する。
      writes.current = writes.current
        .then(() =>
          api.preferences.setThreadFilter({ state: sanitizeFilterState(next) }),
        )
        .then(() => setFilterError(undefined))
        .catch(() => setFilterError("フィルタを保存できませんでした。"));
    },
    [api],
  );
  // コマンドパレットからの保存済みの絞り込みの切り替え（#439）。フィルタパネルと同じ処理で適用する
  const filterStateRef = useRef(filterState);
  filterStateRef.current = filterState;
  useEffect(
    () =>
      filterReady
        ? registerSavedFilterSwitch(() => {
            const state = filterStateRef.current;
            const applied = state.saved.find(
              (item) => item.id === state.appliedId,
            );
            return {
              saved: state.saved.map(({ id, name }) => ({ id, name })),
              appliedId: applied?.id,
              modified:
                applied !== undefined && !sameFilterState(applied, state),
              isDefault: isDefaultFilterState(state),
              grouping: state.grouping,
              apply: (id) =>
                changeFilter(applySavedFilter(filterStateRef.current, id)),
              setGrouping: (grouping) =>
                changeFilter({ ...filterStateRef.current, grouping }),
            };
          })
        : undefined,
    [changeFilter, filterReady],
  );
  const filter = filterState.current;
  const filterFields = fieldsOf(filter);
  // タスクのまとめ方（#361）。並び順と同じく、絞り込みの設定に含める（#537）
  const grouping = filterState.grouping;
  const groupByEnvironment = grouping === "environment";
  const groupByTag = grouping === "tag";
  const filtering = !isEmptyFilter(filter);
  const showStartTime = sortsByStartAt(filterState.sort);
  /** スレッドの状態・アーカイブ・最終更新で絞り込んでいるとき。 */
  const threadFiltering =
    filterFields.has("threadState") ||
    filterFields.has("archived") ||
    filterFields.has("updatedAt");
  const hasTimeBasedFilter =
    filterFields.has("updatedAt") ||
    filterFields.has("startAt") ||
    filterFields.has("dueDate");
  useEffect(() => {
    if (!hasPromptCache && !hasTimeBasedFilter) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") setNow(Date.now());
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [hasPromptCache, hasTimeBasedFilter]);
  // アーカイブしたタスクは、タスク一覧の「アーカイブ済み」から開く（#241）
  const activeTasks = tasks.filter((item) => item.archivedAt === null);
  const searchId = useId();
  const searchButton = useRef<HTMLButtonElement>(null);
  const closeSearch = (restoreFocus: boolean) => {
    setQuery("");
    setSearchOpen(false);
    if (restoreFocus) searchButton.current?.focus();
  };
  // 検索欄の開閉状態ではなく、新しい操作の依頼が来たときだけ処理する。
  const applySearchRequest = useEffectEvent((toggle: boolean) => {
    if (toggle && searchOpen) {
      closeSearch(true);
      return;
    }
    setSearchOpen(true);
    // 開いたばかりの検索欄は SearchBox が自分でフォーカスする。
    const input = document
      .getElementById(searchId)
      ?.querySelector<HTMLInputElement>("input");
    input?.focus();
    input?.select();
  });
  // コマンドパレット・ショートカットからの操作（#243、#1051）。
  const requestNonce = request?.nonce;
  const requestKind = request?.kind;
  const requestEnvironment =
    request?.kind === "editEnvironment" ? request.environmentId : undefined;
  const requestTask = request?.kind === "editTask" ? request.taskId : undefined;
  useEffect(() => {
    if (requestNonce === undefined) return;
    if (requestEnvironment !== undefined) {
      // 閉じたら、頼んだ元（入力欄の左下の環境名）にフォーカスを戻す
      const active = document.activeElement;
      environmentReturnFocus.current =
        active instanceof HTMLElement && active !== document.body
          ? active
          : null;
      setEnvironmentDialog({
        kind: "settings",
        environmentId: requestEnvironment,
      });
    } else if (requestTask !== undefined) {
      taskReturnFocus.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
      setTaskDialog({ kind: "settings", taskId: requestTask });
    } else if (requestKind === "search" || requestKind === "toggleSearch") {
      applySearchRequest(requestKind === "toggleSearch");
    } else if (requestKind === "createTask") {
      setTaskDialog({ kind: "create" });
    }
  }, [requestNonce, requestKind, requestEnvironment, requestTask]);
  /** 既存のスレッドを追加する先のタスク。 */
  const [addingTo, setAddingTo] = useState<TaskDto>();
  const [taskDialog, setTaskDialog] = useState<TaskDialog>();
  useEffect(() => {
    const create = (event: Event) =>
      setTaskDialog({
        kind: "create",
        description: (event as CustomEvent<string>).detail,
      });
    window.addEventListener("monet:new-task", create);
    return () => window.removeEventListener("monet:new-task", create);
  }, []);
  const taskReturnFocus = useRef<HTMLElement | null>(null);
  const closeTaskDialog = () => {
    setTaskDialog(undefined);
    const target = taskReturnFocus.current;
    taskReturnFocus.current = null;
    if (target !== null) {
      requestAnimationFrame(() => {
        if (target.isConnected) target.focus();
      });
    }
  };
  const [environmentListOpen, setEnvironmentListOpen] = useState(false);
  const [environmentDialog, setEnvironmentDialog] =
    useState<EnvironmentDialog>();
  /** 環境のダイアログを閉じたときにフォーカスを戻す要素（サイドバーの外から開いたとき）。 */
  const environmentReturnFocus = useRef<HTMLElement | null>(null);
  const closeEnvironmentDialog = () => {
    setEnvironmentDialog(undefined);
    const target = environmentReturnFocus.current;
    environmentReturnFocus.current = null;
    if (target !== null) {
      requestAnimationFrame(() => {
        if (target.isConnected) target.focus();
      });
    }
  };
  // 会話はスレッドごとに 1 行にまとめる（#76）
  const groups = groupChats(chats);
  const selectedRoutine = chats.find(
    (chat) => chat.id === selectedId,
  )?.routineId;
  const [moreRoutines, setMoreRoutines] = useState<Set<string>>(new Set());
  /** 「もっと見る」で増やした、タスク（`task:<id>`）ごとのスレッドの表示件数。一覧を閉じたら最初の件数に戻す。 */
  const [threadLimits, setThreadLimits] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const task = tasks.find((p) => p.id === taskId);

  const [expanded, setExpanded] = useState<Expanded>(loadExpanded);
  // 絞り込みをやめたら、次の絞り込みでは「未所属のスレッド」をまた開いて出す。
  useEffect(() => {
    if (!filterReady || threadFiltering) return;
    setExpanded((current) => {
      const keys = Object.keys(current).filter((key) =>
        key.startsWith(FILTER_COLLAPSED_PREFIX),
      );
      if (keys.length === 0) return current;
      const next = { ...current };
      for (const key of keys) delete next[key];
      saveExpanded(next);
      return next;
    });
  }, [filterReady, threadFiltering]);
  /** 絞り込みに当てはまるスレッド（スレッドの行を単位にする）。 */
  const evaluationNowMs = Math.max(now, Date.now());
  const evaluationNow = new Date(evaluationNowMs);
  const nextExpiryMs =
    filterFields.has("updatedAt") || filterFields.has("dueDate")
      ? nextWithinHoursExpiry(
          filter,
          [
            ...groups.map((group) => threadUpdatedAt(group)),
            ...activeTasks.map((item) => item.updatedAt),
          ],
          evaluationNowMs,
          activeTasks.map((item) => item.dueDate),
        )
      : undefined;
  useEffect(() => {
    if (nextExpiryMs === undefined) return;
    const delay = Math.max(
      50,
      Math.min(nextExpiryMs - Date.now(), 2_147_483_647),
    );
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiryMs]);

  const pinnedIds = new Set(pinnedTaskIds);
  const subjectOf = (group: ChatGroup): FilterSubject => {
    const owner = tasks.find((item) => item.id === group.primary.taskId);
    return {
      origin:
        group.primary.taskId !== null
          ? "task"
          : group.primary.routineId
            ? "routine"
            : "unassigned",
      environmentId:
        group.primary.taskId === null
          ? group.primary.environmentId
          : (owner?.environmentId ?? null),
      pinned: owner !== undefined && pinnedIds.has(owner.id),
      taskStatus: owner?.status ?? null,
      priority: owner?.priority ?? null,
      dueDate: owner?.dueDate ?? null,
      tagIds: owner?.tags.map((tag) => tag.id) ?? [],
      startAt: owner?.startAt ?? null,
      updatedAt: threadUpdatedAt(group),
      threadState: threadStateOf(
        activeBranchesOf(group.branches),
        unreadChatIds,
      ),
      archived: group.branches.some((chat) => chat.archivedAt !== null),
    };
  };
  const matchedGroupIds = new Set(
    groups
      .filter((group) => showsThread(filter, subjectOf(group), evaluationNow))
      .map((group) => group.groupId),
  );
  // 開いている会話（メイン・サイド）だけをフィルタ結果とは別に一時表示する（#466、#1052）。
  const openChatSet = new Set([
    ...(openChatIds ?? []),
    ...(selectedId === undefined ? [] : [selectedId]),
  ]);
  const openGroupIds = new Set(
    groups
      .filter((group) =>
        group.branches.some((chat) => openChatSet.has(chat.id)),
      )
      .map((group) => group.groupId),
  );
  const retainedGroupIds = selectedGroupExceptions(
    openGroupIds,
    matchedGroupIds,
  );
  const sideGroupIds = sideChatGroupIds(groups, sideChatIds, selectedId);
  const openTaskIds = new Set([
    ...(openTaskId === undefined ? [] : [openTaskId]),
    ...groups.flatMap((group) =>
      openGroupIds.has(group.groupId) && group.primary.taskId !== null
        ? [group.primary.taskId]
        : [],
    ),
  ]);
  const archivedTaskIds = new Set(
    tasks.filter((item) => item.archivedAt !== null).map((item) => item.id),
  );
  const shownGroups = groups.filter(
    ({ groupId, primary }) =>
      openGroupIds.has(groupId) ||
      (matchedGroupIds.has(groupId) &&
        (primary.taskId === null || !archivedTaskIds.has(primary.taskId))),
  );
  const threadsOf = (owner: string | null) =>
    shownGroups.filter((group) => group.primary.taskId === owner);
  // クラウド側の完了・未読は分からないので通常スレッドの状態フィルタには含めない。
  const cloudThreadsOf = (owner: string | null) =>
    threadFiltering
      ? []
      : cloudThreads.filter(
          (row) =>
            row.taskId === owner &&
            environments.some((env) => env.id === row.environmentId),
        );
  const renderCloudThreads = (
    rows: readonly CloudThreadIndexEntry[],
    level: number,
    /** 同名の行を見分ける名前を決めるための、表示していないものも含む一覧。 */
    allRows: readonly CloudThreadIndexEntry[] = rows,
  ) =>
    rows.length > 0 && onOpenCloudThreads ? (
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <li
            key={row.id}
            data-cloud-thread-id={row.id}
            style={{ paddingLeft: threadIndent(level) }}
          >
            <button
              type="button"
              aria-label={`クラウドスレッド: ${cloudThreadDisplayName(row, allRows)}`}
              className={cn(
                "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent",
                row.id === selectedCloudThreadId && "bg-accent",
              )}
              onClick={() => onOpenCloudThreads(row.taskId, row)}
            >
              <Cloud
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
              <span
                className="min-w-0 flex-1 truncate"
                title={cloudThreadDisplayName(row, allRows)}
              >
                {cloudThreadDisplayName(row, allRows)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    ) : null;

  const matchesTask = (
    item: TaskDto,
    snapshot: FilterGroup,
    status: TaskStatus = item.status,
    at: Date = evaluationNow,
  ) =>
    showsTaskWithoutThreads(
      snapshot,
      {
        environmentId: item.environmentId,
        pinned: pinnedIds.has(item.id),
        taskStatus: status,
        priority: item.priority,
        dueDate: item.dueDate,
        tagIds: item.tags.map((tag) => tag.id),
        startAt: item.startAt,
        updatedAt: item.updatedAt,
      },
      at,
    );
  const wasRevealed = (
    item: TaskDto,
    expiry: SnoozeExpiry,
    snapshot: FilterGroup,
  ) => {
    if (
      item.archivedAt !== null ||
      expiry.to === "done" ||
      isEmptyFilter(snapshot)
    )
      return false;
    const taskGroups = groups.filter(
      (group) => group.primary.taskId === item.id,
    );
    if (sameFilter(filter, snapshot) && openTaskIds.has(item.id)) {
      return false;
    }
    const at = new Date(expiry.expiredAt);
    const subjects = taskGroups.map(subjectOf);
    const matches = (status: TaskStatus) =>
      matchesTask(item, snapshot, status, at) ||
      subjects.some((subject) =>
        showsThread(snapshot, { ...subject, taskStatus: status }, at),
      );
    return !matches(expiry.from) && matches(expiry.to);
  };
  const snoozeNotices = useTaskSnoozeNotices(
    tasks,
    listsLoaded,
    filterReady ? filter : undefined,
    wasRevealed,
  );
  /**
   * 出すタスク。当てはまるスレッドがあるタスクと、スレッドが無くても条件の式に合うタスク（#482）。
   * 絞り込んでいなければ、すべて。
   */
  const matchedTaskIds = new Set(
    activeTasks
      .filter(
        (item) =>
          !filtering ||
          groups.some(
            (group) =>
              group.primary.taskId === item.id &&
              matchedGroupIds.has(group.groupId),
          ) ||
          matchesTask(item, filter),
      )
      .map((item) => item.id),
  );
  const visibleTasks = sortTasks(
    tasks.filter(
      (item) => matchedTaskIds.has(item.id) || openTaskIds.has(item.id),
    ),
    filterState.sort,
  );
  // 例外で出てきた行の祖先は、保存済みの開閉状態を変更せずに表示する。
  const temporaryExpanded = new Set<string>();
  const revealTask = (id: string) => {
    const item = tasks.find((candidate) => candidate.id === id);
    if (!item || pinnedIds.has(id)) return;
    if (groupByEnvironment) temporaryExpanded.add(`env:${item.environmentId}`);
    if (groupByTag) {
      if (item.tags.length === 0) temporaryExpanded.add("tag:none");
      for (const tag of item.tags) temporaryExpanded.add(`tag:${tag.id}`);
    }
  };
  for (const id of openTaskIds) {
    if (!matchedTaskIds.has(id)) revealTask(id);
  }
  for (const group of groups) {
    if (!openGroupIds.has(group.groupId)) continue;
    const owner = group.primary.taskId;
    if (
      !retainedGroupIds.has(group.groupId) &&
      (owner === null || !archivedTaskIds.has(owner))
    )
      continue;
    if (owner !== null) {
      temporaryExpanded.add(`task:${owner}`);
      revealTask(owner);
    } else if (group.primary.routineId) {
      temporaryExpanded.add("routines");
      temporaryExpanded.add(`routine:${group.primary.routineId}`);
    } else {
      temporaryExpanded.add("unassigned");
    }
  }
  // 手動の開閉は従来通り保存し、一時表示に対する閉じる操作も選択が変わるまで尊重する。
  const selectionKey = JSON.stringify([openTaskId, [...openGroupIds].sort()]);
  const [selectionCollapsed, setSelectionCollapsed] = useState<{
    key: string;
    keys: Set<string>;
  }>();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一時的な手動折りたたみは選択遷移で解除する
  useEffect(() => {
    setSelectionCollapsed(undefined);
  }, [selectionKey]);
  const isCollapsedInSelection = (key: string) =>
    selectionCollapsed?.key === selectionKey &&
    selectionCollapsed.keys.has(key);
  const isTemporarilyExpanded = (key: string) =>
    temporaryExpanded.has(key) && !isCollapsedInSelection(key);
  const selectedTaskKey =
    selectedId === undefined || taskId === null ? undefined : `task:${taskId}`;
  const setSelectionExpansion = (keys: readonly string[], open: boolean) => {
    if (
      !keys.some((key) => temporaryExpanded.has(key) || key === selectedTaskKey)
    )
      return;
    setSelectionCollapsed((current) => {
      const next = new Set(current?.key === selectionKey ? current.keys : []);
      for (const key of keys) {
        if (open) next.delete(key);
        else next.add(key);
      }
      return { key: selectionKey, keys: next };
    });
  };
  const expandedInView = (key: string) =>
    isTemporarilyExpanded(key) || isExpanded(expanded, key);
  const toggleInView = (key: string) => {
    const open = !expandedInView(key);
    setSelectionExpansion([key], open);
    setExpanded((current) => {
      const next = { ...current, [key]: open };
      saveExpanded(next);
      return next;
    });
  };
  // 通常の選択は既存の開閉動作を維持し、フィルタ例外の親だけは一時表示とする。
  const environmentOfTask = task?.environmentId ?? undefined;
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一時表示状態の変化だけでは保存済みの開閉状態を変更しない
  useEffect(() => {
    const keys =
      taskId === null
        ? selectedId === undefined
          ? []
          : selectedRoutine
            ? ["routines", `routine:${selectedRoutine}`]
            : ["unassigned"]
        : [
            ...(selectedId === undefined ? [] : [`task:${taskId}`]),
            ...(environmentOfTask === undefined
              ? []
              : [`env:${environmentOfTask}`]),
          ];
    const normalKeys = keys.filter((key) => !temporaryExpanded.has(key));
    setExpanded((current) => {
      if (normalKeys.every((key) => isExpanded(current, key))) return current;
      const next = { ...current };
      for (const key of normalKeys) next[key] = true;
      saveExpanded(next);
      return next;
    });
  }, [taskId, environmentOfTask, selectedId, selectedRoutine]);

  const visibleById = new Map(visibleTasks.map((task) => [task.id, task]));
  const pinnedTasks = sortTasks(
    [...pinnedIds].flatMap((id) => {
      const task = visibleById.get(id);
      return task === undefined ? [] : [task];
    }),
    filterState.sort,
  );
  const unpinnedTasks = visibleTasks.filter((task) => !pinnedIds.has(task.id));

  // 表示するスレッドが無かったタスクに最初のスレッドが加わったら、その一覧を開く（#312）。
  // スレッドが 0 件のタスクは開閉しないので、守るべき開閉の状態が無い。
  // 絞り込みの切り替えで件数が変わっただけでは開かないよう、絞り込みによらず数える
  const threadCountKey = JSON.stringify(
    activeTasks.map((item) => [
      item.id,
      groups.filter(
        (group) =>
          group.primary.taskId === item.id &&
          group.branches.every((chat) => chat.archivedAt === null),
      ).length,
    ]),
  );
  const previousThreadCounts = useRef<Map<string, number>>(undefined);
  useEffect(() => {
    // タスクだけが先に届いた読み込みの途中を「0 件だった」とみなすと、閉じた一覧まで開き直してしまう
    if (!listsLoaded) return;
    const counts = new Map(JSON.parse(threadCountKey) as [string, number][]);
    const previous = previousThreadCounts.current;
    previousThreadCounts.current = counts;
    if (previous === undefined) return;
    const keys = [...counts]
      .filter(([id, count]) => count > 0 && previous.get(id) === 0)
      .map(([id]) => `task:${id}`);
    if (keys.length === 0) return;
    setExpanded((current) => {
      const next = { ...current };
      for (const key of keys) next[key] = true;
      saveExpanded(next);
      return next;
    });
  }, [listsLoaded, threadCountKey]);

  const renderThreads = (
    items: ChatGroup[],
    level: number,
    owner: TaskDto | undefined,
  ) =>
    items.length === 0 ? (
      <p
        className="py-1 text-muted-foreground text-xs"
        style={{ paddingLeft: threadIndent(level, 0.5) }}
      >
        {owner === undefined
          ? "未所属のスレッドはありません。"
          : "まだスレッドがありません。"}
      </p>
    ) : (
      <ul className="flex flex-col gap-0.5">
        {items.map(({ groupId, primary, branches, status }) => (
          <li
            key={groupId}
            style={{ paddingLeft: threadIndent(level) }}
            data-filter-selection-exception={
              retainedGroupIds.has(groupId) || undefined
            }
          >
            <ChatItem
              chat={{ ...primary, status }}
              branchCount={branches.length}
              cache={latestPromptCache(branches)}
              now={now}
              unread={branches.some((chat) => unreadChatIds.has(chat.id))}
              selected={branches.some((chat) => chat.id === selectedId)}
              side={sideGroupIds.has(groupId)}
              note={openRowNote({
                side: sideGroupIds.has(groupId)
                  ? SIDE_CHAT_THREAD_NOTE
                  : undefined,
                // 条件が無くても一覧に出ないのは、アーカイブ済みのスレッドだけ
                exception: !retainedGroupIds.has(groupId)
                  ? undefined
                  : filtering
                    ? "filter"
                    : "archived",
              })}
              onSelect={() => onSelect(primary.id)}
              onRename={(title) => onRename(primary.id, title)}
              onDelete={() => setDeleting(primary)}
              onArchive={(archived) =>
                void onArchiveThread(primary.id, archived)
              }
            />
          </li>
        ))}
      </ul>
    );

  /**
   * スレッド一覧を開いているか。絞り込みだけを理由にタスクは開かない。
   * ただし選択中のスレッドのタスクは、利用者が閉じるまで開いておく
   * （送信して「回答生成中」に合うなど、一時表示の途中で条件に合っても行を隠さない）。
   */
  const isThreadListOpen = (key: string) =>
    isTemporarilyExpanded(key) ||
    isExpanded(expanded, key) ||
    (threadFiltering &&
      (opensWhileThreadFiltering(key)
        ? !expanded[`${FILTER_COLLAPSED_PREFIX}${key}`]
        : key === selectedTaskKey && !isCollapsedInSelection(key)));
  /** スレッド一覧をまとめて開閉する（個別の開閉と同じく保存する。#382）。 */
  const setThreadListsOpen = (keys: readonly string[], open: boolean) => {
    const toggled = keys.filter((key) => isThreadListOpen(key) !== open);
    setThreadLimits((current) => {
      const next = new Map(current);
      for (const key of toggled) next.delete(key);
      return next;
    });
    setSelectionExpansion(keys, open);
    setExpanded((current) => {
      const next = { ...current };
      for (const key of keys) {
        next[key] = open;
        const filterKey = `${FILTER_COLLAPSED_PREFIX}${key}`;
        if (threadFiltering && !open && opensWhileThreadFiltering(key))
          next[filterKey] = true;
        else delete next[filterKey];
      }
      saveExpanded(next);
      return next;
    });
  };
  const toggleThreadList = (key: string) =>
    setThreadListsOpen([key], !isThreadListOpen(key));
  // コマンドパレットの一括開閉（#382）。対象は、いまの絞り込みで出すスレッドがあるタスク
  // （まとめ方によらず。タグごとに複数のグループに出るタスクも、開閉は 1 つを共有する）
  const taskToggleRef = useRef<() => TaskThreadToggleTarget>(undefined);
  taskToggleRef.current = () => {
    const keys = [
      ...new Set(
        visibleTasks
          .filter(
            (item) =>
              threadsOf(item.id).length > 0 ||
              cloudThreadsOf(item.id).length > 0,
          )
          .map((item) => `task:${item.id}`),
      ),
    ];
    return {
      total: keys.length,
      openCount: keys.filter(isThreadListOpen).length,
      setAll: (open) => setThreadListsOpen(keys, open),
    };
  };
  useEffect(
    () =>
      registerTaskThreadToggle(
        () =>
          taskToggleRef.current?.() ?? {
            total: 0,
            openCount: 0,
            setAll: () => {},
          },
      ),
    [],
  );

  const renderTask = (item: TaskDto, level: number) => {
    const key = `task:${item.id}`;
    const threads = threadsOf(item.id);
    const externalThreads = cloudThreadsOf(item.id);
    // 表示するスレッドが無いタスクは開閉しない（矢印も出さない。#312）
    const expandable = threads.length > 0 || externalThreads.length > 0;
    const open = expandable && isThreadListOpen(key);
    // クラウドスレッドも同じ一覧の続きとして数える
    const allThreads = [...threads, ...externalThreads];
    const threadLimit = threadLimits.get(key) ?? TASK_THREADS_STEP;
    const shownThreads = new Set(
      open
        ? limitThreads(allThreads, threadLimit, (row) =>
            "groupId" in row
              ? openGroupIds.has(row.groupId)
              : row.id === selectedCloudThreadId,
          )
        : [],
    );
    // 隠れたスレッド（畳んでいる間と「もっと見る」の前。分岐を含む）の生成中をタスクの行に 1 つだけ出す（#323）
    const runningWhileHidden = threads.some(
      (group) =>
        !shownThreads.has(group) &&
        activeBranchesOf(group.branches).some(
          (chat) => chat.status === "running",
        ),
    );
    // サイドチャットで開いているスレッドの行が見えない間は、タスクの行に印を出す（#1246）
    const sideWhileHidden = threads.some(
      (group) => !shownThreads.has(group) && sideGroupIds.has(group.groupId),
    );
    const note = openRowNote({
      side: sideWhileHidden ? SIDE_CHAT_TASK_NOTE : undefined,
      exception: matchedTaskIds.has(item.id)
        ? undefined
        : item.archivedAt !== null
          ? "archived"
          : "filter",
    });
    // まだ見ていない回答のあるスレッドがあれば、タスクの行にも印を出す（絞り込みで隠れたスレッドも数える）
    const unread = groups.some(
      (group) =>
        group.primary.taskId === item.id &&
        unreadBranchOf(group.branches, unreadChatIds) !== undefined,
    );
    const cache = open
      ? undefined
      : latestPromptCache(
          groups
            .filter((group) => group.primary.taskId === item.id)
            .flatMap((group) => activeBranchesOf(group.branches)),
        );
    const pinned = pinnedIds.has(item.id);
    const snoozeExpiry = snoozeNotices.has(item.id)
      ? item.snoozeExpiry
      : undefined;
    // 開始日時の順に並べている間は、名前の前に開始時刻を出す（#443）
    const startTime =
      showStartTime && item.startAt !== null ? (
        <time
          data-task-start
          dateTime={new Date(item.startAt).toISOString()}
          className="shrink-0 text-muted-foreground text-xs tabular-nums"
        >
          {formatStartTime(item.startAt)}
        </time>
      ) : undefined;
    const badges = [
      ...(item.urlDraft?.status === "running"
        ? [
            <span
              key="url-draft"
              role="status"
              title="リンク先を読み取って自動入力中…"
              aria-label="自動入力中"
              className="inline-flex shrink-0 items-center text-muted-foreground"
            >
              <Loader2 className="size-3 animate-spin" aria-hidden />
            </span>,
          ]
        : item.urlDraft?.status === "failed"
          ? [
              <span
                key="url-draft"
                role="status"
                title={`自動入力に失敗しました: ${item.urlDraft.reason}`}
                aria-label="自動入力に失敗"
                className="inline-flex shrink-0 items-center text-destructive"
              >
                <AlertCircle className="size-3" aria-hidden />
              </span>,
            ]
          : []),
      // チェックリストの進み具合（#501）
      ...(item.checklist.total > 0
        ? [
            <ChecklistProgressBadge
              key="checklist"
              checklist={item.checklist}
            />,
          ]
        : []),
      ...(runningWhileHidden
        ? [<ChatStatusBadge key="running" status="running" />]
        : []),
      ...(unread || snoozeExpiry !== undefined
        ? [
            <SidebarActivityDot
              key="activity"
              unread={unread}
              snoozeAwaiting={snoozeExpiry !== undefined}
            />,
          ]
        : []),
      // タグ（#361）。行が狭いので 1 つだけ出し、残りは「+N」にまとめる。
      // タグごとにまとめているときは、見出しでタグが分かるので出さない（ピン留めの行も。#378）
      ...(item.tags.length > 0 && !groupByTag
        ? [
            <TagChips
              key="tags"
              tags={item.tags}
              max={1}
              className="shrink-0 flex-nowrap"
            />,
          ]
        : []),
      ...(item.status === "done"
        ? [
            <span
              key="done"
              className="shrink-0 rounded bg-muted px-1 text-[10px] text-muted-foreground"
            >
              完了
            </span>,
          ]
        : []),
    ];
    return (
      <li
        key={item.id}
        data-task-id={item.id}
        data-filter-selection-exception={
          !matchedTaskIds.has(item.id) || undefined
        }
        data-task-pinned={pinned || undefined}
        data-url-draft-status={item.urlDraft?.status}
        {...(runningWhileHidden ? { "data-running": "" } : {})}
      >
        <TreeRow
          level={level}
          expanded={open}
          expandable={expandable}
          onToggle={() => toggleThreadList(key)}
          // 名前を押すとタスクの概要を開く（開閉の状態は変えない。#312）
          onOpen={() => onOpenTask(item.id)}
          icon={
            item.priority !== null ? (
              <TaskPriorityIcon
                priority={item.priority}
                icon={pinned ? Pin : LayoutDashboard}
                labelPrefix={pinned ? "ピン留め中・" : ""}
                className="size-3.5"
              />
            ) : pinned ? (
              <Pin role="img" aria-label="ピン留め中" />
            ) : (
              <LayoutDashboard aria-hidden />
            )
          }
          {...(startTime !== undefined ? { prefix: startTime } : {})}
          label={item.name}
          selected={openTaskId === item.id}
          side={sideWhileHidden}
          note={note}
          {...(badges.length > 0 ? { badge: badges } : {})}
          trailing={
            cache === undefined ? undefined : (
              <PromptCacheMark {...cache} now={now} />
            )
          }
          actions={
            <>
              <RowAction
                label={`「${item.name}」の概要を開く`}
                onClick={() => onOpenTask(item.id)}
              >
                <FileText className="size-3.5" />
              </RowAction>
              <RowAction
                label={`「${item.name}」に新しいスレッド`}
                onClick={() => onNewInTask(item.id)}
              >
                <MessageSquarePlus className="size-3.5" />
              </RowAction>
              <DropdownMenu
                label={`「${item.name}」のメニュー`}
                triggerClassName="size-6"
                icon={<Settings className="size-3.5" />}
                items={[
                  ...(onOpenCloudThreads
                    ? [
                        {
                          label: "クラウドスレッド",
                          icon: <MessageSquareText />,
                          onSelect: () => onOpenCloudThreads(item.id),
                        },
                      ]
                    : []),
                  ...(snoozeExpiry === undefined
                    ? []
                    : [
                        {
                          label: "確認済みにする",
                          icon: <Check />,
                          onSelect: () => {
                            setActionError(undefined);
                            void onAcknowledgeSnoozeExpiry(
                              item.id,
                              snoozeExpiry.expiredAt,
                            ).catch(() => {
                              setActionError(
                                `「${item.name}」を確認済みにできませんでした。`,
                              );
                            });
                          },
                        },
                      ]),
                  {
                    label: pinned ? "ピン留めを解除" : "ピン留め",
                    icon: pinned ? <PinOff /> : <Pin />,
                    disabled: savingPin || pinnedTaskIds === undefined,
                    onSelect: () => void changePin(item, !pinned),
                  },
                  {
                    label: "既存のスレッドを追加",
                    icon: <ListPlus />,
                    onSelect: () => setAddingTo(item),
                  },
                  {
                    label: "タスクの設定",
                    icon: <SlidersHorizontal />,
                    onSelect: () =>
                      setTaskDialog({ kind: "settings", taskId: item.id }),
                    separatorBefore: true,
                  },
                  {
                    label: "タスクの名前を変える",
                    icon: <Pencil />,
                    onSelect: () =>
                      setTaskDialog({ kind: "rename", taskId: item.id }),
                  },
                  {
                    label: "アーカイブ",
                    icon: <Archive />,
                    onSelect: () => void onArchiveTask(item.id),
                    separatorBefore: true,
                  },
                  {
                    label: "タスクを削除",
                    icon: <Trash2 />,
                    onSelect: () =>
                      setTaskDialog({ kind: "delete", taskId: item.id }),
                    variant: "destructive",
                  },
                ]}
              />
            </>
          }
        />
        {open &&
          threads.length > 0 &&
          renderThreads(
            threads.filter((group) => shownThreads.has(group)),
            level + 1,
            item,
          )}
        {open &&
          renderCloudThreads(
            externalThreads.filter((row) => shownThreads.has(row)),
            level + 1,
            externalThreads,
          )}
        {open && shownThreads.size < allThreads.length && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-10 text-xs"
            aria-label={`「${item.name}」のスレッドをもっと見る`}
            onClick={() =>
              setThreadLimits((current) =>
                new Map(current).set(key, threadLimit + TASK_THREADS_STEP),
              )
            }
          >
            もっと見る
          </Button>
        )}
      </li>
    );
  };

  const openWikiEnvironmentId =
    openEnvironmentWikiId ??
    tasks.find((p) => p.id === openWikiTaskId && p.wikiMode === "environment")
      ?.environmentId;
  const orphans = unpinnedTasks.filter(
    (p) =>
      !environments.some((environment) => environment.id === p.environmentId),
  );
  const outsideTasks = threadsOf(null);
  const unassignedCloudThreads = cloudThreadsOf(null);
  const unassignedThreads = outsideTasks.filter(
    (group) => !group.primary.routineId,
  );
  const byRoutine = new Map<string, ChatGroup[]>();
  for (const group of outsideTasks) {
    const id = group.primary.routineId;
    if (!id) continue;
    const items = byRoutine.get(id) ?? [];
    items.push(group);
    byRoutine.set(id, items);
  }
  const routinesOpen = expandedInView("routines");
  const routineRows = routines.map(({ id, name }) => {
    const items = byRoutine.get(id);
    if (!items) return null;
    const key = `routine:${id}`;
    const open = expandedInView(key);
    const visible = moreRoutines.has(id)
      ? items
      : items.filter(
          (item, index) => index < 3 || openGroupIds.has(item.groupId),
        );
    return (
      <li key={key} data-routine={id}>
        <TreeRow
          level={1}
          expanded={open}
          onToggle={() => toggleInView(key)}
          icon={<CalendarClock aria-hidden />}
          label={name}
          actions={
            <>
              <RowAction
                label={`「${name}」のスレッドをすべて既読にする`}
                onClick={() => {
                  setActionError(undefined);
                  void onReadRoutine(id).catch(() =>
                    setActionError(
                      `「${name}」のスレッドを既読にできませんでした。`,
                    ),
                  );
                }}
              >
                <CheckCheck className="size-3.5" />
              </RowAction>
              <DropdownMenu
                label={`「${name}」のメニュー`}
                triggerClassName="size-6"
                icon={<Settings className="size-3.5" />}
                items={[
                  {
                    label: "ルーティンを開く",
                    icon: <CalendarClock />,
                    onSelect: () => onOpenRoutines(id),
                  },
                ]}
              />
            </>
          }
        />
        {open && renderThreads(visible, 2, undefined)}
        {open && visible.length < items.length && (
          <Button
            variant="ghost"
            size="sm"
            className="ml-10 text-xs"
            onClick={() =>
              setMoreRoutines((current) => new Set(current).add(id))
            }
          >
            さらに表示
          </Button>
        )}
      </li>
    );
  });

  const unassignedOpen = isThreadListOpen("unassigned");

  return (
    <aside
      id={id}
      hidden={hidden}
      aria-label="サイドバー"
      className="flex w-64 shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground [&[hidden]]:hidden"
      style={width === undefined ? undefined : { width }}
    >
      <header
        className="relative flex shrink-0 items-center gap-1 p-2"
        data-sidebar-view-header
      >
        <div className={cn("flex items-center", graphOpen && "hidden")}>
          <Button
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="新しいタスク"
            title="新しいタスク"
            onClick={() => setTaskDialog({ kind: "create" })}
          >
            <FolderPlus />
          </Button>
          <Button
            ref={searchButton}
            variant={searchOpen ? "secondary" : "ghost"}
            size="icon"
            className="size-7"
            aria-label="検索"
            title="スレッド・タスク・ノートを検索"
            aria-expanded={searchOpen}
            aria-controls={searchOpen ? searchId : undefined}
            // 開いているときは、押しても検索欄からフォーカスを外さない（外れると先に閉じてしまう）
            onMouseDown={(event) => {
              if (searchOpen) event.preventDefault();
            }}
            onClick={() =>
              searchOpen ? closeSearch(false) : setSearchOpen(true)
            }
          >
            <Search />
          </Button>
          {filterReady && (
            <ThreadFilterPanel
              state={filterState}
              environments={environments}
              onChange={changeFilter}
            />
          )}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {/* biome-ignore lint/a11y/useSemanticElements: 左ペインの表示を切り替えるボタン群 */}
          <div
            role="group"
            aria-label="左ペインの表示"
            className="flex shrink-0 items-center rounded-md bg-muted p-0.5"
          >
            <Button
              variant={!graphOpen ? "secondary" : "ghost"}
              size="icon"
              className="size-7 aria-pressed:bg-background aria-pressed:shadow-sm"
              aria-label="タスク一覧に切り替え"
              title="タスク一覧"
              aria-pressed={!graphOpen}
              onClick={() => {
                if (graphOpen) onCloseGraph();
              }}
            >
              <LayoutList />
            </Button>
            <span
              className="flex"
              title={
                !canShowGraph
                  ? "分岐・経路グラフを表示できる会話・ノートを開いてください"
                  : undefined
              }
            >
              <Button
                variant={graphOpen ? "secondary" : "ghost"}
                size="icon"
                className="size-7 aria-pressed:bg-background aria-pressed:shadow-sm"
                aria-label="分岐・経路グラフに切り替え"
                title="分岐・経路グラフ"
                aria-pressed={graphOpen}
                disabled={!canShowGraph || onOpenGraph === undefined}
                onClick={() => {
                  if (!graphOpen) onOpenGraph?.();
                }}
              >
                <Network />
              </Button>
            </span>
          </div>
          <DropdownMenu
            label="設定"
            icon={<Settings />}
            align="end"
            triggerClassName="size-7"
            items={[
              {
                label: "環境一覧",
                icon: <Boxes />,
                onSelect: () => {
                  environmentReturnFocus.current = null;
                  setEnvironmentListOpen(true);
                },
              },
              {
                label: "一般",
                icon: <SlidersHorizontal />,
                onSelect: onOpenGeneralSettings,
                separatorBefore: true,
              },
              ...(typeof location !== "undefined" &&
              location.protocol === "http:"
                ? [
                    {
                      label: "モバイルアクセス",
                      icon: <Smartphone />,
                      onSelect: onOpenMobile,
                    },
                  ]
                : []),
              {
                label: "ルーティン",
                icon: <CalendarClock aria-hidden />,
                onSelect: () => onOpenRoutines(),
              },
              {
                label: "タグ",
                icon: <Tag />,
                onSelect: onOpenTagSettings,
              },
              {
                label: "使用量",
                icon: <ChartColumn />,
                onSelect: onOpenUsage,
              },
              ...(onOpenRecommendationFeedback === undefined
                ? []
                : [
                    {
                      label: "推奨アクションのフィードバック",
                      icon: <MessageSquareText />,
                      onSelect: onOpenRecommendationFeedback,
                    },
                  ]),
            ]}
          />
        </div>
      </header>
      <div
        ref={graphSlotRef}
        className={graphOpen ? "flex min-h-0 flex-1 flex-col" : "hidden"}
      />
      <div className={graphOpen ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
        {searchOpen && (
          <SearchBox
            id={searchId}
            value={query}
            onChange={setQuery}
            onClose={closeSearch}
            filters={searchFilters}
            onFiltersChange={setSearchFilters}
          />
        )}
        {searching ? (
          <nav
            className="flex-1 overflow-y-auto px-2 pb-2"
            aria-label="検索結果"
          >
            <SearchResults
              chats={chats}
              tasks={tasks}
              environments={environments}
              wikis={wikis}
              currentTaskId={openTaskId ?? openWikiTaskId ?? taskId}
              onOpenTask={onOpenTask}
              onOpenPage={onOpenWikiPage}
              query={query}
              result={search.result}
              error={search.error}
              onOpen={onOpenSearchHit}
            />
          </nav>
        ) : (
          <nav
            className="flex-1 overflow-y-auto px-2 pb-2"
            aria-label="スレッド一覧"
          >
            {filterError && (
              <p role="alert" className="py-1 text-destructive text-xs">
                {filterError}
              </p>
            )}
            {actionError !== undefined && (
              <p role="alert" className="py-1 text-destructive text-xs">
                {actionError}
              </p>
            )}
            <ul className="flex flex-col gap-0.5">
              {pinnedTasks.map((item) => renderTask(item, 0))}
              {grouping === "none" &&
                unpinnedTasks.map((item) => renderTask(item, 0))}
              {/* タグごと（#361）。複数のタグを持つタスクはそれぞれの下に、タグの無いタスクは「タグなし」に出す */}
              {groupByTag &&
                [
                  ...tagGroups.map((tag) => ({
                    key: `tag:${tag.id}`,
                    tag,
                    label: tag.title,
                    members: unpinnedTasks.filter((task) =>
                      task.tags.some((item) => item.id === tag.id),
                    ),
                  })),
                  {
                    key: "tag:none",
                    tag: undefined,
                    label: "タグなし",
                    members: unpinnedTasks.filter(
                      (task) => task.tags.length === 0,
                    ),
                  },
                ]
                  .filter((group) => group.members.length > 0)
                  .map((group) => {
                    const open = expandedInView(group.key);
                    return (
                      <li key={group.key} data-tag-group={group.label}>
                        <TreeRow
                          level={0}
                          expanded={open}
                          onToggle={() => toggleInView(group.key)}
                          icon={<Tag aria-hidden />}
                          label={group.label}
                          actions={
                            // 実在するタグの行だけ（「タグなし」には出さない）
                            group.tag !== undefined && (
                              <RowAction
                                label={`タグ「${group.tag.title}」を付けて新しいタスクを追加`}
                                onClick={() => {
                                  const { id, title } = group.tag;
                                  setTaskDialog({
                                    kind: "create",
                                    tag: { id, title },
                                  });
                                }}
                              >
                                <FolderPlus className="size-3.5" />
                              </RowAction>
                            )
                          }
                        />
                        {open && (
                          <ul className="flex flex-col gap-0.5">
                            {group.members.map((member) =>
                              renderTask(member, 1),
                            )}
                          </ul>
                        )}
                      </li>
                    );
                  })}
              {groupByEnvironment &&
                environments.map((environment) => {
                  const key = `env:${environment.id}`;
                  const open = expandedInView(key);
                  // 共有 Wiki を使うタスクを優先し、無ければ環境の Wiki を明示的に開く。
                  const allMembers = tasks.filter(
                    (p) => p.environmentId === environment.id,
                  );
                  const first =
                    allMembers.find(
                      (p) =>
                        p.wikiMode === "environment" && p.archivedAt === null,
                    ) ??
                    allMembers.find((p) => p.wikiMode === "environment") ??
                    allMembers.find((p) => p.archivedAt === null) ??
                    allMembers[0];
                  const members = visibleTasks.filter(
                    (p) => p.environmentId === environment.id,
                  );
                  // 絞り込み中は、当てはまるタスクの無い環境を出さない
                  if (filtering && members.length === 0) {
                    return null;
                  }
                  const cosSelected = selectedId === cosChatId(environment.id);
                  const replyCount = replyCounts.get(environment.id) ?? 0;
                  const cosUnread =
                    unreadBranchOf(
                      cosChats.filter(
                        (chat) => chat.environmentId === environment.id,
                      ),
                      unreadChatIds,
                    ) !== undefined;
                  return (
                    <li
                      key={environment.id}
                      data-environment-id={environment.id}
                    >
                      <TreeRow
                        level={0}
                        expanded={open}
                        onToggle={() => toggleInView(key)}
                        icon={<Boxes aria-hidden />}
                        label={environment.name}
                        selected={
                          cosSelected ||
                          openWikiEnvironmentId === environment.id
                        }
                        trailing={
                          (cosUnread || replyCount > 0) && (
                            <span className="flex shrink-0 items-center gap-1.5">
                              {cosUnread && <SidebarActivityDot cos />}
                              {replyCount > 0 && (
                                <span
                                  role="img"
                                  aria-label={`CoSの返事待ち ${replyCount}件`}
                                  title={`CoSの返事待ち ${replyCount}件`}
                                  className="min-w-5 shrink-0 rounded-full bg-primary px-1.5 text-center text-primary-foreground text-xs leading-5"
                                >
                                  {replyCount}
                                </span>
                              )}
                            </span>
                          )
                        }
                        actions={
                          <>
                            <RowAction
                              label={`環境「${environment.name}」のCoSを開く`}
                              current={cosSelected}
                              onClick={() => onOpenCos(environment.id)}
                            >
                              <MessagesSquare className="size-3.5" />
                            </RowAction>
                            {first !== undefined &&
                              environment.wikiId !== null && (
                                <RowAction
                                  label={`環境「${environment.name}」の Wiki を開く`}
                                  onClick={() =>
                                    onOpenWiki(
                                      first.id,
                                      first.wikiMode !== "environment",
                                    )
                                  }
                                >
                                  <BookOpen className="size-3.5" />
                                </RowAction>
                              )}
                            <RowAction
                              label={`環境「${environment.name}」に新しいタスク`}
                              onClick={() =>
                                setTaskDialog({
                                  kind: "create",
                                  environmentId: environment.id,
                                })
                              }
                            >
                              <FolderPlus className="size-3.5" />
                            </RowAction>
                            <DropdownMenu
                              label={`環境「${environment.name}」のメニュー`}
                              triggerClassName="size-6"
                              icon={<Settings className="size-3.5" />}
                              items={[
                                {
                                  label: "環境の設定",
                                  icon: <SlidersHorizontal />,
                                  onSelect: () =>
                                    setEnvironmentDialog({
                                      kind: "settings",
                                      environmentId: environment.id,
                                    }),
                                },
                                {
                                  label: "環境を削除",
                                  icon: <Trash2 />,
                                  onSelect: () =>
                                    setEnvironmentDialog({
                                      kind: "delete",
                                      environmentId: environment.id,
                                    }),
                                  variant: "destructive",
                                },
                              ]}
                            />
                          </>
                        }
                      />
                      {open &&
                        (members.length === 0 ? (
                          <p
                            className="py-1 text-muted-foreground text-xs"
                            style={{ paddingLeft: threadIndent(1, 0.5) }}
                          >
                            まだタスクがありません。
                          </p>
                        ) : (
                          <ul className="flex flex-col gap-0.5">
                            {members
                              .filter((member) => !pinnedIds.has(member.id))
                              .map((member) => renderTask(member, 1))}
                          </ul>
                        ))}
                    </li>
                  );
                })}
              {groupByEnvironment &&
                orphans.map((orphan) => renderTask(orphan, 0))}
              {routineRows.some(Boolean) && (
                <li data-routines>
                  <TreeRow
                    level={0}
                    expanded={routinesOpen}
                    onToggle={() => toggleInView("routines")}
                    label="ルーティン"
                    icon={<CalendarClock aria-hidden />}
                  />
                  {routinesOpen && <ul>{routineRows}</ul>}
                </li>
              )}
              {(!filtering ||
                unassignedThreads.length > 0 ||
                unassignedCloudThreads.length > 0) && (
                <li data-unassigned>
                  <TreeRow
                    level={0}
                    expanded={unassignedOpen}
                    onToggle={() => toggleThreadList("unassigned")}
                    icon={<MessagesSquare aria-hidden />}
                    label="未所属のスレッド"
                    actions={
                      <RowAction
                        label="未所属に新しいスレッド"
                        title="未所属に新しいスレッド（Ctrl+N）"
                        onClick={() => onNewInTask(null)}
                      >
                        <MessageSquarePlus className="size-3.5" />
                      </RowAction>
                    }
                  />
                  {unassignedOpen &&
                    (unassignedThreads.length > 0 ||
                      unassignedCloudThreads.length === 0) &&
                    renderThreads(unassignedThreads, 1, undefined)}
                  {unassignedOpen &&
                    renderCloudThreads(unassignedCloudThreads, 1)}
                </li>
              )}
            </ul>
          </nav>
        )}
      </div>
      <TaskDialogs
        dialog={taskDialog}
        onClose={closeTaskDialog}
        tasks={tasks}
        environments={environments}
        onCreate={onCreateTask}
        draftFromUrl={onDraftTaskFromUrl}
        startsGoal={startGoalOnCreate}
        onRename={onRenameTask}
        onDelete={onDeleteTask}
        onSetAutoTerms={onSetAutoTerms}
        onSetWikiMode={onSetWikiMode}
        onSetEnvironment={onSetTaskEnvironment}
        onSetAdditionalDirectories={onSetTaskAdditionalDirectories}
        onPickDirectory={onPickDirectory}
      />
      <Dialog
        open={environmentListOpen && environmentDialog === undefined}
        onOpenChange={setEnvironmentListOpen}
        title="環境一覧"
        headerAction={
          <Button
            size="sm"
            onClick={() => setEnvironmentDialog({ kind: "create" })}
          >
            <PackagePlus />
            新しい環境
          </Button>
        }
      >
        {environments.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            環境はまだありません。
          </p>
        ) : (
          <ul className="min-w-0 divide-y">
            {environments.map((environment) => (
              <li key={environment.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 rounded-md px-2 py-3 text-left hover:bg-muted"
                  aria-label={`環境「${environment.name}」の設定`}
                  onClick={() =>
                    setEnvironmentDialog({
                      kind: "settings",
                      environmentId: environment.id,
                    })
                  }
                >
                  <span className="grid min-w-0 flex-1 gap-1">
                    <span
                      className="truncate text-sm font-medium"
                      title={environment.name}
                    >
                      {environment.name}
                    </span>
                    {environment.description && (
                      <span className="truncate text-xs text-muted-foreground">
                        {environment.description}
                      </span>
                    )}
                  </span>
                  <SlidersHorizontal className="size-4 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => setEnvironmentListOpen(false)}
          >
            閉じる
          </Button>
        </DialogFooter>
      </Dialog>
      <EnvironmentDialogs
        dialog={environmentDialog}
        onClose={closeEnvironmentDialog}
        environments={environments}
        wikis={wikis}
        defaultDirectory={defaultDirectory}
        onCreate={onCreateEnvironment}
        onUpdate={onUpdateEnvironment}
        onRenameWiki={onRenameWiki}
        onDelete={onDeleteEnvironment}
        onPickDirectory={onPickDirectory}
      />
      <AddThreadsDialog
        open={addingTo !== undefined}
        taskName={addingTo?.name ?? ""}
        candidates={groups
          .filter(
            (group) =>
              group.primary.taskId === null &&
              group.primary.wikiPageId === null,
          )
          .map((group) => group.primary)}
        onAdd={async (chatId) => {
          if (addingTo !== undefined) await onSetTask(chatId, addingTo.id);
        }}
        onClose={() => setAddingTo(undefined)}
        loadPreview={onLoadThreadPreview}
      />
      <Dialog
        open={deleting !== undefined}
        onOpenChange={(open) => {
          if (!open) setDeleting(undefined);
        }}
        title="スレッドを削除しますか？"
        description={`「${deleting?.title || "新しいスレッド"}」を、すべての会話ごと削除します。この操作は取り消せません。${deleting?.status === "running" ? "生成中の回答は止まります。" : ""}`}
      >
        <DialogFooter>
          <Button variant="outline" onClick={() => setDeleting(undefined)}>
            キャンセル
          </Button>
          <Button
            variant="destructive"
            onClick={async () => {
              if (deleting !== undefined) {
                await onDelete(deleting.id);
              }
              setDeleting(undefined);
            }}
          >
            削除
          </Button>
        </DialogFooter>
      </Dialog>
    </aside>
  );
};
