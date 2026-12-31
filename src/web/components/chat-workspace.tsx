import { FilePlus, Filter, Plus, X } from "lucide-react";
import {
  type ComponentProps,
  type Dispatch,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import { isFastModeAgent } from "../../chat/fast-mode.ts";
import type {
  AnswerQuote,
  NoteRefData,
  QuoteData,
  WikiPageQuote,
} from "../../chat/quote.ts";
import {
  editQuotePair,
  type QuoteQuestionPair,
  quoteBatchParts,
  quoteBatchReady,
  removeQuotePair,
} from "../../chat/quote-batch.ts";
import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { AgentId } from "../../db/schema.ts";
import type { ChatDto, HistoryPageDto, TaskDto } from "../../router.ts";
import { AgentsContext } from "../lib/agents.ts";
import {
  ChatDefaultsContext,
  selectRunSettings,
} from "../lib/chat-defaults.ts";
import { notifyChatUpdated } from "../lib/chat-updates.ts";
import { useColumnData, writeColumnMemory } from "../lib/column-memory.ts";
import { type ColumnOrigin, originColorOf } from "../lib/column-origin.ts";
import { MAIN_COLUMN, useColumns } from "../lib/columns.ts";
import {
  appendQuotePairDraft,
  branchComposerDraftKey,
  branchQuoteDraftTarget,
  DRAFT_STORAGE_PREFIX,
  loadQuotePairs,
  QUOTE_PAIR_ADDED,
  QUOTE_PAIRS_CHANGED,
  quoteBatchDraftKey,
  quoteDraftKey,
  saveQuotePairs,
  wikiDraftKey,
  wikiQuoteDraftTarget,
} from "../lib/composer-drafts.ts";
import { markComposing } from "../lib/composer-open.ts";
import type {
  ConversationContextFor,
  NoteColumnSource,
} from "../lib/conversation-context.ts";
import {
  buildConversationGraph,
  conversationNode,
  type Delegation,
} from "../lib/conversation-graph.ts";
import { branchLabel, type ChatGroup } from "../lib/groups.ts";
import { type ImageAttachment, imageFileParts } from "../lib/image.ts";
import {
  attachNoteQuestionRoots,
  useNoteQuestionOrigins,
} from "../lib/note-question-roots.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import { pathForChat } from "../lib/route.ts";
import { pendingAnchor } from "../lib/scroll-memory.ts";
import { useSlashCommands } from "../lib/slash-commands.ts";
import {
  type BranchRequest,
  columnLabel,
  dismissRememberedThreadColumn,
  readThreadPathColumns,
  rememberedThreadGraph,
  requestThreadPath,
  type ThreadPathRequest,
  threadPathColumns,
  threadWorkspace,
  useThreadPathVersions,
  type WikiRequest,
  type WorkspaceColumn,
} from "../lib/thread-path-columns.ts";
import {
  type SetSideChatMarks,
  useReportSideChats,
  useSideChatMarks,
} from "../lib/use-report-side-chats.ts";

export type { WikiRequest } from "../lib/thread-path-columns.ts";

import {
  openedWikiChatId,
  wikiChatIdentity,
} from "../lib/wiki-conversations.ts";
import {
  AgentPicker,
  type AgentRunSettings,
  AgentUnavailableNotice,
  agentStatusOf,
  defaultAgentOf,
  firstSettingsOfAgent,
  hasAgentNotice,
  modelsOfAgent,
} from "./agent-picker.tsx";
import {
  ChatView,
  type ChatViewProps,
  type NoteAskRequest,
  NoteRefBlock,
  QuoteBlock,
  type WikiPaneOpenSource,
} from "./chat-view.tsx";
import { ColumnStack } from "./column-stack.tsx";
import {
  useColumnWindowScope,
  useDetachedColumns,
  useRevealNoteQuestion,
} from "./column-window.tsx";
import { Composer } from "./composer.tsx";
import {
  GraphPreviewOverlay,
  type GraphPreviewTarget,
} from "./graph-preview.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { NewNoteForm } from "./new-note-form.tsx";
import { PathGraph } from "./path-graph.tsx";
import { RateLimitBadge } from "./rate-limit-badge.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";
import { WikiPane } from "./wiki-pane.tsx";

const SHOW_FORK_POINTS_KEY = "monet.conversationGraph.showForkPoints";

type SideConversation = {
  chat: ChatDto;
  messages: ChatUIMessage[];
  /** 履歴の一部だけを読み込んだとき（CoS のスレッド）の、残りの情報。 */
  page: HistoryPageDto | undefined;
};
/** 引き継いだ範囲を除いた、最初の質問。 */
const firstQuestionOf = ({
  chat,
  messages,
  page,
}: SideConversation): ChatUIMessage | undefined =>
  page === undefined
    ? messages
        .slice(chat.inheritedCount)
        .find((message) => message.role === "user")
    : (page.firstQuestion as ChatUIMessage | undefined);
/** 分岐した会話、または Wiki ページにひも付く会話をサイドで開く。 */
export const SideChat = ({
  request,
  onClose,
  api,
  models,
  onConversation,
  onClearWikiQuote,
  composerFocusRequest,
  noteAskRequest,
  quoteNotice,
  taskContextFor,
  liveConversation,
  rememberedConversationId,
  onRememberConversation,
  onBranchCreated,
  onChatChange,
  taskWikiId,
  ...callbacks
}: Pick<
  ChatViewProps,
  | "api"
  | "models"
  | "onActivity"
  | "onChatChange"
  | "onOpenWikiPage"
  | "onOpenWikiPane"
  | "onWikiPageCreated"
  | "onLocateQuoteElsewhere"
  | "onOpenSideBranch"
  | "quoteFocus"
  | "onQuoteFocusResult"
  | "sideQuoteOrigins"
  | "taskWikiId"
  | "relatedLinkPatterns"
  | "wikiRevision"
  | "onOpenTask"
  | "onOpenChat"
  | "onOpenDetailsWikiPage"
  | "onChangeTask"
> & {
  request: BranchRequest | WikiRequest;
  onClose: () => void;
  /** Wiki ページの引用を消費・解除したときに親へ知らせる（#651）。 */
  onClearWikiQuote?: (() => void) | undefined;
  composerFocusRequest?: number | undefined;
  /** ノートから「元のチャットに追加」「元のチャットから分岐」を選んだときの指示（#557）。 */
  noteAskRequest?: NoteAskRequest | undefined;
  liveConversation?: ChatDto | undefined;
  rememberedConversationId?: string | undefined;
  onRememberConversation?: ((chatId: string) => void) | undefined;
  /** 既存のカラムを保持し、新規分岐をその右に開く。 */
  onBranchCreated?: ((chatId: string) => void) | undefined;
  taskContextFor?: ConversationContextFor | undefined;
  /** 開いている会話が変わったとき（閉じたときは undefined。#234）。 */
  onConversation?:
    | ((chatId: string | undefined, question?: string) => void)
    | undefined;
  /**
   * 引用元を示そうとしたが、メインで開いている会話に引用元が無かったとき（#239）。
   * onOpenSource があれば、引用元の会話をメインで開ける。
   */
  quoteNotice?:
    | { onOpenSource: (() => void) | undefined; onDismiss: () => void }
    | undefined;
}) => {
  const wiki = request.kind === "wiki" ? request : undefined;
  const draft = request.kind === "branch" ? request.draft : undefined;
  const parentId = draft?.parentId;
  const agents = useContext(AgentsContext);
  const chatDefaults = useContext(ChatDefaultsContext);
  const [pickedAgent, setAgent] = useState<AgentId>();
  const [parent, setParent] = useState<ChatDto>();
  const [parentFailed, setParentFailed] = useState(false);
  const [parentRetry, setParentRetry] = useState(0);
  // メイン表示中の会話ではなく、分岐の直接の親から設定と作業環境を取得する。
  // biome-ignore lint/correctness/useExhaustiveDependencies: エラー時の再試行で取得する。
  useEffect(() => {
    if (parentId === undefined) return;
    let active = true;
    setParentFailed(false);
    void api.chats.get({ id: parentId }).then(
      ({ chat }) => {
        if (active) setParent(chat);
      },
      () => {
        if (active) setParentFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [api, parentId, parentRetry]);
  const directParent = parent?.id === parentId ? parent : undefined;
  const parentPending = parentId !== undefined && directParent === undefined;
  const agent =
    pickedAgent ??
    directParent?.agent ??
    defaultAgentOf(agents, chatDefaults.agentDefaults);
  const [notice, setNotice] = useState<AgentId>();
  const draftSlashCommands = useSlashCommands(api, {
    agent,
    enabled: !parentPending,
    chatId: directParent?.id,
    cwd: directParent?.cwd,
    taskId: wiki?.taskId ?? directParent?.taskId,
  });
  const clearWikiQuote = useCallback(
    () => onClearWikiQuote?.(),
    [onClearWikiQuote],
  );
  const branchId = request.kind === "branch" ? request.id : undefined;
  const existingId =
    wiki?.chatId ?? (draft === undefined ? branchId : undefined);
  const [submittedId, setSubmittedId] = useState(rememberedConversationId);
  const [creating, setCreating] = useState(false);
  const sendingRef = useRef(false);
  const draftTarget =
    wiki !== undefined
      ? wikiQuoteDraftTarget(wiki.taskId, wiki.pageId, wiki.environmentWiki)
      : draft === undefined
        ? undefined
        : branchQuoteDraftTarget(draft.parentId, draft.messageId);
  const [draftPairs, setDraftPairs] = useState<QuoteQuestionPair[]>(() =>
    draftTarget === undefined ? [] : loadQuotePairs(draftTarget),
  );
  const [focusedDraftPair, setFocusedDraftPair] = useState<string>();
  const updateDraftPairs = (next: QuoteQuestionPair[]) => {
    if (draftTarget !== undefined) saveQuotePairs(draftTarget, next);
    setDraftPairs(next);
    if (!next.length) clearWikiQuote();
  };
  useEffect(() => {
    if (draftTarget === undefined) return;
    const refresh = () => setDraftPairs(loadQuotePairs(draftTarget));
    refresh();
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail === draftTarget) refresh();
    };
    const added = (event: Event) => {
      const { target, id } = (
        event as CustomEvent<{ target: string; id: string }>
      ).detail;
      if (target === draftTarget) setFocusedDraftPair(id);
    };
    const stored = (event: StorageEvent) => {
      if (event.key === DRAFT_STORAGE_PREFIX + quoteBatchDraftKey(draftTarget))
        refresh();
    };
    window.addEventListener(QUOTE_PAIRS_CHANGED, changed);
    window.addEventListener(QUOTE_PAIR_ADDED, added);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener(QUOTE_PAIRS_CHANGED, changed);
      window.removeEventListener(QUOTE_PAIR_ADDED, added);
      window.removeEventListener("storage", stored);
    };
  }, [draftTarget]);
  const [conversation, setConversation] = useState<
    SideConversation | null | undefined
  >(
    existingId === undefined && rememberedConversationId === undefined
      ? null
      : undefined,
  );
  const [error, setError] = useState<string>();
  const [pickedSettings, setPickedSettings] = useState<AgentRunSettings>();
  const initial = firstSettingsOfAgent(
    agents,
    agent,
    chatDefaults.defaults,
    models,
    chatDefaults.agentDefaults,
    chatDefaults.modelEfforts,
  );
  const firstSettings: AgentRunSettings =
    pickedSettings ??
    (draft && directParent && agent === directParent.agent
      ? {
          model: draft.settings.model ?? directParent.model,
          effort:
            draft.settings.effort === undefined
              ? (directParent.effort as AgentRunSettings["effort"])
              : draft.settings.effort,
          fastMode: isFastModeAgent(agent)
            ? (draft.settings.fastMode ?? directParent.fastMode)
            : false,
        }
      : initial);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, []);
  /** 会話の操作（分岐のマージ。#481）を出すヘッダーの場所。 */
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  // 引用を添えたら、続けて質問を書けるよう入力欄に移る（回答の選択範囲からの質問も。#220）。
  // 会話があれば ChatView が移すので、ここでは最初の質問の入力欄（会話が無いと分かってから出る）だけを扱う
  const composingFirst = conversation === null;
  const lastDraftPairId = draftPairs.at(-1)?.id;
  useEffect(() => {
    if (
      (draftPairs.length === 0 &&
        draft === undefined &&
        composerFocusRequest === undefined) ||
      !composingFirst
    ) {
      return;
    }
    if (lastDraftPairId !== undefined) {
      setFocusedDraftPair(lastDraftPairId);
      panel.current
        ?.querySelector<HTMLTextAreaElement>(
          `textarea[data-quote-question-id="${CSS.escape(lastDraftPairId)}"]`,
        )
        ?.focus();
    } else
      panel.current
        ?.querySelector<HTMLTextAreaElement>("textarea:not([disabled])")
        ?.focus();
  }, [
    draftPairs.length,
    lastDraftPairId,
    draft,
    composingFirst,
    composerFocusRequest,
  ]);

  const [branchRevision, setBranchRevision] = useState(0);
  const [groupBranches, setGroupBranches] = useState<ChatDto[]>([]);
  const receiptParentId =
    (conversation == null ? undefined : firstQuestionOf(conversation))?.metadata
      ?.sideDeliveryParentId ??
    (conversation == null ? wiki?.originChatId : undefined);
  const sideActivity = () => {
    setBranchRevision((revision) => revision + 1);
    if (receiptParentId !== undefined) notifyChatUpdated(receiptParentId);
    return callbacks.onActivity?.();
  };
  const onActivityRef = useRef(sideActivity);
  onActivityRef.current = sideActivity;
  const chatId = submittedId ?? existingId;
  const loadConversation = useCallback(async () => {
    if (chatId === undefined) return;
    setError(undefined);
    try {
      const through = pendingAnchor(`side:${pathForChat(chatId)}`);
      const result = await api.chats.get({
        id: chatId,
        page: through === undefined ? {} : { through },
      });
      setConversation({
        chat: result.chat,
        messages: result.messages as ChatUIMessage[],
        page: result.page,
      });
      if (submittedId !== undefined) {
        onActivityRef.current?.();
      }
    } catch {
      setError("サイドチャットを読み込めませんでした。");
    }
  }, [api, chatId, submittedId]);

  useEffect(() => {
    void loadConversation();
  }, [loadConversation]);

  // 開いている会話を伝える（新しい回答の印を外す。#234）
  const conversationId = conversation?.chat.id;
  // A side conversation has its own group, which can differ from the main conversation.
  // Refresh on activity and external group updates to show child branch state and fork points.
  const groupUpdatedAt = liveConversation?.updatedAt;
  const groupRevision = callbacks.wikiRevision;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Refresh on activity or a changed live conversation.
  useEffect(() => {
    if (conversationId === undefined) return;
    let active = true;
    const load = async () => {
      try {
        const items = await api.chats.group({ id: conversationId });
        if (active) setGroupBranches(items);
      } catch {
        // Keep the previous group on transient errors.
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, [api, conversationId, groupUpdatedAt, groupRevision, branchRevision]);
  const visibleBranches = groupBranches.filter(
    (branch) => branch.groupId === conversation?.chat.groupId,
  );
  const currentBranch =
    liveConversation?.id === conversationId
      ? liveConversation
      : (visibleBranches.find((branch) => branch.id === conversationId) ??
        conversation?.chat);
  const branches =
    currentBranch === undefined
      ? visibleBranches
      : [
          ...visibleBranches.filter((branch) => branch.id !== currentBranch.id),
          currentBranch,
        ];
  // 引用や参照資料のパートは含めず、入力された質問だけを経路の名前にする。
  const question =
    wiki === undefined || conversation == null
      ? undefined
      : firstQuestionOf(conversation)
          ?.parts.flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join(" ")
          .trim();
  useEffect(() => {
    onConversation?.(conversationId, question);
  }, [conversationId, onConversation, question]);
  useEffect(() => () => onConversation?.(undefined), [onConversation]);

  const submit = async (text: string, images: ImageAttachment[]) => {
    if (creating || parentPending || sendingRef.current) return false;
    const pairs = draftTarget === undefined ? [] : loadQuotePairs(draftTarget);
    if (pairs.length > 0 && !quoteBatchReady(pairs)) return false;
    sendingRef.current = true;
    requestNotificationPermission();
    setCreating(true);
    setError(undefined);
    try {
      const message = {
        id: crypto.randomUUID(),
        role: "user" as const,
        parts: [
          ...(pairs.length > 0
            ? quoteBatchParts(pairs)
            : text === ""
              ? []
              : [{ type: "text" as const, text }]),
          ...imageFileParts(images),
        ],
      };
      const result =
        wiki !== undefined
          ? await api.wiki.ask({
              taskId: wiki.taskId,
              environmentWiki: wiki.environmentWiki,
              pageId: wiki.pageId,
              originChatId: wiki.originChatId,
              message,
              agent,
              ...firstSettings,
            })
          : draft !== undefined && branchId !== undefined
            ? await api.chat.branch({
                parentId: draft.parentId,
                messageId: draft.messageId,
                branchId,
                message: {
                  ...message,
                  parts: [
                    ...(draft.quoteBatch === true || pairs.length > 0
                      ? []
                      : [{ type: "data-quote" as const, data: draft.quote }]),
                    ...message.parts,
                  ],
                },
                agent,
                ...firstSettings,
                selectBranch: false,
                sideDelivery: true,
              })
            : undefined;
      if (result === undefined) return false;
      // 質問した先の会話でも、続けて書けるよう入力欄を開いておく（#272）
      markComposing(result.chatId);
      if (draftTarget !== undefined) {
        const sent = new Set(pairs.map((pair) => pair.id));
        const remaining = loadQuotePairs(draftTarget).filter(
          (pair) => !sent.has(pair.id),
        );
        saveQuotePairs(draftTarget, []);
        if (remaining.length > 0)
          saveQuotePairs(result.chatId, [
            ...loadQuotePairs(result.chatId),
            ...remaining,
          ]);
        setDraftPairs([]);
      }
      clearWikiQuote();
      setConversation(undefined);
      setSubmittedId(result.chatId);
      onRememberConversation?.(result.chatId);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "質問を送信できませんでした。",
      );
      return false;
    } finally {
      sendingRef.current = false;
      setCreating(false);
    }
    sideActivity();
    return true;
  };

  const title =
    wiki !== undefined
      ? (wiki.title ?? conversation?.chat.title)
      : conversation == null
        ? undefined
        : branchLabel(conversation.chat);

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="サイドチャット"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none lg:border-l"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2">
        <div className="min-w-0">
          <h2 className="font-medium text-sm">サイドチャット</h2>
          {title !== undefined && (
            <p className="truncate text-muted-foreground text-xs" title={title}>
              {title}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <div ref={setActionsSlot} className="flex items-center" />
          <Button
            variant="ghost"
            size="icon"
            aria-label="サイドチャットを閉じる"
            onClick={onClose}
          >
            <X aria-hidden />
          </Button>
        </div>
      </header>
      {quoteNotice !== undefined && (
        <div
          role="status"
          className="flex flex-wrap items-center gap-2 border-b bg-muted/40 px-4 py-2 text-sm"
        >
          <span className="min-w-0 flex-1">
            引用元は、メインで開いている会話にありません。
          </span>
          {quoteNotice.onOpenSource !== undefined && (
            <Button
              size="sm"
              variant="outline"
              onClick={quoteNotice.onOpenSource}
            >
              引用元の会話をメインで開く
            </Button>
          )}
          <Button
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label="閉じる"
            onClick={quoteNotice.onDismiss}
          >
            <X className="size-3.5" aria-hidden />
          </Button>
        </div>
      )}
      {conversation != null ? (
        <ChatView
          key={conversation.chat.id}
          api={api}
          chat={conversation.chat}
          branches={branches}
          // 既存の会話を選ぶだけなら、今のカラムで切り替える。
          onSelectBranch={(id) => {
            setSubmittedId(id);
            onRememberConversation?.(id);
          }}
          onBranchCreated={onBranchCreated}
          initialMessages={conversation.messages}
          initialPage={conversation.page}
          models={models}
          environmentWiki={wiki?.environmentWiki}
          taskWikiId={taskWikiId}
          headerSlot={actionsSlot}
          side
          showRateLimit
          onChatChange={(changed) => {
            setConversation((value) =>
              value?.chat.id === changed.id
                ? { ...value, chat: changed }
                : value,
            );
            onChatChange?.(changed);
          }}
          composerFocusRequest={composerFocusRequest}
          noteAskRequest={noteAskRequest}
          {...(wiki !== undefined && title !== undefined
            ? { fixedNoteRef: { pageId: wiki.pageId, title } }
            : {})}
          {...taskContextFor?.(
            liveConversation?.id === conversation.chat.id
              ? liveConversation
              : conversation.chat,
          )}
          {...(wiki === undefined
            ? {}
            : {
                onClearQuote: clearWikiQuote,
              })}
          {...callbacks}
          onOpenSideBranch={callbacks.onOpenSideBranch ?? onBranchCreated}
          onActivity={sideActivity}
        />
      ) : conversation === undefined ? (
        <div className="flex flex-1 flex-col items-start gap-2 p-4 text-sm">
          {error === undefined ? (
            <p role="status">サイドチャットを読み込み中…</p>
          ) : (
            <>
              <p role="alert" className="text-destructive">
                {error}
              </p>
              <Button
                size="sm"
                variant="outline"
                onClick={() => void loadConversation()}
              >
                再読み込み
              </Button>
            </>
          )}
        </div>
      ) : (
        <>
          <div className="flex-1 overflow-y-auto p-4">
            {draft !== undefined &&
              draft.quoteBatch !== true &&
              draftPairs.length === 0 && <QuoteBlock text={draft.quote.text} />}
          </div>
          <div className="border-t p-4">
            {wiki !== undefined && title !== undefined && (
              <div className="mb-2">
                <NoteRefBlock note={{ pageId: wiki.pageId, title }} />
              </div>
            )}
            {error !== undefined && (
              <p role="alert" className="mb-2 text-destructive text-sm">
                {error}
              </p>
            )}
            {notice && (
              <AgentUnavailableNotice
                agent={notice}
                status={agentStatusOf(agents, notice)}
                onDismiss={() => setNotice(undefined)}
              />
            )}
            {parentPending && (
              <p
                role={parentFailed ? "alert" : "status"}
                className="mb-2 text-xs text-muted-foreground"
              >
                {parentFailed
                  ? "分岐元の設定を取得できませんでした。"
                  : "分岐元の設定を読み込み中…"}
                {parentFailed && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setParentRetry((n) => n + 1)}
                  >
                    再試行
                  </Button>
                )}
              </p>
            )}
            <Composer
              busy={false}
              pending={creating}
              sendBlocked={parentPending}
              quoteBatch={
                draftPairs.length === 0
                  ? undefined
                  : {
                      pairs: draftPairs,
                      focusedId: focusedDraftPair,
                      onEdit: (id, question) =>
                        updateDraftPairs(
                          editQuotePair(
                            loadQuotePairs(draftTarget ?? ""),
                            id,
                            question,
                          ),
                        ),
                      onRemove: (id) =>
                        updateDraftPairs(
                          removeQuotePair(
                            loadQuotePairs(draftTarget ?? ""),
                            id,
                          ),
                        ),
                      onClear: () => updateDraftPairs([]),
                    }
              }
              messageLabel="サイドチャットのメッセージ"
              slashCommands={draftSlashCommands.items}
              slashCommandsLoading={draftSlashCommands.loading}
              // 会話を作る前の書きかけも、同じ引用・ノートに戻ったら出す（#490）
              draftKey={
                wiki !== undefined
                  ? wikiDraftKey(wiki.taskId, wiki.pageId, wiki.environmentWiki)
                  : draft !== undefined
                    ? draft.quoteBatch === true
                      ? branchComposerDraftKey(draft.parentId, draft.messageId)
                      : quoteDraftKey(
                          draft.messageId,
                          draft.quote.text,
                          draft.parentId,
                        )
                    : undefined
              }
              toolbar={
                <>
                  <AgentPicker
                    agents={agents}
                    agent={agent}
                    disabled={creating || parentPending}
                    geminiUnavailableReason="最初のノート質問・分岐は非対応"
                    onChange={(next) => {
                      const status = agentStatusOf(agents, next);
                      setNotice(hasAgentNotice(status) ? next : undefined);
                      if (status.state !== "ready") {
                        setNotice(next);
                        return;
                      }
                      setError(undefined);
                      setAgent(next);
                      setPickedSettings(undefined);
                    }}
                  />
                  <ModelPicker
                    models={modelsOfAgent(agents, agent, models)}
                    model={firstSettings.model}
                    effort={firstSettings.effort}
                    showFastMode={agent === "codex"}
                    claudeFastMode={agent === "claude-code"}
                    fastMode={firstSettings.fastMode}
                    disabled={creating || parentPending}
                    onChange={(next, changed) => {
                      setPickedSettings(
                        selectRunSettings({
                          agent,
                          current: firstSettings,
                          next,
                          changed,
                          models: modelsOfAgent(agents, agent, models),
                          defaults: chatDefaults,
                        }),
                      );
                    }}
                  />
                </>
              }
              onSubmit={submit}
            />
            <div className="mt-1 flex justify-end empty:hidden">
              <RateLimitBadge
                api={api}
                agent={agent}
                activity={String(creating)}
              />
            </div>
          </div>
        </>
      )}
    </aside>
  );
};

/** 狭い画面（メインとカラムを 1 列ずつ表示する）か。 */
const isNarrow = () => window.matchMedia("(max-width: 1023.98px)").matches;

/** ノートを開いた元の会話と回答（カラムの情報付き。#557）。 */
type NoteSource = NoteColumnSource;

/**
 * メインの会話と、その右に開くカラム（サイドチャット・Wiki ノート・セッション詳細。#248）。
 * どのカラムから開いても右端に足し、すでに開いている会話（分岐ごと）・ノートなら、
 * そのカラムまでスクロールして見出しを強調する。カラムは個別に閉じられる。
 */
export const ChatWorkspace = ({
  loading,
  onAddTaskThread,
  onArchiveThread,
  onOpenChat,
  onFocusMessage,
  onOpenWikiPage,
  onSideChatsChange,
  onSideChatMarksChange,
  task,
  onOpenTask,
  relatedLinkPatterns,
  chatById,
  taskGroups,
  graphOpenRequest,
  graphOpen = false,
  onGraphOpenChange,
  graphSlot = null,
  ...props
}: Omit<ChatViewProps, "onOpenWikiPage"> & {
  /** カラムで開いている会話が変わったとき（新しい回答の印を外すのに使う。#234）。 */
  onSideChatsChange?: Dispatch<SetStateAction<string[]>> | undefined;
  /** サイドチャットで開いている会話が変わったとき（左ペインの印。#1246）。 */
  onSideChatMarksChange?: SetSideChatMarks | undefined;
  loading: boolean;
  onArchiveThread: (id: string, archived: boolean) => Promise<void>;
  onAddTaskThread: (taskId: string) => void;
  /** 別のスレッドの会話を開く（Wiki ページの「元の回答を開く」）。 */
  onOpenChat?: (chatId: string) => void;
  /** 指定した会話の該当発言へ移動して強調する（分岐・経路グラフの分岐点など。#644）。 */
  onFocusMessage?: ((chatId: string, messageId: string) => void) | undefined;
  /** 回答・ノートペインから Wiki 画面でノートを開く（元の会話・回答も伝える。#557、#550）。 */
  onOpenWikiPage?:
    | ((
        taskId: string,
        pageId: string,
        source?: WikiPaneOpenSource,
        environmentWiki?: boolean,
      ) => void)
    | undefined;
  /** 会話が属するタスク（セッション詳細に出す。#245）。 */
  task?: TaskDto | undefined;
  relatedLinkPatterns: readonly string[];
  chatById?: ((id: string | undefined) => ChatDto | undefined) | undefined;
  taskContextFor?: ComponentProps<typeof SideChat>["taskContextFor"];
  /** タスクの概要を開く（セッション詳細から。#245）。 */
  onOpenTask?: ((taskId: string) => void) | undefined;
  /** コマンドパレットから分岐・経路グラフを開く要求（#644）。 */
  taskGroups: readonly ChatGroup[];
  graphOpenRequest?: number | undefined;
  /** 左ペインに分岐・経路グラフを表示しているか（#863）。 */
  graphOpen?: boolean | undefined;
  /** 左ペインの分岐・経路グラフの開閉を親へ伝える（#863）。 */
  onGraphOpenChange?: ((open: boolean) => void) | undefined;
  /** 左ペイン内の描画先コンテナ（#863）。 */
  graphSlot?: HTMLElement | null | undefined;
}) => {
  const mainChatId = props.chat.id;
  const { active: activeWorkspace } = useColumnWindowScope();
  const detached = useDetachedColumns();
  const revealNoteQuestion = useRevealNoteQuestion();
  const [windowHeader, setWindowHeader] = useState<HTMLDivElement | null>(null);
  const mainDetached = detached?.has(MAIN_COLUMN) === true;
  const groupId = props.chat.groupId || mainChatId;
  const workspace = threadWorkspace(groupId);
  const stack = useColumns<WorkspaceColumn>(
    workspace,
    [`chat:${mainChatId}`],
    true,
  );
  const { columns, open, close, closeWhere, addIdentity } = stack;
  const [graphRequests, setGraphRequests] = useColumnData<ThreadPathRequest>(
    workspace,
    "graphNavigation",
  );
  const [graphDismissed, setGraphDismissed] = useColumnData<boolean>(
    workspace,
    "graphDismissed",
  );
  useEffect(() => {
    writeColumnMemory(`${workspace}:graphDetached`, [
      ...(detached?.keys() ?? []),
    ]);
    return () => writeColumnMemory(`${workspace}:graphDetached`, []);
  }, [workspace, detached]);
  useEffect(() => {
    const keys = Object.keys(graphDismissed);
    if (!keys.length) return;
    for (const key of keys) stack.dismissClosed(key);
    setGraphDismissed((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => !keys.includes(key)),
      ),
    );
  }, [graphDismissed, setGraphDismissed, stack.dismissClosed]);
  const mainChatIdRef = useRef(mainChatId);
  mainChatIdRef.current = mainChatId;
  const stackAllRef = useRef(stack.all);
  stackAllRef.current = stack.all;
  const originChatIdOf = useCallback((from: string): string => {
    if (from === MAIN_COLUMN) return mainChatIdRef.current;
    const parent = stackAllRef.current.find((column) => column.key === from);
    if (parent !== undefined) {
      return parent.openedFromChatId;
    }
    return mainChatIdRef.current;
  }, []);
  // メインで開いた会話をカラムでも開いていたら、そのカラムは閉じる
  useEffect(() => {
    if (loading) return;
    closeWhere((column) => column.identities.includes(`chat:${mainChatId}`));
  }, [loading, mainChatId, closeWhere]);

  /** コマンドパレットからグラフを開くときに強調する対象（操作中のメイン会話またはカラム。#644）。 */
  const activeColumnRef = useRef<string>(MAIN_COLUMN);
  const pendingColumnTargetRef = useRef<string | undefined>(undefined);
  const prevMainChatIdRef = useRef<string>(mainChatId);
  useEffect(() => {
    if (prevMainChatIdRef.current === mainChatId) return;
    prevMainChatIdRef.current = mainChatId;
    activeColumnRef.current = pendingColumnTargetRef.current ?? MAIN_COLUMN;
    pendingColumnTargetRef.current = undefined;
  }, [mainChatId]);

  const main = useRef<HTMLElement>(null);
  const focusComposer = () =>
    main.current
      ?.querySelector<HTMLTextAreaElement>("textarea[aria-label='メッセージ']")
      ?.focus();
  const restoreFocus = (returnFocus: HTMLElement | null) =>
    requestAnimationFrame(() => {
      if (returnFocus?.isConnected) {
        returnFocus.focus();
      } else {
        focusComposer();
      }
    });
  /** 分岐した会話を、from のカラム（メインなら MAIN_COLUMN）のすぐ右に開く。 */
  const openBranch = (
    request: BranchRequest,
    from: string,
    origin?: ColumnOrigin | null,
  ) =>
    open(
      [`chat:${request.id}`],
      { kind: "branch", request, openedFromChatId: originChatIdOf(from) },
      from,
      { origin },
    );
  const closeColumn = (key: string) => {
    const column = columns.find((item) => item.key === key);
    close(key);
    if (column?.kind === "wiki") {
      setWikiQuotes((current) => ({
        ...current,
        [key]: undefined,
      }));
    }
    setQuoteFocus((current) =>
      current?.columnKey === key ? undefined : current,
    );
    restoreFocus(column?.kind === "page" ? column.returnFocus : null);
  };

  // カラムで開いている会話（新しい回答の印を外す。#234）
  const [sideChats, setSideChats] = useState<Record<string, string>>({});
  const [questions, setQuestions] = useColumnData<string>(
    workspace,
    "wikiQuestions",
  );
  const onConversationOf = useCallback(
    (key: string) => (chatId: string | undefined, question?: string) => {
      if (chatId && question) {
        setQuestions((current) =>
          current[chatId] === question
            ? current
            : { ...current, [chatId]: question },
        );
      }
      if (chatId !== undefined) addIdentity(key, `chat:${chatId}`);
      setSideChats((current) => {
        if (current[key] === chatId) return current;
        const { [key]: _, ...rest } = current;
        return chatId === undefined ? rest : { ...rest, [key]: chatId };
      });
    },
    [addIdentity, setQuestions],
  );
  const conversationCallbacks = useRef(
    new Map<string, (chatId: string | undefined) => void>(),
  );
  const conversationCallback = (key: string) => {
    let callback = conversationCallbacks.current.get(key);
    if (callback === undefined) {
      callback = onConversationOf(key);
      conversationCallbacks.current.set(key, callback);
    }
    return callback;
  };
  const openKeys = columns.map((column) => column.key).join(",");
  const sideChatIds = Object.entries(sideChats)
    .filter(([key]) => openKeys.split(",").includes(key))
    .map(([, chatId]) => chatId);
  useReportSideChats(sideChatIds, onSideChatsChange);
  useSideChatMarks(sideChatIds, onSideChatMarksChange);

  /**
   * サイドチャットの引用の引用元を、メインのチャットで示す（#239）。
   * 引用元がメインの会話に無ければ、そのサイドチャットに知らせて引用元の会話を開けるようにする。
   */
  const [quoteFocus, setQuoteFocus] = useState<{
    quote: AnswerQuote;
    chatId: string;
    parentId: string | null;
    nonce: number;
    missed: boolean;
    /** 引用元を示そうとしたサイドチャットのカラム。 */
    columnKey: string;
    targetKey: string;
  }>();
  const locateInMain = (
    quote: AnswerQuote,
    chat: ChatDto,
    columnKey: string,
  ) => {
    // 引用した会話の直接の親を優先する。すでに開いている親カラムを置き換えない。
    const parentColumn =
      chat.parentId === null || chat.parentId === mainChatId
        ? undefined
        : [...stack.all, ...stack.closed].find(
            (column) =>
              column.conversationId === chat.parentId ||
              sideChats[column.key] === chat.parentId ||
              column.identities.includes(`chat:${chat.parentId}`),
          );
    const targetKey = parentColumn?.key ?? MAIN_COLUMN;
    if (parentColumn !== undefined) stack.switchToPath(parentColumn.key);
    else if (isNarrow()) stack.backToMain();
    setQuoteFocus({
      quote,
      chatId: chat.id,
      parentId: chat.parentId,
      nonce: Math.random(),
      missed: false,
      columnKey,
      targetKey,
    });
  };
  const quoteFocusRef = useRef(quoteFocus);
  quoteFocusRef.current = quoteFocus;
  const onQuoteFocusResult = (nonce: number, found: boolean) => {
    const current = quoteFocusRef.current;
    if (current?.nonce !== nonce) return;
    if (found) {
      setQuoteFocus(undefined);
      return;
    }
    // 狭い画面（メインに戻った）で見つからなければ、引用元の会話をメインで開く
    if (
      current.targetKey === MAIN_COLUMN &&
      isNarrow() &&
      current.parentId !== null &&
      props.onSelectBranch !== undefined
    ) {
      props.onSelectBranch(current.parentId);
      return;
    }
    setQuoteFocus({ ...current, missed: true });
  };
  /** ノートペインを開いた元の会話・回答（カラム key ごと。#557）。 */
  const [pageSources, setPageSources] = useColumnData<NoteSource>(
    workspace,
    "sources",
  );
  /** ノートからメインの会話へ送る「追加」「分岐」の指示（#557）。 */
  const [mainNoteAsk, setMainNoteAsk] = useState<NoteAskRequest>();
  /** ノートからサイドチャットへ送る「追加」「分岐」の指示（カラム key ごと。#557）。 */
  const [sideNoteAsks, setSideNoteAsks] = useState<
    Readonly<Record<string, NoteAskRequest | undefined>>
  >({});
  /**
   * 用語・引用の Wiki ノートを、from のカラムのすぐ右に開く（今の経路で開いていればそのカラムに移る）。
   */
  const openWikiPane = useCallback(
    (
      taskId: string | null,
      pageId: string,
      from: string,
      options?: {
        transient?: boolean;
        source?: NoteSource | undefined;
        fromDetails?: boolean;
      },
    ) => {
      const active = options?.fromDetails
        ? document.querySelector("[data-session-details-toggle]")
        : document.activeElement;
      const key = open(
        [`page:${pageId}`],
        {
          kind: "page",
          taskId,
          pageId,
          returnFocus:
            active instanceof HTMLElement && active !== document.body
              ? active
              : null,
          openedFromChatId: originChatIdOf(from),
        },
        from,
        options?.fromDetails ? { origin: null, direct: true } : options,
      );
      if (options?.source !== undefined) {
        const nextSource = options.source;
        setPageSources((current) => ({ ...current, [key]: nextSource }));
      }
    },
    [open, originChatIdOf, setPageSources],
  );
  /**
   * ノートの「元のチャットに追加」「元のチャットから分岐」（#557）。
   * ノートを開いた実際の会話（メインかサイドチャット）へ移動し、参照ノートを添えて入力欄を開く。
   */
  const askInSourceChat = (
    source: NoteSource,
    mode: "append" | "branch",
    note: NoteRefData,
  ) => {
    const nonce = Date.now() + Math.random();
    const request: NoteAskRequest = {
      chatId: source.chatId,
      mode,
      messageId: mode === "branch" ? source.messageId : undefined,
      note,
      nonce,
    };
    if (source.columnKey === MAIN_COLUMN) {
      stack.backToMain();
      if (source.chatId !== props.chat.id) {
        if (props.branches?.some((branch) => branch.id === source.chatId)) {
          props.onSelectBranch?.(source.chatId);
        } else {
          onOpenChat?.(source.chatId);
        }
      }
      setMainNoteAsk(request);
      return;
    }
    const visible = columns.find(
      (item) =>
        item.key === source.columnKey ||
        item.identities.includes(`chat:${source.chatId}`),
    );
    if (visible !== undefined) {
      stack.show(visible.key, false);
      setSideNoteAsks((current) => ({ ...current, [visible.key]: request }));
      return;
    }
    const hidden = stack.all.find(
      (item) =>
        item.key === source.columnKey ||
        item.identities.includes(`chat:${source.chatId}`),
    );
    if (hidden !== undefined) {
      stack.switchToPath(hidden.key);
      setSideNoteAsks((current) => ({ ...current, [hidden.key]: request }));
      return;
    }
    const reopened = openBranch(
      { kind: "branch", id: source.chatId },
      MAIN_COLUMN,
      null,
    );
    setSideNoteAsks((current) => ({ ...current, [reopened]: request }));
  };
  /** ノートから開いたサイドチャットに渡す引用（カラムごと。#651、#699）。 */
  const [wikiQuotes, setWikiQuotes] = useColumnData<WikiPageQuote>(
    workspace,
    "quotes",
  );
  const [composerFocus, setComposerFocus] = useState<{
    key: string;
    request: number;
  }>();
  const askWikiNote = (
    taskId: string,
    pageId: string,
    from: string,
    title: string,
    quote?: WikiPageQuote,
    chatId?: string,
    environmentWiki?: boolean,
  ) => {
    if (from !== MAIN_COLUMN && detached?.has(from)) stack.switchToPath(from);
    const key = open(
      [wikiChatIdentity(taskId, pageId, chatId, pageSources[from]?.chatId)],
      {
        kind: "wiki",
        request: {
          kind: "wiki",
          taskId,
          pageId,
          title,
          chatId,
          environmentWiki,
          originChatId: pageSources[from]?.chatId,
        },
        openedFromChatId: originChatIdOf(from),
      },
      from,
    );
    const existing = stack.all.find((column) => column.key === key);
    if (quote !== undefined)
      appendQuotePairDraft(
        chatId ??
          sideChats[key] ??
          existing?.conversationId ??
          wikiQuoteDraftTarget(taskId, pageId, environmentWiki),
        quote,
        existing === undefined,
      );
    setWikiQuotes((current) => ({ ...current, [key]: quote }));
    revealNoteQuestion(from, key);
    setComposerFocus((current) => ({
      key,
      request: (current?.request ?? 0) + 1,
    }));
  };

  /** 同じ分岐元の未送信カラムを再利用する。別の分岐元の下書きはそのまま残す。 */
  const openQuotedBranch = (
    parentId: string,
    messageId: string,
    quote: QuoteData,
    settings: NonNullable<BranchRequest["draft"]>["settings"],
    from: string,
  ) => {
    const existing = stack.all.findLast(
      (column) =>
        column.kind === "branch" &&
        column.request.draft?.quoteBatch === true &&
        column.request.draft.parentId === parentId &&
        column.request.draft.messageId === messageId &&
        column.conversationId === undefined &&
        sideChats[column.key] === undefined,
    );
    const id =
      existing?.kind === "branch" ? existing.request.id : crypto.randomUUID();
    const key =
      existing?.key ??
      openBranch(
        {
          kind: "branch",
          id,
          draft: { parentId, messageId, quote, settings, quoteBatch: true },
        },
        from,
      );
    if (existing !== undefined) stack.switchToPath(existing.key);
    appendQuotePairDraft(
      branchQuoteDraftTarget(parentId, messageId),
      quote,
      existing === undefined,
    );
    setComposerFocus((current) => ({
      key,
      request: (current?.request ?? 0) + 1,
    }));
  };

  /**
   * スレッド限定ノートの選択範囲から質問する（#556）。ノートはこのスレッドだけのものなので、
   * メインの会話の最後の回答から分岐して、引用を添えたサイドチャットを開く（質問の履歴もスレッドに残る）。
   */
  const askThreadNote = async (
    quote: WikiPageQuote,
    from: string,
    parentId: string,
  ) => {
    const loaded = await props.api.chats
      .get({ id: parentId })
      .catch(() => undefined);
    const answer = loaded?.messages.findLast(
      (message) => message.role === "assistant",
    );
    if (answer === undefined) return;
    openQuotedBranch(parentId, answer.id, quote, {}, from);
  };

  /** 経路の切り替えに出す、カラムの名前（#254）。 */
  const [pageTitles, setPageTitles] = useColumnData<string>(
    workspace,
    "pageTitles",
  );
  const pathLabels = {
    chats: props.branches ?? [props.chat],
    pageTitles,
    questions,
    sideChats,
  };
  const labelOf = (column: (typeof stack.all)[number]) =>
    columnLabel(column, pathLabels);
  const activeMainNoteAsk =
    mainNoteAsk !== undefined &&
    (props.noteAskRequest === undefined ||
      mainNoteAsk.nonce >= props.noteAskRequest.nonce)
      ? mainNoteAsk
      : props.noteAskRequest;
  // 会話で Claude が Wiki を編集したかもしれないので、送信・完了のたびに開いているノートを読み直す
  const [wikiRevision, setWikiRevision] = useState(0);
  const onActivity = () => {
    setWikiRevision((revision) => revision + 1);
    return props.onActivity?.();
  };

  /**
   * メインから引用して開いたサイドチャットの、紫の破線の起点（#267）。メインのチャットが、
   * 破線をカラムと同じ色で強調する（選択範囲から開いて質問を送った後も、その破線を強調する）。
   */
  const quoteOriginsFor = (parentKey: string) =>
    columns.flatMap((column, position) => {
      if (column.kind === "page" || column.parent !== parentKey) return [];
      const { origin } = column;
      if (origin?.kind === "sideQuote") {
        return [{ chatId: origin.chatId, color: originColorOf(position) }];
      }
      if (
        column.kind === "branch" &&
        origin?.kind === "range" &&
        column.request.draft !== undefined
      ) {
        return [
          {
            chatId:
              sideChats[column.key] ??
              column.conversationId ??
              column.request.id,
            color: originColorOf(position),
          },
        ];
      }
      return [];
    });
  const liveChat =
    props.branches?.find((branch) => branch.id === props.chat.id) ?? props.chat;

  const renderColumn = (column: (typeof columns)[number]) => {
    switch (column.kind) {
      case "page": {
        const columnTaskId = column.taskId;
        const source = pageSources[column.key];
        return (
          <WikiPane
            api={props.api}
            chatById={chatById}
            taskId={columnTaskId}
            chatId={source?.chatId ?? props.chat.id}
            pageId={column.pageId}
            revision={wikiRevision}
            taskWikiId={task?.wikiId}
            onClose={() => closeColumn(column.key)}
            onTitle={(title) =>
              setPageTitles((current) =>
                current[column.pageId] === title
                  ? current
                  : { ...current, [column.pageId]: title },
              )
            }
            onOpenPage={(pageId) =>
              openWikiPane(columnTaskId, pageId, column.key, { source })
            }
            onAskNote={
              columnTaskId === null
                ? undefined
                : (title, chatId, environmentWiki) =>
                    askWikiNote(
                      columnTaskId,
                      column.pageId,
                      column.key,
                      title,
                      undefined,
                      chatId,
                      environmentWiki,
                    )
            }
            openNoteConversationId={openedWikiChatId(
              columns.findLast(
                (item) =>
                  item.kind === "wiki" &&
                  item.request.taskId === columnTaskId &&
                  item.request.pageId === column.pageId &&
                  openedWikiChatId(item) !== undefined,
              ),
            )}
            onAskAppend={
              source === undefined
                ? undefined
                : (note) => askInSourceChat(source, "append", note)
            }
            onAskBranch={
              source?.messageId !== undefined && source.branchable !== false
                ? (note) => askInSourceChat(source, "branch", note)
                : undefined
            }
            branchDisabledReason={
              source?.messageId !== undefined && source.branchable === false
                ? "この回答からは分岐できません。回答が終わってから選んでください。"
                : undefined
            }
            onAskSelection={(quote, scope, chatId, environmentWiki) => {
              if (scope === "thread") {
                if (chatId !== undefined)
                  void askThreadNote(quote, column.key, chatId);
              } else if (columnTaskId !== null) {
                askWikiNote(
                  columnTaskId,
                  column.pageId,
                  column.key,
                  quote.sourcePage.title,
                  quote,
                  chatId,
                  environmentWiki,
                );
              }
            }}
            {...(props.onWikiPageCreated === undefined
              ? {}
              : { onWikiPageCreated: props.onWikiPageCreated })}
            onOpenFull={
              onOpenWikiPage === undefined || columnTaskId === null
                ? undefined
                : (envWiki) =>
                    onOpenWikiPage(
                      columnTaskId,
                      column.pageId,
                      source === undefined
                        ? undefined
                        : {
                            chatId: source.chatId,
                            messageId: source.messageId,
                            branchable: source.branchable,
                          },
                      envWiki,
                    )
            }
            onOpenChat={onOpenChat}
          />
        );
      }
      case "branch":
      case "wiki":
        return (
          <SideChat
            request={
              column.kind === "wiki"
                ? {
                    ...column.request,
                    quote: wikiQuotes[column.key],
                  }
                : column.request
            }
            onClearWikiQuote={
              column.kind === "wiki"
                ? () =>
                    setWikiQuotes((current) => ({
                      ...current,
                      [column.key]: undefined,
                    }))
                : undefined
            }
            taskWikiId={
              task?.id === props.chat.taskId ? task?.wikiId : undefined
            }
            composerFocusRequest={
              composerFocus?.key === column.key
                ? composerFocus.request
                : undefined
            }
            noteAskRequest={sideNoteAsks[column.key]}
            api={props.api}
            models={props.models}
            taskContextFor={props.taskContextFor}
            liveConversation={chatById?.(sideChats[column.key])}
            rememberedConversationId={column.conversationId}
            onRememberConversation={(id) =>
              stack.rememberConversation(column.key, id)
            }
            onBranchCreated={(id) => {
              if (column.kind === "wiki") {
                open(
                  [`chat:${id}`],
                  {
                    kind: "wiki",
                    request: {
                      ...column.request,
                      chatId: id,
                      quote: undefined,
                    },
                    openedFromChatId: originChatIdOf(column.key),
                  },
                  column.key,
                  { origin: null },
                );
              } else {
                openBranch({ kind: "branch", id }, column.key, null);
              }
            }}
            onConversation={conversationCallback(column.key)}
            onChatChange={props.onChatChange}
            relatedLinkPatterns={relatedLinkPatterns}
            wikiRevision={wikiRevision}
            onOpenTask={onOpenTask}
            onOpenChat={onOpenChat}
            onChangeTask={props.onChangeTask}
            onLocateQuoteElsewhere={(quote, chat) =>
              locateInMain(quote, chat, column.key)
            }
            sideQuoteOrigins={quoteOriginsFor(column.key)}
            quoteFocus={
              quoteFocus?.targetKey === column.key && !quoteFocus.missed
                ? quoteFocus
                : undefined
            }
            onQuoteFocusResult={onQuoteFocusResult}
            onOpenSideBranch={(id, origin) => {
              if (id === mainChatId) {
                stack.backToMain(true);
                return;
              }
              const existing = [...stack.all, ...stack.closed].find(
                (item) =>
                  item.conversationId === id ||
                  (item.conversationId === undefined &&
                    item.identities.includes(`chat:${id}`)),
              );
              if (
                existing &&
                !columns.some((item) => item.key === existing.key)
              ) {
                stack.switchToPath(existing.key);
                return;
              }
              if (column.kind === "wiki") {
                open(
                  [`chat:${id}`],
                  {
                    kind: "wiki",
                    request: {
                      ...column.request,
                      chatId: id,
                      quote: undefined,
                    },
                    openedFromChatId: originChatIdOf(column.key),
                  },
                  column.key,
                  { origin },
                );
              } else openBranch({ kind: "branch", id }, column.key, origin);
            }}
            quoteNotice={
              quoteFocus?.missed === true && quoteFocus.columnKey === column.key
                ? {
                    onOpenSource:
                      quoteFocus.parentId === null ||
                      props.onSelectBranch === undefined
                        ? undefined
                        : () => {
                            const { parentId } = quoteFocus;
                            setQuoteFocus({ ...quoteFocus, missed: false });
                            if (parentId !== null) {
                              props.onSelectBranch?.(parentId);
                            }
                          },
                    onDismiss: () => setQuoteFocus(undefined),
                  }
                : undefined
            }
            onClose={() => closeColumn(column.key)}
            onActivity={onActivity}
            onOpenWikiPane={(taskId, pageId, origin) =>
              openWikiPane(taskId, pageId, column.key, {
                transient: true,
                source:
                  origin !== undefined
                    ? { columnKey: column.key, ...origin }
                    : sideChats[column.key] !== undefined
                      ? {
                          columnKey: column.key,
                          chatId: sideChats[column.key] as string,
                        }
                      : undefined,
              })
            }
            {...(onOpenWikiPage === undefined
              ? {}
              : {
                  onOpenWikiPage: (taskId, pageId) => {
                    const chatId =
                      sideChats[column.key] ?? column.conversationId;
                    void props.api.wiki
                      .get({ id: pageId })
                      .then((page) =>
                        onOpenWikiPage(
                          taskId,
                          pageId,
                          chatId === undefined ? undefined : { chatId },
                          page.wikiKind === "environment",
                        ),
                      );
                  },
                })}
            {...(props.onWikiPageCreated === undefined
              ? {}
              : { onWikiPageCreated: props.onWikiPageCreated })}
          />
        );
    }
  };

  const [graphCurrent, setGraphCurrent] = useState<string>(() =>
    conversationNode(mainChatId),
  );
  const [hoveredGraphKey, setHoveredGraphKey] = useState<string>();
  const leaveTimer = useRef<number | undefined>(undefined);
  const pointerGraphKey = useRef<string | undefined>(undefined);
  const dismissedGraphKey = useRef<string | undefined>(undefined);
  const keepPreview = useCallback(() => {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
  }, []);
  useEffect(() => keepPreview, [keepPreview]);
  const closePreview = useCallback(() => {
    keepPreview();
    // Esc のとき同じノード上にマウスが残っても再表示しない。
    dismissedGraphKey.current = pointerGraphKey.current;
    setHoveredGraphKey(undefined);
  }, [keepPreview]);
  const leavePreview = () => {
    keepPreview();
    // ペイン間の余白を横切る間はプレビューを残す（#969）。
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = undefined;
      setHoveredGraphKey(undefined);
    }, 300);
  };
  const hoverGraphNode = (key?: string) => {
    pointerGraphKey.current = key;
    if (key === undefined) {
      dismissedGraphKey.current = undefined;
      leavePreview();
    } else {
      keepPreview();
      if (dismissedGraphKey.current === key) return;
      dismissedGraphKey.current = undefined;
      setHoveredGraphKey(key);
    }
  };
  const [previewCacheEpoch, setPreviewCacheEpoch] = useState(0);
  const pendingGraphCurrentRef = useRef<string | undefined>(undefined);
  const [showForkPoints, setShowForkPoints] = useState(() => {
    try {
      return localStorage.getItem(SHOW_FORK_POINTS_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const [addingNote, setAddingNote] = useState(false);
  const [savingNote, setSavingNote] = useState(false);
  const [showTaskThreads, setShowTaskThreads] = useState(true);
  const [showArchived, setShowArchived] = useState(false);
  const [showGraphFilters, setShowGraphFilters] = useState(false);
  const graphFiltersId = useId();
  const [forkPoints, setForkPoints] = useState<GroupForkPoint[]>([]);
  const openGraph = useCallback(
    (currentKey: string) => {
      setGraphCurrent(currentKey);
      onGraphOpenChange?.(true);
    },
    [onGraphOpenChange],
  );
  const closeGraph = useCallback(() => {
    closePreview();
    setShowGraphFilters(false);
    onGraphOpenChange?.(false);
  }, [closePreview, onGraphOpenChange]);
  useEffect(() => {
    if (!graphOpen) {
      closePreview();
      pointerGraphKey.current = undefined;
      dismissedGraphKey.current = undefined;
      setShowGraphFilters(false);
      setPreviewCacheEpoch((epoch) => epoch + 1);
    }
  }, [graphOpen, closePreview]);
  useEffect(() => {
    if (pendingGraphCurrentRef.current !== undefined) {
      setGraphCurrent(pendingGraphCurrentRef.current);
      pendingGraphCurrentRef.current = undefined;
      return;
    }
    setGraphCurrent(conversationNode(mainChatId));
  }, [mainChatId]);
  const graphTarget = graphRequests.target;
  useEffect(() => {
    if (!activeWorkspace || loading || graphTarget?.chatId !== mainChatId)
      return;
    const key = graphTarget.columnKey;
    if (
      stack.all.some((node) => node.key === key) ||
      stack.closed.some((node) => node.key === key)
    ) {
      const popup = detached?.get(key);
      if (popup) popup.focus();
      else stack.switchToPath(key);
      activeColumnRef.current = key;
      setGraphCurrent(key);
    }
    setGraphRequests((current) =>
      current.target?.nonce === graphTarget.nonce ? {} : current,
    );
  }, [
    activeWorkspace,
    loading,
    graphTarget,
    mainChatId,
    detached,
    stack.all,
    stack.closed,
    stack.switchToPath,
    setGraphRequests,
  ]);
  const handledGraphRequest = useRef(graphOpenRequest ?? 0);
  useEffect(() => {
    if (
      graphOpenRequest === undefined ||
      graphOpenRequest === handledGraphRequest.current
    ) {
      return;
    }
    handledGraphRequest.current = graphOpenRequest;
    const active = activeColumnRef.current;
    const activeInGraph =
      active !== MAIN_COLUMN &&
      stack.fullGraph.some(({ node, onPath }) => node.key === active && onPath);
    openGraph(activeInGraph ? active : conversationNode(mainChatId));
  }, [graphOpenRequest, mainChatId, openGraph, stack.fullGraph]);

  const graphThreads = useMemo(
    () =>
      graphOpen && showTaskThreads && liveChat.taskId !== null
        ? taskGroups.filter(
            (group) =>
              group.primary.taskId === liveChat.taskId &&
              (group.groupId === liveChat.groupId ||
                showArchived ||
                group.branches.every((chat) => chat.archivedAt === null)),
          )
        : [],
    [
      graphOpen,
      showTaskThreads,
      showArchived,
      liveChat.taskId,
      liveChat.groupId,
      taskGroups,
    ],
  );
  const branchCount = props.branches?.length ?? 0;
  useEffect(() => {
    if (!graphOpen) return;
    const ids = branchCount > 1 ? [mainChatId] : [];
    for (const group of graphThreads) {
      if (group.groupId !== liveChat.groupId && group.branches.length > 1)
        ids.push(group.primary.id);
    }
    let cancelled = false;
    void Promise.all(
      ids.map((id) => props.api.chats.groupForkPoints({ id }).catch(() => [])),
    ).then((results) => {
      if (!cancelled) setForkPoints(results.flat());
    });
    return () => {
      cancelled = true;
    };
  }, [
    graphOpen,
    mainChatId,
    branchCount,
    props.api,
    graphThreads,
    liveChat.groupId,
  ]);

  useThreadPathVersions(graphThreads);
  const activeEntries = threadPathColumns({
    groupId,
    fullGraph: stack.fullGraph,
    closed: stack.closed,
    labels: pathLabels,
    wikiQuotes,
    detached: new Set(detached?.keys() ?? []),
  });
  const inactiveEntries = new Map(
    graphThreads
      .filter((group) => group.groupId !== groupId)
      .map((group) => [group.groupId, readThreadPathColumns(group)]),
  );
  const graphColumns = activeEntries.map((entry) => entry.column);
  const [delegations, setDelegations] = useState<Delegation[]>([]);
  const selectedGraph = buildConversationGraph({
    delegations,
    detachedMain: mainDetached,
    chats: props.branches ?? [liveChat],
    currentChat: liveChat,
    columns: graphColumns,
    points: forkPoints,
    showForkPoints,
    showArchived,
  });
  // 選択したスレッドの木も一覧の元の位置に置く。読み込み中などで一覧に無ければ補う。
  const trees = graphThreads.map((group) =>
    group.groupId === liveChat.groupId
      ? selectedGraph
      : rememberedThreadGraph(
          group,
          inactiveEntries.get(group.groupId) ?? [],
          forkPoints,
          {
            showForkPoints,
            showArchived,
          },
        ),
  );
  if (!trees.includes(selectedGraph)) trees.unshift(selectedGraph);
  const [first = selectedGraph, ...rest] = trees;
  const originGroups = graphThreads.some(
    (group) => group.groupId === liveChat.groupId,
  )
    ? graphThreads
    : [
        {
          groupId: liveChat.groupId,
          primary: liveChat,
          branches: props.branches ?? [liveChat],
          status: liveChat.status,
        },
        ...graphThreads,
      ];
  const questionOrigins = useNoteQuestionOrigins(
    props.api,
    originGroups,
    graphOpen,
    wikiRevision,
  );
  const conversationGraph = {
    ...attachNoteQuestionRoots({
      root: first.root,
      items: [
        ...first.items,
        ...rest.flatMap((tree) => [tree.root, ...tree.items]),
      ],
      targets: new Map(trees.flatMap((tree) => [...tree.targets])),
      origins: questionOrigins,
      activeChatRoot: selectedGraph.root.key,
      representedChats: new Map(
        activeEntries
          .filter(
            (entry) =>
              entry.column.kind === "side-chat" &&
              entry.column.onPath &&
              entry.column.chatId !== undefined,
          )
          .map((entry) => [
            conversationNode(entry.column.chatId as string),
            selectedGraph.columnNodes.get(entry.column.key) ?? entry.column.key,
          ]),
      ),
    }),
    columnNodes: selectedGraph.columnNodes,
  };
  const graphItemByKey = new Map([
    [conversationGraph.root.key, conversationGraph.root],
    ...conversationGraph.items.map((item) => [item.key, item] as const),
  ]);
  const columnEntryByKey = new Map(
    [...activeEntries, ...[...inactiveEntries.values()].flat()].map((entry) => [
      entry.node.key,
      entry,
    ]),
  );
  const previewTarget: GraphPreviewTarget | undefined = (() => {
    if (!graphOpen || hoveredGraphKey === undefined) return undefined;
    const item = graphItemByKey.get(hoveredGraphKey);
    const destination = conversationGraph.targets.get(hoveredGraphKey);
    if (item === undefined || destination === undefined || item.disabled) {
      return undefined;
    }
    switch (destination.kind) {
      case "note":
        return {
          kind: "wiki",
          key: hoveredGraphKey,
          label: item.label,
          pageId: destination.pageId,
        };
      case "conversation":
        // 複数カラムではメインの会話も画面外にある場合がある（#895）。
        if (destination.chatId === mainChatId && columns.length === 0)
          return undefined;
        return {
          kind:
            item.kind === "delegation" || item.kind === "question"
              ? item.kind
              : item.kind === "root"
                ? "root"
                : "branch",
          key: hoveredGraphKey,
          label: item.label,
          chatId: destination.chatId,
        };
      case "fork":
        return {
          kind: "fork",
          key: hoveredGraphKey,
          label: item.label,
          chatId: destination.chatId,
          messageId: destination.messageId,
        };
      case "column": {
        const entry = columnEntryByKey.get(destination.columnKey);
        return entry === undefined
          ? undefined
          : { ...entry.preview, key: hoveredGraphKey, label: item.label };
      }
    }
  })();

  const graphFilterCustomized =
    showArchived ||
    !showForkPoints ||
    (liveChat.taskId !== null && !showTaskThreads);
  const selectGraphNode = (key: string) => {
    closePreview();
    const destination = conversationGraph.targets.get(key);
    if (destination === undefined) return;
    if (destination.kind === "column" && detached?.has(destination.columnKey)) {
      detached.get(destination.columnKey)?.focus();
      setGraphCurrent(destination.columnKey);
      return;
    }
    if (
      destination.kind === "conversation" &&
      destination.chatId === mainChatId &&
      mainDetached
    ) {
      detached?.get(MAIN_COLUMN)?.focus();
      setGraphCurrent(key);
      return;
    }
    switch (destination.kind) {
      case "note":
        // Wiki を持たない環境のタスク限定ノートは、従来どおり右側のペインで開く。
        if (
          onOpenWikiPage === undefined ||
          (task?.wikiId === null && !destination.environmentWiki)
        ) {
          openWikiPane(destination.taskId, destination.pageId, MAIN_COLUMN, {
            source: { columnKey: MAIN_COLUMN, chatId: mainChatId },
            fromDetails: true,
          });
        } else {
          onOpenWikiPage(
            destination.taskId,
            destination.pageId,
            undefined,
            destination.environmentWiki,
          );
        }
        return;
      case "conversation":
        if (
          isNarrow() &&
          (props.branches ?? [liveChat]).some(
            (chat) => chat.id === destination.chatId,
          )
        )
          stack.backToMain();
        activeColumnRef.current = MAIN_COLUMN;
        setGraphCurrent(key);
        if (destination.chatId !== mainChatId) {
          pendingGraphCurrentRef.current = key;
          props.onSelectBranch?.(destination.chatId);
        }
        return;
      case "fork":
        if (
          isNarrow() &&
          (props.branches ?? [liveChat]).some(
            (chat) => chat.id === destination.chatId,
          )
        )
          stack.backToMain();
        activeColumnRef.current = MAIN_COLUMN;
        setGraphCurrent(key);
        if (destination.chatId !== mainChatId) {
          pendingGraphCurrentRef.current = key;
        }
        onFocusMessage?.(destination.chatId, destination.messageId);
        return;
      case "column": {
        const entry = columnEntryByKey.get(destination.columnKey);
        if (entry !== undefined && entry.groupId !== groupId) {
          if (props.onSelectBranch === undefined) return;
          requestThreadPath(
            entry.groupId,
            destination.chatId,
            destination.columnKey,
          );
          props.onSelectBranch(destination.chatId);
          return;
        }
        setGraphCurrent(destination.columnKey);
        if (destination.chatId !== mainChatId) {
          pendingGraphCurrentRef.current = destination.columnKey;
          pendingColumnTargetRef.current = destination.columnKey;
          props.onSelectBranch?.(destination.chatId);
        } else {
          activeColumnRef.current = destination.columnKey;
        }
        stack.switchToPath(destination.columnKey);
        return;
      }
    }
  };

  return (
    <>
      <div className="relative isolate flex min-h-0 min-w-0 flex-1">
        <ColumnStack
          mainChatPopout
          mainWindowTitle={
            liveChat.branchTitle || liveChat.title || "メインのチャット"
          }
          reveal={stack.reveal}
          highlight={stack.highlight}
          onColumnActivate={(key) => {
            activeColumnRef.current = key;
            if (graphOpen) {
              setGraphCurrent(
                key === MAIN_COLUMN ? conversationNode(mainChatId) : key,
              );
            }
          }}
          main={
            <section
              ref={main}
              aria-label="メインのチャット"
              className="relative flex min-h-0 min-w-0 flex-1 flex-col"
            >
              <div
                ref={setWindowHeader}
                className="flex items-center justify-end gap-1 px-2 empty:hidden"
              />
              {loading ? (
                <p role="status" className="m-auto text-muted-foreground">
                  読み込み中…
                </p>
              ) : (
                <ChatView
                  key={props.chat.id}
                  {...props}
                  onDelegations={setDelegations}
                  headerSlot={
                    mainDetached
                      ? windowHeader
                      : activeWorkspace
                        ? props.headerSlot
                        : null
                  }
                  onOpenChat={onOpenChat}
                  noteAskRequest={activeMainNoteAsk}
                  {...(onOpenWikiPage === undefined
                    ? {}
                    : {
                        onOpenWikiPage: (taskId, pageId) =>
                          onOpenWikiPage(taskId, pageId, {
                            chatId: props.chat.id,
                          }),
                      })}
                  task={task}
                  taskWikiId={task?.wikiId}
                  onActivity={onActivity}
                  onOpenGraph={() => openGraph(conversationNode(liveChat.id))}
                  onAskSelection={(quote, settings) =>
                    openQuotedBranch(
                      props.chat.id,
                      quote.sourceMessageId,
                      quote,
                      settings,
                      MAIN_COLUMN,
                    )
                  }
                  onOpenSideBranch={(id, origin) =>
                    openBranch({ kind: "branch", id }, MAIN_COLUMN, origin)
                  }
                  sideQuoteOrigins={quoteOriginsFor(MAIN_COLUMN)}
                  onOpenWikiPane={(taskId, pageId, origin) =>
                    openWikiPane(taskId, pageId, MAIN_COLUMN, {
                      transient: true,
                      source:
                        origin !== undefined
                          ? { columnKey: MAIN_COLUMN, ...origin }
                          : { columnKey: MAIN_COLUMN, chatId: props.chat.id },
                    })
                  }
                  showRateLimit
                  relatedLinkPatterns={relatedLinkPatterns}
                  wikiRevision={wikiRevision}
                  onOpenTask={onOpenTask}
                  onOpenDetailsWikiPage={(taskId, pageId) =>
                    openWikiPane(taskId, pageId, MAIN_COLUMN, {
                      source: { columnKey: MAIN_COLUMN, chatId: liveChat.id },
                      fromDetails: true,
                    })
                  }
                  quoteFocus={
                    quoteFocus?.targetKey === MAIN_COLUMN && !quoteFocus.missed
                      ? quoteFocus
                      : undefined
                  }
                  onQuoteFocusResult={onQuoteFocusResult}
                />
              )}
            </section>
          }
          columns={stack.all.map((column) => {
            const position = columns.findIndex(
              (item) => item.key === column.key,
            );
            const siblings = stack.siblingsOf(column.key);
            return {
              key: column.key,
              node: renderColumn(column),
              windowTitle: labelOf(column),
              sideChatPopout: column.kind !== "page",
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
                        onOpen: () => openGraph(column.key),
                      },
                    }
                  : undefined,
            };
          })}
        />
        {previewTarget !== undefined && (
          <GraphPreviewOverlay
            api={props.api}
            target={previewTarget}
            onEnter={keepPreview}
            onLeave={leavePreview}
            onSelect={selectGraphNode}
            onClose={closePreview}
            clearCacheSignal={previewCacheEpoch}
          />
        )}
      </div>
      {activeWorkspace &&
        graphOpen &&
        graphSlot !== null &&
        createPortal(
          <section
            aria-label="分岐・経路グラフ"
            data-sidebar-path-graph
            className="flex min-h-0 flex-1 flex-col"
          >
            <header className="flex shrink-0 items-center gap-1 border-b px-2 py-2">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                <h2 className="truncate font-medium text-sm">
                  分岐・経路グラフ
                </h2>
                <HelpTooltip label="分岐・経路グラフ">
                  会話の分岐をスレッドごとに表示します。今開いているスレッドにはサイドカラムの経路も表示します。項目にポインターを合わせるとメインパネルにプレビューを表示し、クリックするとその会話・分岐元の回答・カラムへ移動します。強調された線は表示中の経路、破線は直近で閉じたノートやサイドチャット（最大5件）です。
                </HelpTooltip>
              </div>
              <Button
                type="button"
                variant={showGraphFilters ? "secondary" : "ghost"}
                size="icon"
                className="relative size-8 shrink-0"
                aria-label="表示フィルタ"
                title="表示フィルタ"
                aria-expanded={showGraphFilters}
                aria-controls={showGraphFilters ? graphFiltersId : undefined}
                onClick={() => setShowGraphFilters((open) => !open)}
              >
                <Filter className="size-4" aria-hidden />
                {graphFilterCustomized && (
                  <span
                    aria-hidden
                    className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-primary"
                  />
                )}
              </Button>
            </header>
            {showGraphFilters && (
              <div
                id={graphFiltersId}
                className="flex shrink-0 flex-col gap-2 border-b bg-muted/30 px-3 py-2.5"
              >
                {liveChat.taskId !== null && (
                  <label className="flex w-fit items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={showTaskThreads}
                      onChange={(event) =>
                        setShowTaskThreads(event.currentTarget.checked)
                      }
                    />
                    タスクの全スレッドを表示
                  </label>
                )}
                <label className="flex w-fit items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={showForkPoints}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setShowForkPoints(checked);
                      try {
                        localStorage.setItem(
                          SHOW_FORK_POINTS_KEY,
                          checked ? "1" : "0",
                        );
                      } catch {
                        // 保存できない環境でも開いているグラフは切り替えられる。
                      }
                    }}
                  />
                  分岐点を表示
                </label>
                <label className="flex w-fit items-center gap-2 text-xs">
                  <input
                    type="checkbox"
                    checked={showArchived}
                    onChange={(event) =>
                      setShowArchived(event.currentTarget.checked)
                    }
                  />
                  アーカイブ済みのスレッドと分岐も表示する
                </label>
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-auto p-2">
              <PathGraph
                root={conversationGraph.root}
                items={conversationGraph.items}
                current={
                  conversationGraph.columnNodes.get(graphCurrent) ??
                  graphCurrent
                }
                listLabel="経路のグラフ"
                onSelect={selectGraphNode}
                onArchive={async (target, archived) => {
                  closePreview();
                  if (target.kind === "thread")
                    await onArchiveThread(target.id, archived);
                  else await props.onArchiveBranch?.(target.id, archived);
                }}
                onDismissNote={(key) => {
                  closePreview();
                  const entry = columnEntryByKey.get(key);
                  if (entry !== undefined && entry.groupId !== groupId)
                    dismissRememberedThreadColumn(entry.groupId, key);
                  else stack.dismissClosed(key);
                }}
                onHoverNode={hoverGraphNode}
                onLeaveGraph={() => hoverGraphNode()}
              />
              {showTaskThreads && liveChat.taskId !== null && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="mt-2 w-full"
                  onClick={() => {
                    if (liveChat.taskId === null) return;
                    closeGraph();
                    onAddTaskThread(liveChat.taskId);
                  }}
                >
                  <Plus className="size-4" aria-hidden />
                  スレッドを追加
                </Button>
              )}
              <Dialog
                open={addingNote}
                onOpenChange={(open) => {
                  if (!savingNote) setAddingNote(open);
                }}
                title={
                  liveChat.taskId === null
                    ? "スレッド限定ノートを追加"
                    : "タスク限定ノートを追加"
                }
                className="sm:max-w-2xl"
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="mt-2 w-full"
                  >
                    <FilePlus className="size-4" aria-hidden />
                    ノートを追加
                  </Button>
                }
              >
                <NewNoteForm
                  saving={savingNote}
                  onCancel={() => setAddingNote(false)}
                  onSave={async (draft) => {
                    setSavingNote(true);
                    try {
                      const page = await props.api.wiki.createScoped({
                        chatId: mainChatId,
                        ...draft,
                      });
                      setAddingNote(false);
                      openWikiPane(liveChat.taskId, page.id, MAIN_COLUMN);
                      setWikiRevision((v) => v + 1);
                      if (liveChat.taskId !== null)
                        props.onWikiPageCreated?.(liveChat.taskId);
                    } finally {
                      setSavingNote(false);
                    }
                  }}
                />
              </Dialog>
            </div>
          </section>,
          graphSlot,
        )}
    </>
  );
};
