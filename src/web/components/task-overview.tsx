import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  AlertCircle,
  ArchiveRestore,
  BookOpen,
  Boxes,
  Check,
  ChevronDown,
  ClipboardList,
  Loader2,
  MessageSquare,
  Pencil,
  RotateCw,
  SlidersHorizontal,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { NoteRefData, WikiPageQuote } from "../../chat/quote.ts";
import type { ChatDto, TaskDto } from "../../router.ts";
import { useColumnData } from "../lib/column-memory.ts";
import { originColorOf } from "../lib/column-origin.ts";
import { MAIN_COLUMN, useColumns } from "../lib/columns.ts";
import {
  appendQuotePairDraft,
  hasDraft,
  taskDraftKey,
  wikiQuoteDraftTarget,
} from "../lib/composer-drafts.ts";
import {
  type ConversationContextFor,
  type NoteColumnSource,
  scopedNoteQuestion,
} from "../lib/conversation-context.ts";
import { type EditSession, EditSessionContext } from "../lib/edit-session.ts";
import type { ChatGroup, ThreadSendTarget } from "../lib/groups.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForTask } from "../lib/route.ts";
import { useSideQuoteNavigation } from "../lib/side-quote-navigation.ts";
import { formatDateTime } from "../lib/task-status.ts";
import { unreadBranchOf } from "../lib/unread.ts";
import {
  type SetSideChatMarks,
  useSideChatMarks,
} from "../lib/use-report-side-chats.ts";
import { useScrollPosition } from "../lib/use-scroll-position.ts";
import {
  openedWikiChatId,
  wikiChatIdentity,
  wikiConversationFromGroups,
} from "../lib/wiki-conversations.ts";
import { ChatStatusBadge, SidebarActivityDot } from "./chat-status-badge.tsx";
import type { ChatViewProps, NoteAskRequest } from "./chat-view.tsx";
import { SideChat } from "./chat-workspace.tsx";
import { CloudThreadTaskList } from "./cloud-thread-task-list.tsx";
import { ColumnStack } from "./column-stack.tsx";
import { NewThreadComposer } from "./new-thread-composer.tsx";
import { RecommendedActions } from "./recommended-actions.tsx";
import { TaskTags } from "./tags.tsx";
import { TaskChecklist } from "./task-checklist.tsx";
import { TaskLinks } from "./task-links.tsx";
import { TaskNotes, useTaskNotes } from "./task-notes.tsx";
import { TaskPriorityIcon } from "./task-priority-icon.tsx";
import { TaskDescription, TaskProgress } from "./task-progress.tsx";
import {
  type TaskTab,
  TaskTabs,
  TaskVisualizations,
} from "./task-visualizations.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu } from "./ui/dropdown-menu.tsx";
import { WikiPane } from "./wiki-pane.tsx";

/**
 * タスク概要の右側のペインで開いたノート（#447）と、ノートについてのサイドチャット（#556）。
 */
type NoteColumn =
  | {
      kind: "page";
      pageId: string;
      /** 閉じたときにフォーカスを戻す要素（押した一覧の行・用語）。 */
      returnFocus: HTMLElement | null;
    }
  | {
      kind: "chat";
      pageId: string;
      title: string;
      chatId?: string | undefined;
      environmentWiki?: boolean | undefined;
      originChatId?: string | undefined;
    };

/** タスク画面（`/t/<id>`）。スレッド・Wiki への入口と関連リンク。 */
export const TaskOverview = ({
  api,
  task,
  environmentName,
  relatedLinkPatterns,
  threads,
  cloudThreadsRevision = 0,
  onOpenCloudThreads,
  unreadChatIds,
  sendTargets,
  managerChat,
  notice,
  onDismissNotice,
  onOpenChat,
  onOpenMessage,
  onAskInSourceChat,
  onOpenTask,
  taskContextFor,
  onChangeTask,
  liveChatById,
  onConversationChange,
  onSideChatMarksChange,
  onChatActivity,
  onOpenWiki,
  onOpenEnvironmentWiki,
  onOpenWikiPage,
  models,
  onStarted,
  onChanged,
  onRestore,
  onManageTags,
  onEditSettings,
}: {
  /**
   * このタスクの「タスクの設定」（左ペインのタスク行のメニューと同じダイアログ）を開く（#553）。
   * 左ペインを閉じていても開ける。
   */
  onEditSettings?: (() => void) | undefined;
  /** タグの管理（設定の「タグ」）を開く（#361）。 */
  onManageTags?: (() => void) | undefined;
  api: ApiClient;
  task: TaskDto;
  environmentName?: string | undefined;
  relatedLinkPatterns: readonly string[];
  /** 進捗を保存したあと、タスクを取り直す。 */
  onChanged: () => Promise<void>;
  /** このタスクのスレッド（更新日時の新しい順）。 */
  threads: ChatGroup[];
  cloudThreadsRevision?: number;
  onOpenCloudThreads?: ((id?: string) => void) | undefined;
  unreadChatIds: ReadonlySet<string>;
  /** 推奨アクションを既存のスレッドで実行するときの送り先（#446。更新の新しい順）。 */
  sendTargets: ThreadSendTarget[];
  /**
   * 廃止した以前のタスク管理スレッド（#391）。一覧に出さないので、生成中・承認待ち・エラーはここで知らせる。
   * まだ読み込んでいなければ undefined。
   */
  managerChat?: ChatDto | undefined;
  /** 作成と同時に作業を始められなかったときの理由など（#402・#483・#607）。 */
  notice?: string | undefined;
  onDismissNotice?: (() => void) | undefined;
  onOpenChat: (chatId: string) => void;
  /** 会話を開き、そのメッセージまでスクロールする。 */
  onOpenMessage: (chatId: string, messageId: string) => void;
  onAskInSourceChat?: ((request: NoteAskRequest) => void) | undefined;
  onOpenTask?: ((taskId: string) => void) | undefined;
  taskContextFor?: ConversationContextFor | undefined;
  onChangeTask?: ChatViewProps["onChangeTask"];
  liveChatById?: ((id: string | undefined) => ChatDto | undefined) | undefined;
  onConversationChange?: ((chat: ChatDto) => void) | undefined;
  /** サイドチャットで開いている会話が変わったとき（左ペインの印。#1246）。 */
  onSideChatMarksChange?: SetSideChatMarks | undefined;
  onChatActivity?: (() => void) | undefined;
  onOpenWiki: () => void;
  /** 両方の Wiki を併用しているときに、環境の Wiki を開く（#550）。 */
  onOpenEnvironmentWiki?: (() => void) | undefined;
  /** Wiki 画面でノートを開く（右側のペインで開いた Wiki のノートの「Wiki で開く」）。 */
  onOpenWikiPage?:
    | ((pageId: string, environmentWiki?: boolean) => void)
    | undefined;
  /** 新しいスレッドの最初の質問で選べる Claude Code のモデル（#371）。 */
  models: ModelInfo[];
  /** 「新しいスレッド」の入力欄から送信して、会話を作ったとき（#371）。 */
  onStarted: (chatId: string) => void;
  /** アーカイブしたタスクを復元する（#241）。失敗したら reject する。 */
  onRestore: () => Promise<void>;
}) => {
  const sideQuoteNavigation = useSideQuoteNavigation();
  /** 「新しいスレッド」の入力欄を開いているか（#371。送るまで会話は作らない）。 */
  // 書きかけの下書きがあれば、入力欄を開いたまま出す（#490）
  const [composing, setComposing] = useState(() =>
    hasDraft(taskDraftKey(task.id)),
  );
  const newThreadButton = useRef<HTMLButtonElement>(null);
  /**
   * 編集モードか（#375）。概要は閲覧モードで開き、「編集」で入力欄と編集の操作を出す。
   * タスクを切り替えると（key が変わるので）閲覧モードに戻る。
   */
  const [editing, setEditing] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [finishError, setFinishError] = useState<string>();
  const flushers = useRef(new Set<() => Promise<boolean>>());
  const register = useCallback((flush: () => Promise<boolean>) => {
    flushers.current.add(flush);
    return () => {
      flushers.current.delete(flush);
    };
  }, []);
  const session = useMemo<EditSession>(
    () => ({ editing, register }),
    [editing, register],
  );
  /** 「編集を終了」。待っている変更を保存し、保存できなければ編集モードのまま入力を残す。 */
  const finish = async () => {
    setFinishing(true);
    setFinishError(undefined);
    try {
      const results = await Promise.all(
        [...flushers.current].map((flush) => flush().catch(() => false)),
      );
      if (results.every(Boolean)) {
        setEditing(false);
      } else {
        setFinishError(
          "保存できていない項目があります。入力は残っています。保存し直すか、内容を確かめてから「編集を終了」を押してください。",
        );
      }
    } finally {
      setFinishing(false);
    }
  };
  // このタスクのタスク限定ノート（#447）。押すと右側のペインで開く
  const notes = useTaskNotes(api, task.id);
  const workspace = `task:${task.id}`;
  const stack = useColumns<NoteColumn>(workspace);
  // 図から会話を開いて戻ったときに、同じタブを出す
  const [tabs, setTabs] = useColumnData<TaskTab>(workspace, "tab");
  const tab = tabs.current ?? "overview";
  type SideNoteSource = NoteColumnSource;
  const [paneSources, setPaneSources] = useColumnData<SideNoteSource>(
    workspace,
    "sources",
  );
  const [sideNoteAsks, setSideNoteAsks] = useState<
    Readonly<Record<string, NoteAskRequest | undefined>>
  >({});
  const openNote = useCallback(
    (pageId: string, from: string, source?: SideNoteSource) => {
      const active = document.activeElement;
      const key = stack.open(
        [`page:${pageId}`],
        {
          kind: "page",
          pageId,
          returnFocus:
            active instanceof HTMLElement && active !== document.body
              ? active
              : null,
        },
        from,
      );
      if (source !== undefined) {
        setPaneSources((current) => ({ ...current, [key]: source }));
      }
    },
    [stack.open, setPaneSources],
  );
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
  const closeNote = (key: string, returnFocus: HTMLElement | null) => {
    stack.close(key);
    requestAnimationFrame(() => {
      if (returnFocus?.isConnected) returnFocus.focus();
    });
  };
  /**
   * ノートについて質問するサイドチャット（#556）。選択範囲から開いたときは、引用を入力欄に添える
   * （引用はノートごとに持ち、すでに開いているサイドチャットにも添える）。
   */
  const [quotes, setQuotes] = useColumnData<WikiPageQuote>(workspace, "quotes");
  const [composerFocus, setComposerFocus] = useState<{
    key: string;
    request: number;
  }>();
  const askNote = (
    pageId: string,
    title: string,
    from: string,
    quote?: WikiPageQuote,
    chatId?: string,
    environmentWiki?: boolean,
  ) => {
    const key = stack.open(
      [wikiChatIdentity(task.id, pageId, chatId, paneSources[from]?.chatId)],
      {
        kind: "chat",
        pageId,
        title,
        chatId,
        environmentWiki,
        originChatId: paneSources[from]?.chatId,
      },
      from,
    );
    const existing = stack.all.find((column) => column.key === key);
    if (quote !== undefined)
      appendQuotePairDraft(
        chatId ??
          existing?.conversationId ??
          wikiQuoteDraftTarget(task.id, pageId, environmentWiki),
        quote,
        existing === undefined,
      );
    setQuotes((current) => ({ ...current, [key]: quote }));
    setComposerFocus((current) => ({
      key,
      request: (current?.request ?? 0) + 1,
    }));
  };
  // 一覧が変わったら（ノートが作られた・更新された）、開いているノートも読み直す
  const [noteRevision, setNoteRevision] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一覧が変わるたびに読み直す
  useEffect(() => setNoteRevision((revision) => revision + 1), [notes]);
  const openAdditionalWiki =
    task.wikiMode === "both" && task.environmentWikiId !== null
      ? onOpenEnvironmentWiki
      : undefined;
  const openSingleWiki = task.wikiId !== null ? onOpenWiki : openAdditionalWiki;
  type ThreadRow = { groupId: string; chat: ChatDto; unread: boolean };
  const unreadThreads: ThreadRow[] = [];
  const otherThreads: ThreadRow[] = [];
  for (const { groupId, primary, branches } of threads) {
    const unread = unreadBranchOf(branches, unreadChatIds);
    if (unread !== undefined) {
      unreadThreads.push({ groupId, chat: unread, unread: true });
    } else {
      otherThreads.push({ groupId, chat: primary, unread: false });
    }
  }
  const recentThreads = [
    ...unreadThreads,
    ...otherThreads.slice(0, Math.max(0, 5 - unreadThreads.length)),
  ];

  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  useScrollPosition({ memoryKey: pathForTask(task.id), viewport, content });
  const overview = (
    <div ref={viewport} className="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <div
        ref={content}
        className="mx-auto flex max-w-3xl flex-col gap-8 px-4 py-6"
      >
        {task.archivedAt !== null && (
          <ArchivedNotice archivedAt={task.archivedAt} onRestore={onRestore} />
        )}
        <header className="flex flex-col gap-3">
          <h1 className="flex items-center gap-2 font-bold text-2xl">
            {task.priority !== null && (
              <TaskPriorityIcon priority={task.priority} className="size-5" />
            )}
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {task.name}
            </span>
          </h1>
          {environmentName !== undefined && (
            <p className="flex items-center gap-2 text-muted-foreground text-sm">
              <Boxes aria-hidden className="size-4 shrink-0" />
              <span className="sr-only">環境</span>
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {environmentName}
              </span>
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              ref={newThreadButton}
              size="sm"
              aria-expanded={composing}
              disabled={composing}
              onClick={() => setComposing(true)}
            >
              <MessageSquare className="size-4" />
              新しいスレッド
            </Button>
            {openAdditionalWiki !== undefined && task.wikiId !== null ? (
              <DropdownMenu
                label="Wiki を開く"
                icon={
                  <>
                    <BookOpen aria-hidden />
                    Wiki を開く
                    <ChevronDown aria-hidden />
                  </>
                }
                align="start"
                triggerClassName=""
                triggerSize="sm"
                triggerVariant="outline"
                items={[
                  { label: "環境の Wiki", onSelect: openAdditionalWiki },
                  { label: "タスク限定 Wiki", onSelect: onOpenWiki },
                ]}
              />
            ) : (
              openSingleWiki !== undefined && (
                <Button size="sm" variant="outline" onClick={openSingleWiki}>
                  <BookOpen aria-hidden />
                  Wiki を開く
                </Button>
              )
            )}
            {/* 廃止した以前のタスク管理スレッド（#391）は、一覧に出さず、履歴をここから開く */}
            {task.managerChatId !== null && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  if (task.managerChatId !== null)
                    onOpenChat(task.managerChatId);
                }}
              >
                <ClipboardList className="size-4" />
                以前のタスク管理スレッドを開く
                {managerChat !== undefined && (
                  <ChatStatusBadge status={managerChat.status} />
                )}
              </Button>
            )}
            <span className="flex-1" />
            {onEditSettings !== undefined && (
              <Button size="sm" variant="outline" onClick={onEditSettings}>
                <SlidersHorizontal className="size-4" />
                タスクの設定
              </Button>
            )}
            {editing ? (
              <Button
                size="sm"
                variant="outline"
                disabled={finishing}
                onClick={() => void finish()}
              >
                <Check className="size-4" />
                {finishing ? "保存中…" : "編集を終了"}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="outline"
                onClick={() => {
                  setFinishError(undefined);
                  setEditing(true);
                }}
              >
                <Pencil className="size-4" />
                編集
              </Button>
            )}
          </div>
          {task.urlDraft !== undefined && (
            <UrlDraftNotice
              status={task.urlDraft}
              onRetry={async () => {
                await api.tasks.retryUrlDraft({ id: task.id });
                await onChanged();
              }}
            />
          )}
          {task.autoStart !== undefined && (
            <AutoStartNotice
              autoStart={task.autoStart}
              onOpenChat={onOpenChat}
              onDismiss={async () => {
                await api.tasks.dismissAutoStart({ id: task.id });
                await onChanged();
              }}
            />
          )}
          {notice !== undefined && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm"
            >
              <span className="flex-1">{notice}</span>
              {onDismissNotice !== undefined && (
                <button
                  type="button"
                  className="shrink-0 text-xs underline"
                  onClick={onDismissNotice}
                >
                  閉じる
                </button>
              )}
            </p>
          )}
          {finishError !== undefined && (
            <p role="alert" className="text-destructive text-sm">
              {finishError}
            </p>
          )}
          {composing && (
            <NewThreadComposer
              api={api}
              taskId={task.id}
              models={models}
              onStarted={onStarted}
              onClose={() => {
                setComposing(false);
                // 閉じたら、開いたボタンにフォーカスを戻す
                requestAnimationFrame(() => newThreadButton.current?.focus());
              }}
            />
          )}
        </header>

        <TaskTabs
          value={tab}
          onChange={(current) => setTabs(() => ({ current }))}
        />

        {tab === "visualizations" && (
          <div
            role="tabpanel"
            id="task-panel-visualizations"
            aria-labelledby="task-tab-visualizations"
          >
            <TaskVisualizations
              api={api}
              taskId={task.id}
              revision={JSON.stringify([
                threads.flatMap(({ branches }) =>
                  branches.map((chat) => [chat.id, chat.updatedAt]),
                ),
                managerChat?.updatedAt,
              ])}
              onOpen={onOpenMessage}
            />
          </div>
        )}

        {/* 編集中の入力を失わないよう、「図」を開いている間も外さずに隠す */}
        <div
          role="tabpanel"
          id="task-panel-overview"
          aria-labelledby="task-tab-overview"
          hidden={tab !== "overview"}
          className={tab === "overview" ? "flex flex-col gap-8" : undefined}
        >
          <TaskTags
            api={api}
            task={task}
            onChanged={onChanged}
            onManageTags={onManageTags}
          />

          {/* 兄弟の key は重ねない（同じ key だと、タスクを切り替えたときに説明欄が 2 つ残る） */}
          <TaskDescription
            key={`description:${task.id}`}
            api={api}
            task={task}
            onChanged={onChanged}
          />

          <TaskProgress api={api} task={task} onChanged={onChanged} />

          {/* チェックリスト（#501）は閲覧モードでもその場で操作できる */}
          <TaskChecklist
            key={`checklist:${task.id}`}
            api={api}
            taskId={task.id}
            revision={`${task.checklist.total}:${String(task.checklist.updatedAt)}`}
            onChanged={onChanged}
          />

          {/* 推奨アクション（#437）は閲覧モードだけに出す。候補が無ければ欄ごと出さない */}
          {!editing && (
            <RecommendedActions
              key={`recommendations:${task.id}`}
              api={api}
              taskId={task.id}
              basis={JSON.stringify([
                task.name,
                task.description,
                task.status,
                task.progressNote,
                threads[0]?.primary.updatedAt ?? null,
              ])}
              models={models}
              onStarted={onStarted}
              targets={sendTargets}
            />
          )}

          <TaskLinks
            key={`links:${task.id}`}
            patterns={relatedLinkPatterns}
            api={api}
            taskId={task.id}
            revision={`${String(task.updatedAt)}:${task.urlDraft?.status ?? ""}`}
          />

          <section
            aria-labelledby="task-threads"
            className="flex flex-col gap-3"
          >
            <h2
              id="task-threads"
              className="flex items-center gap-2 font-semibold text-base"
            >
              <MessageSquare className="size-4" />
              最近のスレッド
            </h2>
            {recentThreads.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                まだスレッドがありません。
              </p>
            ) : (
              <ul className="flex flex-col gap-1">
                {recentThreads.map(({ groupId, chat, unread }) => (
                  <li key={groupId}>
                    <button
                      type="button"
                      className="flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-accent"
                      onClick={() => onOpenChat(chat.id)}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        {unread && <SidebarActivityDot />}
                        <span className="truncate">
                          {chat.title === "" ? "新しいスレッド" : chat.title}
                        </span>
                        {chat.archivedAt !== null && (
                          <span className="shrink-0 text-muted-foreground text-xs">
                            アーカイブ済み
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-muted-foreground text-xs">
                        {new Date(chat.updatedAt).toLocaleString("ja-JP")}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {onOpenCloudThreads && (
            <CloudThreadTaskList
              api={api}
              task={task}
              refresh={cloudThreadsRevision}
              onOpen={onOpenCloudThreads}
            />
          )}
          <TaskNotes
            pages={notes}
            openPageIds={stack.columns.flatMap((column) =>
              column.kind === "page" ? [column.pageId] : [],
            )}
            onOpen={(pageId) => openNote(pageId, MAIN_COLUMN)}
          />
        </div>
      </div>
    </div>
  );
  return (
    <EditSessionContext.Provider value={session}>
      <ColumnStack
        reveal={stack.reveal}
        highlight={stack.highlight}
        main={overview}
        columns={stack.all.map((column) => {
          const position = stack.columns.findIndex(
            (item) => item.key === column.key,
          );
          return {
            key: column.key,
            windowTitle: column.kind === "chat" ? column.title : undefined,
            sideChatPopout: column.kind === "chat",
            position: position < 0 ? undefined : position,
            origin: column.origin,
            node:
              column.kind === "chat" ? (
                <SideChat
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
                      stack.open(
                        [wikiChatIdentity(task.id, column.pageId, parentId)],
                        {
                          kind: "chat",
                          pageId: column.pageId,
                          chatId: parentId,
                          environmentWiki: column.environmentWiki,
                          title: column.title,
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
                    stack.open(
                      [wikiChatIdentity(task.id, column.pageId, id)],
                      {
                        kind: "chat",
                        pageId: column.pageId,
                        chatId: id,
                        environmentWiki: column.environmentWiki,
                        title: column.title,
                      },
                      column.key,
                      { origin },
                    );
                  }}
                  onBranchCreated={(id) =>
                    stack.open(
                      [wikiChatIdentity(task.id, column.pageId, id)],
                      {
                        kind: "chat",
                        pageId: column.pageId,
                        title: column.title,
                        chatId: id,
                        environmentWiki: column.environmentWiki,
                      },
                      column.key,
                      { origin: null },
                    )
                  }
                  request={{
                    kind: "wiki",
                    taskId: task.id,
                    environmentWiki: column.environmentWiki,
                    pageId: column.pageId,
                    chatId: column.chatId,
                    originChatId: column.originChatId,
                    title: column.title,
                    quote: quotes[column.key],
                  }}
                  composerFocusRequest={
                    composerFocus?.key === column.key
                      ? composerFocus.request
                      : undefined
                  }
                  noteAskRequest={sideNoteAsks[column.key]}
                  api={api}
                  models={models}
                  taskWikiId={task.wikiId}
                  taskContextFor={taskContextFor}
                  liveConversation={liveChatById?.(
                    column.conversationId ?? column.chatId,
                  )}
                  onChatChange={onConversationChange}
                  relatedLinkPatterns={relatedLinkPatterns}
                  wikiRevision={noteRevision}
                  onOpenTask={onOpenTask}
                  onOpenChat={onOpenChat}
                  onChangeTask={onChangeTask}
                  onActivity={() => {
                    setNoteRevision((revision) => revision + 1);
                    onChatActivity?.();
                  }}
                  onClose={() => {
                    stack.close(column.key);
                    setQuotes((current) => ({
                      ...current,
                      [column.key]: undefined,
                    }));
                  }}
                  onClearWikiQuote={() =>
                    setQuotes((current) => ({
                      ...current,
                      [column.key]: undefined,
                    }))
                  }
                  onOpenWikiPane={(_, pageId, origin) =>
                    openNote(
                      pageId,
                      column.key,
                      origin === undefined
                        ? undefined
                        : { columnKey: column.key, ...origin },
                    )
                  }
                />
              ) : (
                (() => {
                  const paneSource = paneSources[column.key];
                  return (
                    <WikiPane
                      api={api}
                      chatById={(id) => wikiConversationFromGroups(threads, id)}
                      taskId={task.id}
                      taskWikiId={task.wikiId}
                      pageId={column.pageId}
                      revision={noteRevision}
                      onClose={() => closeNote(column.key, column.returnFocus)}
                      onOpenPage={(pageId) =>
                        openNote(pageId, column.key, paneSource)
                      }
                      onOpenChat={onOpenChat}
                      onOpenFull={
                        onOpenWikiPage === undefined
                          ? undefined
                          : (envWiki) => onOpenWikiPage(column.pageId, envWiki)
                      }
                      // ノート全体や選択範囲について、右側のサイドチャットで質問する（#556）
                      onAskNote={(title, chatId, environmentWiki) =>
                        askNote(
                          column.pageId,
                          title,
                          column.key,
                          undefined,
                          chatId,
                          environmentWiki,
                        )
                      }
                      openNoteConversationId={openedWikiChatId(
                        stack.columns.findLast(
                          (item) =>
                            item.kind === "chat" &&
                            item.pageId === column.pageId &&
                            openedWikiChatId(item) !== undefined,
                        ),
                      )}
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
                        quote,
                        scope,
                        chatId,
                        environmentWiki,
                      ) => {
                        if (scope === "thread") {
                          if (chatId !== undefined)
                            void api.chats
                              .get({ id: chatId })
                              .then(({ messages }) =>
                                onAskInSourceChat?.(
                                  scopedNoteQuestion(
                                    chatId,
                                    quote,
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
                          askNote(
                            column.pageId,
                            quote.sourcePage.title,
                            column.key,
                            quote,
                            chatId,
                            environmentWiki,
                          );
                      }}
                    />
                  );
                })()
              ),
          };
        })}
      />
    </EditSessionContext.Provider>
  );
};

/** アーカイブしたタスクの概要に出す案内と「復元」（#241）。 */
const ArchivedNotice = ({
  archivedAt,
  onRestore,
}: {
  archivedAt: Date | string;
  onRestore: () => Promise<void>;
}) => {
  const [restoring, setRestoring] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <section
      aria-label="アーカイブ済み"
      className="flex flex-col gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p>
          このタスクはアーカイブ済みです（{formatDateTime(archivedAt)}
          ）。サイドバーとタスク一覧には表示されません。
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={restoring}
          onClick={() => {
            setRestoring(true);
            setError(undefined);
            onRestore()
              .catch((cause: unknown) =>
                setError(
                  `復元できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
                ),
              )
              .finally(() => setRestoring(false));
          }}
        >
          <ArchiveRestore className="size-4" />
          復元
        </Button>
      </div>
      {error !== undefined && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  );
};

/** MCP で作ったときに始めた作業の状態（#503）。始めた・始められなかったら「閉じる」で消せる。 */
const AutoStartNotice = ({
  autoStart,
  onOpenChat,
  onDismiss,
}: {
  autoStart: NonNullable<TaskDto["autoStart"]>;
  onOpenChat: (chatId: string) => void;
  onDismiss: () => Promise<void>;
}) => {
  const dismiss = (
    <button
      type="button"
      className="shrink-0 text-xs underline"
      onClick={() => void onDismiss().catch(() => {})}
    >
      閉じる
    </button>
  );
  if (autoStart.state === "pending" || autoStart.state === "starting") {
    return (
      <div
        role="status"
        data-auto-start-state={autoStart.state}
        className="flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-muted-foreground text-sm"
      >
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
        <span>
          {autoStart.via === "recommendation"
            ? "「タスク作成時に作業を開始」で、推奨アクションを作って作業を始めています…"
            : "「タスク作成時に作業を開始」で、作業を始めるのを待っています…（同時に生成できる数の上限に達しているときは、空くまで待ちます）"}
        </span>
      </div>
    );
  }
  if (autoStart.state === "started") {
    const chatId = autoStart.chatId;
    return (
      <div
        role="status"
        data-auto-start-state="started"
        className="flex flex-wrap items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-sm"
      >
        <span className="min-w-0 flex-1 break-words">
          {autoStart.actionTitle
            ? `作成時に推奨アクション「${autoStart.actionTitle}」を新しいスレッドで始めました。`
            : "作成時に作業を新しいスレッドで始めました。"}
        </span>
        {chatId !== null && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => onOpenChat(chatId)}
          >
            スレッドを開く
          </Button>
        )}
        {dismiss}
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-auto-start-state="failed"
      className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm"
    >
      <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 break-words">
        作成時に作業を始められませんでした: {autoStart.reason ?? "（理由不明）"}
      </span>
      {dismiss}
    </div>
  );
};

/** URL からのバックグラウンド自動入力の状態と「再試行」（#465）。 */
const UrlDraftNotice = ({
  status,
  onRetry,
}: {
  status: NonNullable<TaskDto["urlDraft"]>;
  onRetry: () => Promise<void>;
}) => {
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState<string>();
  if (status.status === "running") {
    return (
      <div
        role="status"
        data-url-draft-status="running"
        className="flex items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-muted-foreground text-sm"
      >
        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
        <span>
          リンク先を読み取ってタスクの項目を自動入力しています…（手動で編集した項目は上書きされません）
        </span>
      </div>
    );
  }
  return (
    <div
      role="alert"
      data-url-draft-status="failed"
      className="flex flex-col gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-destructive text-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex min-w-0 flex-1 items-start gap-2">
          <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">
            自動入力に失敗しました: {status.reason}
          </span>
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={retrying}
          onClick={() => {
            setRetrying(true);
            setError(undefined);
            onRetry()
              .catch((cause: unknown) =>
                setError(
                  `再試行できませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
                ),
              )
              .finally(() => setRetrying(false));
          }}
        >
          <RotateCw className="size-3.5" aria-hidden />
          {retrying ? "再試行中…" : "再試行"}
        </Button>
      </div>
      {error !== undefined && <p className="text-xs">{error}</p>}
    </div>
  );
};
