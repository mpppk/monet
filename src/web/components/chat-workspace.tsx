import { X } from "lucide-react";
import {
  type ComponentProps,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type ChatDefaults,
  resolveChatDefaults,
} from "../../chat/chat-defaults.ts";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type {
  AnswerQuote,
  NoteRefData,
  WikiPageQuote,
} from "../../chat/quote.ts";
import type { AgentId } from "../../db/schema.ts";
import type { ChatDto, TaskDto } from "../../router.ts";
import { ChatDefaultsContext } from "../lib/chat-defaults.ts";
import type { SendSettings } from "../lib/chat-transport.ts";
import { type ColumnOrigin, originColorOf } from "../lib/column-origin.ts";
import { MAIN_COLUMN, useColumns } from "../lib/columns.ts";
import { quoteDraftKey, wikiDraftKey } from "../lib/composer-drafts.ts";
import { markComposing } from "../lib/composer-open.ts";
import {
  type BranchGraphPoint,
  type ConversationGraphColumn,
  conversationGraph,
  conversationNode,
} from "../lib/conversation-graph.ts";
import { branchLabel } from "../lib/groups.ts";
import { type ImageAttachment, imageFileParts } from "../lib/image.ts";
import { requestNotificationPermission } from "../lib/notify.ts";
import { useSlashCommands } from "../lib/slash-commands.ts";
import {
  ChatView,
  type ChatViewProps,
  type NoteAskRequest,
  NoteRefBlock,
  QuoteBlock,
  type WikiPaneOpenSource,
} from "./chat-view.tsx";
import { ColumnStack } from "./column-stack.tsx";
import { Composer } from "./composer.tsx";
import { ModelPicker } from "./model-picker.tsx";
import { PathGraphDialog } from "./path-graph.tsx";
import { SessionDetails } from "./session-details.tsx";
import { Button } from "./ui/button.tsx";
import { WikiPane } from "./wiki-pane.tsx";

type SideDraft = {
  parentId: string;
  /** 分岐点の回答。回答の引用なら引用元の回答、ノートの引用（#556）なら会話の最後の回答。 */
  messageId: string;
  /** 回答の一部か、スレッド限定ノートの本文の一部（#556）。 */
  quote: AnswerQuote | WikiPageQuote;
  settings: SendSettings;
};
type BranchRequest = { kind: "branch"; id: string; draft?: SideDraft };
/** Wiki ページにひも付く会話。quote があれば、次の質問に添える。 */
export type WikiRequest = {
  kind: "wiki";
  taskId: string;
  environmentWiki?: boolean | undefined;
  pageId: string;
  title?: string | undefined;
  quote?: WikiPageQuote | undefined;
};
type SideConversation = { chat: ChatDto; messages: ChatUIMessage[] };
/** 分岐した会話、または Wiki ページにひも付く会話をサイドで開く。 */
export const SideChat = ({
  request,
  onClose,
  api,
  models,
  onConversation,
  composerFocusRequest,
  noteAskRequest,
  quoteNotice,
  defaultAgent,
  defaultCwd,
  defaultTaskId,
  taskContextFor,
  liveConversation,
  onChatChange,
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
  | "taskWikiId"
> & {
  request: BranchRequest | WikiRequest;
  onClose: () => void;
  composerFocusRequest?: number | undefined;
  /** ノートから「元のチャットに追加」「元のチャットから分岐」を選んだときの指示（#557）。 */
  noteAskRequest?: NoteAskRequest | undefined;
  /** 最初の質問を送る前のスラッシュコマンド補完に使う（#404）。 */
  defaultAgent?: AgentId | undefined;
  defaultCwd?: string | undefined;
  defaultTaskId?: string | null | undefined;
  liveConversation?: ChatDto | undefined;
  taskContextFor?:
    | ((
        chat: ChatDto,
      ) => Pick<
        ChatViewProps,
        "task" | "environment" | "onEditEnvironment" | "onEditTaskSettings"
      >)
    | undefined;
  /** 開いている会話が変わったとき（閉じたときは undefined。#234）。 */
  onConversation?: ((chatId: string | undefined) => void) | undefined;
  /**
   * 引用元を示そうとしたが、メインで開いている会話に引用元が無かったとき（#239）。
   * onOpenSource があれば、引用元の会話をメインで開ける。
   */
  quoteNotice?:
    | { onOpenSource: (() => void) | undefined; onDismiss: () => void }
    | undefined;
}) => {
  const wiki = request.kind === "wiki" ? request : undefined;
  const taskId = wiki?.taskId;
  const pageId = wiki?.pageId;
  const draftSlashCommands = useSlashCommands(api, {
    agent: wiki !== undefined ? "claude-code" : (defaultAgent ?? "claude-code"),
    cwd: defaultCwd,
    taskId: wiki?.environmentWiki ? null : (taskId ?? defaultTaskId),
  });
  // Wiki ページの本文から選んだ引用。開いたまま別の部分を選んだら差し替える
  const requestedQuote = wiki?.quote;
  const [wikiQuote, setWikiQuote] = useState(requestedQuote);
  useEffect(() => setWikiQuote(requestedQuote), [requestedQuote]);
  useEffect(() => {
    if (composerFocusRequest !== undefined) setWikiQuote(undefined);
  }, [composerFocusRequest]);
  const draft = request.kind === "branch" ? request.draft : undefined;
  const branchId = request.kind === "branch" ? request.id : undefined;
  const [submittedId, setSubmittedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [conversation, setConversation] = useState<
    SideConversation | null | undefined
  >(draft === undefined ? undefined : null);
  const [error, setError] = useState<string>();
  // Wiki ページについての最初の質問は、最後に選んだモデルと effort で送る（#164）
  const chatDefaults = useContext(ChatDefaultsContext);
  const [pickedSettings, setPickedSettings] = useState<ChatDefaults>();
  const firstSettings =
    pickedSettings ?? resolveChatDefaults(chatDefaults.defaults, models);
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus();
  }, []);
  /** 会話の操作（分岐のマージ。#481）を出すヘッダーの場所。 */
  const [actionsSlot, setActionsSlot] = useState<HTMLDivElement | null>(null);
  // 引用を添えたら、続けて質問を書けるよう入力欄に移る（回答の選択範囲からの質問も。#220）。
  // 会話があれば ChatView が移すので、ここでは最初の質問の入力欄（会話が無いと分かってから出る）だけを扱う
  const composingFirst = conversation === null;
  const quoted = wikiQuote !== undefined || draft !== undefined;
  useEffect(() => {
    if ((!quoted && composerFocusRequest === undefined) || !composingFirst)
      return;
    panel.current
      ?.querySelector<HTMLTextAreaElement>("textarea:not([disabled])")
      ?.focus();
  }, [quoted, composingFirst, composerFocusRequest]);

  const chatId = submittedId ?? (draft === undefined ? branchId : undefined);
  const loadConversation = useCallback(async () => {
    setError(undefined);
    try {
      const result =
        chatId !== undefined
          ? await api.chats.get({ id: chatId })
          : taskId !== undefined && pageId !== undefined
            ? await api.wiki.chat({ taskId, pageId })
            : null;
      setConversation(
        result === null
          ? null
          : {
              chat: result.chat,
              messages: result.messages as ChatUIMessage[],
            },
      );
    } catch {
      setError("サイドチャットを読み込めませんでした。");
    }
  }, [api, chatId, pageId, taskId]);

  useEffect(() => {
    if (chatId !== undefined || pageId !== undefined) void loadConversation();
  }, [chatId, pageId, loadConversation]);

  // 開いている会話を伝える（新しい回答の印を外す。#234）
  const conversationId = conversation?.chat.id;
  useEffect(() => {
    onConversation?.(conversationId);
  }, [conversationId, onConversation]);
  useEffect(() => () => onConversation?.(undefined), [onConversation]);

  const submit = async (text: string, images: ImageAttachment[]) => {
    if (creating) return false;
    requestNotificationPermission();
    setCreating(true);
    setError(undefined);
    try {
      const message = {
        id: crypto.randomUUID(),
        role: "user" as const,
        parts: [
          ...(wiki === undefined || wikiQuote === undefined
            ? []
            : [{ type: "data-quote" as const, data: wikiQuote }]),
          ...imageFileParts(images),
          ...(text === "" ? [] : [{ type: "text" as const, text }]),
        ],
      };
      const result =
        wiki !== undefined
          ? await api.wiki.ask({
              taskId: wiki.taskId,
              environmentWiki: wiki.environmentWiki,
              pageId: wiki.pageId,
              message,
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
                    { type: "data-quote", data: draft.quote },
                    ...message.parts,
                  ],
                },
                ...draft.settings,
                selectBranch: false,
              })
            : undefined;
      if (result === undefined) return false;
      // 質問した先の会話でも、続けて書けるよう入力欄を開いておく（#272）
      markComposing(result.chatId);
      setWikiQuote(undefined);
      setConversation(undefined);
      setSubmittedId(result.chatId);
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "質問を送信できませんでした。",
      );
      return false;
    } finally {
      setCreating(false);
    }
    callbacks.onActivity?.();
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
          {...(liveConversation?.id === conversation.chat.id
            ? { branches: [liveConversation] }
            : {})}
          // 回答から分岐して質問したら（#222）、このサイドチャットで新しい会話を開く
          onSelectBranch={setSubmittedId}
          initialMessages={conversation.messages}
          models={models}
          environmentWiki={wiki?.environmentWiki}
          headerSlot={actionsSlot}
          side
          onChatChange={onChatChange}
          composerFocusRequest={composerFocusRequest}
          noteAskRequest={noteAskRequest}
          {...(wiki !== undefined && title !== undefined
            ? { fixedNoteRef: { pageId: wiki.pageId, title } }
            : {})}
          {...taskContextFor?.(conversation.chat)}
          {...(wiki === undefined
            ? {}
            : {
                pendingQuote: wikiQuote,
                onClearQuote: () => setWikiQuote(undefined),
              })}
          {...callbacks}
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
            {draft !== undefined && <QuoteBlock text={draft.quote.text} />}
            {wiki !== undefined && wikiQuote !== undefined && (
              <div className="flex items-start gap-1">
                <QuoteBlock text={wikiQuote.text} />
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0"
                  aria-label="引用を外す"
                  onClick={() => setWikiQuote(undefined)}
                >
                  <X className="size-3.5" aria-hidden />
                </Button>
              </div>
            )}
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
            <Composer
              busy={false}
              pending={creating}
              messageLabel="サイドチャットのメッセージ"
              slashCommands={draftSlashCommands}
              // 会話を作る前の書きかけも、同じ引用・ノートに戻ったら出す（#490）
              draftKey={
                wiki !== undefined
                  ? wikiDraftKey(wiki.pageId)
                  : draft !== undefined
                    ? quoteDraftKey(draft.messageId, draft.quote.text)
                    : undefined
              }
              {...(wiki === undefined
                ? {}
                : {
                    toolbar: (
                      <ModelPicker
                        models={models}
                        model={firstSettings.model}
                        effort={firstSettings.effort}
                        onChange={(next) => {
                          setPickedSettings(next);
                          chatDefaults.choose(next);
                        }}
                      />
                    ),
                  })}
              onSubmit={submit}
            />
          </div>
        </>
      )}
    </aside>
  );
};

/** メインの右に開くカラム（#248）。 */
type WorkspaceColumn =
  | { kind: "branch"; request: BranchRequest }
  | { kind: "wiki"; request: WikiRequest }
  | {
      kind: "page";
      taskId: string | null;
      pageId: string;
      /** 閉じたときにフォーカスを戻す要素（開いた用語やリンク）。 */
      returnFocus: HTMLElement | null;
    }
  | { kind: "details" };

/** 狭い画面（メインとカラムを 1 列ずつ表示する）か。 */
const isNarrow = () => window.matchMedia("(max-width: 1023.98px)").matches;

/** ノートを開いた元の会話と回答（カラムの情報付き。#557）。 */
type NoteSource = WikiPaneOpenSource & {
  columnKey: string;
};

/**
 * メインの会話と、その右に開くカラム（サイドチャット・Wiki ノート・セッション詳細。#248）。
 * どのカラムから開いても右端に足し、すでに開いている会話（分岐ごと）・ノートなら、
 * そのカラムまでスクロールして見出しを強調する。カラムは個別に閉じられる。
 */
export const ChatWorkspace = ({
  loading,
  onOpenChat,
  onOpenWikiPage,
  onSideChatsChange,
  task,
  onOpenTask,
  relatedLinkPatterns,
  chatById,
  graphRequest,
  onOpenBranchPoint,
  ...props
}: Omit<ChatViewProps, "onOpenWikiPage"> & {
  /** カラムで開いている会話が変わったとき（新しい回答の印を外すのに使う。#234）。 */
  onSideChatsChange?: ((chatIds: string[]) => void) | undefined;
  loading: boolean;
  graphRequest?: number | undefined;
  onOpenBranchPoint?: ((chatId: string, messageId: string) => void) | undefined;
  /** 別のスレッドの会話を開く（Wiki ページの「元の回答を開く」）。 */
  onOpenChat?: (chatId: string) => void;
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
}) => {
  const mainChatId = props.chat.id;
  const stack = useColumns<WorkspaceColumn & { openedFromChatId: string }>([
    `chat:${mainChatId}`,
  ]);
  const {
    columns,
    open: openColumn,
    close,
    closeWhere,
    hidePathAt,
    addIdentity,
    switchToPath,
  } = stack;
  const currentMain = useRef(mainChatId);
  currentMain.current = mainChatId;
  const open = useCallback(
    (
      identities: readonly string[],
      value: WorkspaceColumn,
      from: string,
      options?: Parameters<typeof openColumn>[3],
    ) =>
      openColumn(
        identities,
        { ...value, openedFromChatId: currentMain.current },
        from,
        options,
      ),
    [openColumn],
  );
  const graphNavigation = useRef<string | undefined>(undefined);
  const duplicateColumn = columns.find((column) =>
    column.identities.includes(`chat:${mainChatId}`),
  )?.key;
  // グラフからメインへ移した会話のカラムは隠し、元の会話からの経路をグラフに残す。
  // ふだんの会話切り替えでは、メインと同じ会話を開いていたカラムを閉じる。
  useEffect(() => {
    if (loading) return;
    if (graphNavigation.current === mainChatId) {
      if (duplicateColumn !== undefined) hidePathAt(duplicateColumn);
      return;
    }
    graphNavigation.current = undefined;
    closeWhere((column) => column.identities.includes(`chat:${mainChatId}`));
  }, [loading, mainChatId, duplicateColumn, closeWhere, hidePathAt]);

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
    open([`chat:${request.id}`], { kind: "branch", request }, from, { origin });
  const closeColumn = (key: string) => {
    const column = columns.find((item) => item.key === key);
    close(key);
    setQuoteFocus((current) =>
      current?.columnKey === key ? undefined : current,
    );
    if (column?.kind === "details") {
      requestAnimationFrame(() => {
        const toggle = main.current?.ownerDocument.querySelector<HTMLElement>(
          "[data-session-details-toggle]",
        );
        if (toggle?.isConnected) toggle.focus();
        else focusComposer();
      });
    } else {
      restoreFocus(column?.kind === "page" ? column.returnFocus : null);
    }
  };

  // カラムで開いている会話（新しい回答の印を外す。#234）
  const [sideChats, setSideChats] = useState<Record<string, string>>({});
  const onConversationOf = useCallback(
    (key: string) => (chatId: string | undefined) => {
      if (chatId !== undefined) addIdentity(key, `chat:${chatId}`);
      setSideChats((current) => {
        if (current[key] === chatId) return current;
        const { [key]: _, ...rest } = current;
        return chatId === undefined ? rest : { ...rest, [key]: chatId };
      });
    },
    [addIdentity],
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
  const sideChatKey = sideChatIds.join(",");
  // 会話の並びが変わったときだけ知らせる
  useEffect(() => {
    onSideChatsChange?.(sideChatKey === "" ? [] : sideChatKey.split(","));
  }, [sideChatKey, onSideChatsChange]);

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
  }>();
  const locateInMain = (
    quote: AnswerQuote,
    chat: ChatDto,
    columnKey: string,
  ) => {
    // 狭い画面では 1 列ずつ表示するので、メインまで戻ってから示す
    if (isNarrow()) stack.backToMain();
    setQuoteFocus({
      quote,
      chatId: chat.id,
      parentId: chat.parentId,
      nonce: Math.random(),
      missed: false,
      columnKey,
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
  const [pageSources, setPageSources] = useState<
    Readonly<Record<string, NoteSource | undefined>>
  >({});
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
      options?: { transient?: boolean; source?: NoteSource | undefined },
    ) => {
      const active = document.activeElement;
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
        },
        from,
        options,
      );
      if (options?.source !== undefined) {
        const nextSource = options.source;
        setPageSources((current) => ({ ...current, [key]: nextSource }));
      }
    },
    [open],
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
  ) => {
    const key = open(
      [`wikichat:${pageId}`],
      { kind: "wiki", request: { kind: "wiki", taskId, pageId, title, quote } },
      from,
    );
    if (quote === undefined) {
      setComposerFocus((current) => ({
        key,
        request: (current?.request ?? 0) + 1,
      }));
    }
  };

  /**
   * スレッド限定ノートの選択範囲から質問する（#556）。ノートはこのスレッドだけのものなので、
   * メインの会話の最後の回答から分岐して、引用を添えたサイドチャットを開く（質問の履歴もスレッドに残る）。
   */
  const askThreadNote = async (quote: WikiPageQuote, from: string) => {
    const parentId = props.chat.id;
    const loaded = await props.api.chats
      .get({ id: parentId })
      .catch(() => undefined);
    const answer = loaded?.messages.findLast(
      (message) => message.role === "assistant",
    );
    if (answer === undefined) return;
    openBranch(
      {
        kind: "branch",
        id: crypto.randomUUID(),
        draft: { parentId, messageId: answer.id, quote, settings: {} },
      },
      from,
    );
  };

  /** 経路の切り替えに出す、カラムの名前（#254）。 */
  const [pageTitles, setPageTitles] = useState<Record<string, string>>({});
  const labelOf = (column: (typeof stack.all)[number]): string => {
    switch (column.kind) {
      case "details":
        return "セッション詳細";
      case "page":
        return `ノート「${pageTitles[column.pageId] ?? "…"}」`;
      case "wiki":
        return `ノート「${column.request.title ?? "…"}」についての質問`;
      case "branch": {
        const chatId = sideChats[column.key] ?? column.request.id;
        const chat = props.branches?.find((branch) => branch.id === chatId);
        if (chat !== undefined) return `会話「${branchLabel(chat)}」`;
        return column.request.draft === undefined
          ? "サイドチャット"
          : `「${column.request.draft.quote.text.slice(0, 20)}」についての質問`;
      }
    }
  };
  const activeMainNoteAsk =
    mainNoteAsk !== undefined &&
    (props.noteAskRequest === undefined ||
      mainNoteAsk.nonce >= props.noteAskRequest.nonce)
      ? mainNoteAsk
      : props.noteAskRequest;
  // 会話で Claude が Wiki を編集したかもしれないので、送信・完了のたびに開いているノートを読み直す
  const [wikiRevision, setWikiRevision] = useState(0);
  const onActivity = () => {
    props.onActivity?.();
    setWikiRevision((revision) => revision + 1);
  };

  /**
   * メインから引用して開いたサイドチャットの、紫の破線の起点（#267）。メインのチャットが、
   * 破線をカラムと同じ色で強調する（選択範囲から開いて質問を送った後も、その破線を強調する）。
   */
  const sideQuoteOrigins = columns.flatMap((column, position) => {
    if (column.kind !== "branch" || column.parent !== MAIN_COLUMN) return [];
    const { origin } = column;
    if (origin?.kind === "sideQuote") {
      return [{ chatId: origin.chatId, color: originColorOf(position) }];
    }
    if (origin?.kind === "range" && column.request.draft !== undefined) {
      return [
        {
          chatId: sideChats[column.key] ?? column.request.id,
          color: originColorOf(position),
        },
      ];
    }
    return [];
  });
  const detailsKey = columns.find((column) => column.kind === "details")?.key;
  const liveChat =
    props.branches?.find((branch) => branch.id === props.chat.id) ?? props.chat;

  const [graphColumn, setGraphColumn] = useState<string>();
  const lastActiveColumn = useRef(MAIN_COLUMN);
  const lastGraphRequest = useRef(graphRequest);
  useEffect(() => {
    if (lastGraphRequest.current === graphRequest) return;
    lastGraphRequest.current = graphRequest;
    const active = columns.find(
      (column) => column.key === lastActiveColumn.current,
    );
    setGraphColumn(
      active !== undefined && active.kind !== "details"
        ? active.key
        : MAIN_COLUMN,
    );
  }, [columns, graphRequest]);

  const [graphPoints, setGraphPoints] = useState<BranchGraphPoint[]>([]);
  const graphOpen = graphColumn !== undefined;
  const graphApi = props.api;
  const graphGroupId = liveChat.groupId || liveChat.id;
  useEffect(() => {
    if (!graphOpen) return;
    let cancelled = false;
    void graphApi.chats
      .branchGraphPoints({ id: graphGroupId })
      .then((points) => {
        if (!cancelled) setGraphPoints(points);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [graphApi, graphGroupId, graphOpen]);

  const [pendingGraphPath, setPendingGraphPath] = useState<{
    chatId: string;
    columnKey: string;
  }>();
  useEffect(() => {
    if (loading || pendingGraphPath?.chatId !== mainChatId) return;
    switchToPath(pendingGraphPath.columnKey);
    setPendingGraphPath(undefined);
  }, [loading, mainChatId, pendingGraphPath, switchToPath]);

  // 経路の末端で一時表示しているノートは、そこから開いたときだけ現在地として表示する。
  const activeGraphColumn = stack.all.find(
    (column) => column.key === graphColumn && column.kind !== "details",
  );
  const graphKeys = new Set(stack.graph.map(({ node }) => node.key));
  const routeColumns = stack.graph;
  const graph = graphOpen
    ? conversationGraph({
        chats: props.branches ?? [],
        currentChat: liveChat,
        points: graphPoints,
        columns: [
          ...routeColumns,
          ...(activeGraphColumn !== undefined &&
          !graphKeys.has(activeGraphColumn.key)
            ? [{ node: activeGraphColumn, onPath: true }]
            : []),
        ].map(
          ({ node, onPath }): ConversationGraphColumn => ({
            key: node.key,
            parentKey: node.parent === MAIN_COLUMN ? undefined : node.parent,
            openedFromChatId: node.openedFromChatId,
            kind: node.kind === "page" ? "wiki" : "side-chat",
            label: labelOf(node),
            onPath,
          }),
        ),
      })
    : undefined;

  const selectGraphNode = (key: string) => {
    const target = graph?.targets.get(key);
    if (target === undefined) return;
    if (target.chatId !== mainChatId) graphNavigation.current = target.chatId;
    if ("columnKey" in target) {
      if (target.chatId === mainChatId) {
        switchToPath(target.columnKey);
      } else {
        setPendingGraphPath(target);
        props.onSelectBranch?.(target.chatId);
      }
      lastActiveColumn.current = target.columnKey;
      return;
    }
    lastActiveColumn.current = MAIN_COLUMN;
    stack.backToMain();
    if (target.messageId !== undefined && onOpenBranchPoint !== undefined) {
      onOpenBranchPoint(target.chatId, target.messageId);
    } else if (target.chatId !== mainChatId) {
      props.onSelectBranch?.(target.chatId);
    }
  };

  const renderColumn = (column: (typeof columns)[number]) => {
    switch (column.kind) {
      case "details":
        return (
          <SessionDetails
            api={props.api}
            chat={liveChat}
            task={task}
            relatedLinkPatterns={relatedLinkPatterns}
            environment={props.environment}
            wikiRevision={wikiRevision}
            onClose={() => closeColumn(column.key)}
            onOpenTask={onOpenTask}
            onOpenWikiPage={(taskId, pageId) =>
              openWikiPane(taskId, pageId, column.key, {
                source: { columnKey: MAIN_COLUMN, chatId: liveChat.id },
              })
            }
          />
        );
      case "page": {
        const columnTaskId = column.taskId;
        const source = pageSources[column.key];
        return (
          <WikiPane
            api={props.api}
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
                : (title) =>
                    askWikiNote(columnTaskId, column.pageId, column.key, title)
            }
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
            onAskSelection={(quote, scope) => {
              if (scope === "thread") {
                void askThreadNote(quote, column.key);
              } else if (columnTaskId !== null) {
                askWikiNote(
                  columnTaskId,
                  column.pageId,
                  column.key,
                  quote.sourcePage.title,
                  quote,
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
            request={column.request}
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
            defaultAgent={props.chat.agent}
            defaultCwd={props.cwd ?? props.chat.cwd}
            defaultTaskId={props.chat.taskId}
            taskContextFor={props.taskContextFor}
            liveConversation={chatById?.(sideChats[column.key])}
            onConversation={conversationCallback(column.key)}
            onChatChange={props.onChatChange}
            onLocateQuoteElsewhere={(quote, chat) =>
              locateInMain(quote, chat, column.key)
            }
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
                  onOpenWikiPage: (taskId, pageId) =>
                    onOpenWikiPage(taskId, pageId),
                })}
            {...(props.onWikiPageCreated === undefined
              ? {}
              : { onWikiPageCreated: props.onWikiPageCreated })}
          />
        );
    }
  };

  const renderedStack = (
    <ColumnStack
      onColumnActivity={(key) => {
        lastActiveColumn.current = key;
      }}
      reveal={stack.reveal}
      highlight={stack.highlight}
      main={
        <section
          ref={main}
          aria-label="メインのチャット"
          className="flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {loading ? (
            <p role="status" className="m-auto text-muted-foreground">
              読み込み中…
            </p>
          ) : (
            <ChatView
              key={props.chat.id}
              {...props}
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
              onAskSelection={(quote, settings) =>
                openBranch(
                  {
                    kind: "branch",
                    id: crypto.randomUUID(),
                    draft: {
                      parentId: props.chat.id,
                      messageId: quote.sourceMessageId,
                      quote,
                      settings,
                    },
                  },
                  MAIN_COLUMN,
                )
              }
              onOpenSideBranch={(id, origin) =>
                openBranch({ kind: "branch", id }, MAIN_COLUMN, origin)
              }
              onOpenBranchGraph={
                (props.branches?.length ?? 0) > 1 || graphKeys.size > 0
                  ? () => setGraphColumn(MAIN_COLUMN)
                  : undefined
              }
              sideQuoteOrigins={sideQuoteOrigins}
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
              detailsOpen={detailsKey !== undefined}
              onToggleDetails={() =>
                detailsKey === undefined
                  ? // たどる対象ではないので、今の経路の右端に足す（#254）
                    open(["details"], { kind: "details" }, "end", {
                      origin: null,
                    })
                  : closeColumn(detailsKey)
              }
              quoteFocus={quoteFocus}
              onQuoteFocusResult={onQuoteFocusResult}
            />
          )}
        </section>
      }
      columns={stack.all.map((column) => {
        const position = columns.findIndex((item) => item.key === column.key);
        const siblings = stack.siblingsOf(column.key);
        return {
          key: column.key,
          node: renderColumn(column),
          position: position < 0 ? undefined : position,
          origin: column.origin,
          paths:
            siblings.length > 1 || graphKeys.has(column.key)
              ? {
                  options: siblings.map((sibling) => ({
                    key: sibling.key,
                    label: labelOf(sibling),
                  })),
                  onSwitch: stack.switchTo,
                  onOpenGraph: setGraphColumn,
                }
              : undefined,
        };
      })}
    />
  );

  return (
    <>
      {graph !== undefined && (
        <PathGraphDialog
          open
          root={graph.root}
          items={graph.items}
          current={activeGraphColumn?.key ?? conversationNode(mainChatId)}
          onOpenChange={(open) => {
            if (!open) setGraphColumn(undefined);
          }}
          onSelect={selectGraphNode}
        />
      )}
      {renderedStack}
    </>
  );
};
