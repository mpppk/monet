import { BookOpen, X } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { NoteRefData, WikiPageQuote } from "../../chat/quote.ts";
import type { ChatDto, WikiPageDto } from "../../router.ts";
import type { NoteBacklink } from "../../wiki/backlinks.tsx";
import { linkNoteCitations } from "../../wiki/citations.ts";
import { noteCitationPageIds } from "../../wiki/note-links.ts";
import { displaySectionMarkdown } from "../../wiki/sections.ts";
import { isPageTerm, normalizeTerm } from "../../wiki/terms.ts";
import {
  noteEnvironmentWiki,
  noteOwnerChatId,
} from "../lib/conversation-context.ts";
import { noteModelFor } from "../lib/note-model.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { pathForWiki } from "../lib/route.ts";
import { useScrollPosition } from "../lib/use-scroll-position.ts";
import { useWikiPages } from "../lib/use-wiki-pages.ts";
import { cn } from "../lib/utils.ts";
import {
  useWikiConversations,
  wikiContinueChoices,
  wikiHistoryChoices,
} from "../lib/wiki-conversations.ts";
import { useNoteTermMatcher } from "../lib/wiki-terms.ts";
import {
  type AskNoteActions,
  AskNoteMenu,
  hasAskNoteActions,
} from "./ask-note-menu.tsx";
import { NotePopoutButton } from "./column-window.tsx";
import { ExistingNoteEditor, NoteModes } from "./existing-note-editor.tsx";
import { Markdown } from "./markdown.tsx";
import { NoteApprovals } from "./note-approvals.tsx";
import { NoteBacklinks, type NoteReadScope } from "./note-backlinks.tsx";
import { MergedNoteSources, NoteMergeButton } from "./note-merge.tsx";
import { NoteOutline } from "./note-outline.tsx";
import { type NoteQuoteMarks, useNoteQuoteMarks } from "./note-quote-marks.tsx";
import { NoteRelationGraph } from "./note-relation-graph.tsx";
import { NoteSectionControls } from "./note-section-controls.tsx";
import { SelectionPopup, useTextSelection } from "./selection-popup.tsx";
import { Button } from "./ui/button.tsx";
import {
  VisualizationLibrary,
  VisualizationScopeContext,
} from "./visualization-resource.tsx";
import { WikiTermsContext, type WikiTermsContextValue } from "./wiki-term.tsx";

/** 本文の選択範囲から、質問やページの作成をするための設定。 */
export type WikiSelectionActions = {
  sourceChatId?: string | undefined;
  api: ApiClient;
  /**
   * ページを作る Wiki のタスク（Wiki のノート・タスク限定ノート）。
   * スレッド限定ノートでは代わりに chatId を渡す。
   */
  taskId: string | null;
  environmentWiki?: boolean | undefined;
  /**
   * スレッド限定ノートを開いたスレッドの会話（#556）。あれば、選んだ語句のノートを
   * 同じスレッドのスレッド限定ノートとして作る。
   */
  chatId?: string | undefined;
  /** 選んだ部分を引用して、このページについて質問する。 */
  onAsk?: ((quote: WikiPageQuote, chatId?: string) => void) | undefined;
  continueChoices?: readonly { label: string; chatId: string }[] | undefined;
  /** 選んだ語句のページを作ったあとに呼ぶ（一覧を読み直す）。 */
  onPageCreated?: (() => void) | undefined;
  onCreateGraph?: ((excerpt: string) => void) | undefined;
  /** 作ったページ（すでにあったページ）を開く。 */
  onOpenPage?: ((pageId: string) => void) | undefined;
};

/** 本文の用語（同じ Wiki の別のノート）から、説明とノートを開けるようにする設定（#210）。 */
export type WikiNoteTerms = {
  /** 同じ Wiki のノート。読み込み中は undefined。 */
  pages: readonly WikiPageDto[] | undefined;
  /** 用語の説明に出すノートを読む。 */
  load: (pageId: string) => Promise<WikiPageDto | undefined>;
  /** 用語のノートを開く（クリック・Enter と、要約のボタン）。 */
  open: (pageId: string) => void;
  /** 要約の、ノートを開くボタンの文言。既定は「サイドパネルで開く」。 */
  openLabel?: string | undefined;
  /** ノート本体の移動とは別に、用語を右カラムで開く。 */
  openAlternatePane?:
    | ((pageId: string, scope?: WikiPageDto["scope"]) => void)
    | undefined;
  /** バックリンクの参照元を開く。 */
  openBacklink?: ((page: NoteBacklink) => void) | undefined;
  /** スレッド限定の用語リンクはそのスレッドの文脈で開く。 */
  openScoped?:
    | ((pageId: string, scope: WikiPageDto["scope"]) => void)
    | undefined;
};

type Notice = {
  text: string;
  tone: "info" | "error";
  pageId?: string;
};

/**
 * 用語の照合と、用語の説明・ノートを開くための context（#210）。
 * pageId（閲覧中のノート）自身は照合しない。terms が無ければどちらも undefined。
 */
const useNoteTerms = (
  terms: WikiNoteTerms | undefined,
  pageId: string,
  actions: WikiSelectionActions | undefined,
  generating: readonly string[],
  readScope?: NoteReadScope,
) => {
  const api = actions?.api ?? readScope?.api;
  const taskId = actions !== undefined ? actions.taskId : readScope?.taskId;
  const sourceChatId =
    actions?.chatId ?? actions?.sourceChatId ?? readScope?.sourceChatId;
  const environmentWiki =
    actions?.environmentWiki ?? readScope?.environmentWiki;
  const scope = JSON.stringify([taskId, sourceChatId, environmentWiki, pageId]);
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const request = useRef(0);
  const [loaded, setLoaded] = useState<{
    scope: string;
    pages: WikiPageDto[];
  }>();
  const refresh = useCallback(async () => {
    if (api === undefined || taskId === undefined) return;
    const sequence = ++request.current;
    try {
      const pages = await api.wiki.noteTermPages({
        taskId,
        sourceChatId,
        environmentWiki,
      });
      if (currentScope.current === scope && request.current === sequence) {
        setLoaded((previous) =>
          previous?.scope === scope &&
          JSON.stringify(previous.pages) === JSON.stringify(pages)
            ? previous
            : { scope, pages },
        );
      }
    } catch {
      // Wiki一覧の用語はそのまま表示する。
    }
  }, [api, taskId, sourceChatId, environmentWiki, scope]);
  const basePages = terms?.pages;
  // biome-ignore lint/correctness/useExhaustiveDependencies: Wiki の更新に合わせて所属限定の用語も読み直す
  useEffect(() => {
    void refresh();
  }, [refresh, basePages]);
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 10_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const pages = loaded?.scope === scope ? loaded.pages : basePages;
  const matcher = useNoteTermMatcher(pages, pageId, generating);
  const load = terms?.load;
  const openTerm = terms?.open;
  const openScoped = terms?.openScoped;
  const openLabel = terms?.openLabel;
  const openAlternatePane = terms?.openAlternatePane;
  const context = useMemo<WikiTermsContextValue | undefined>(() => {
    if (load === undefined || openTerm === undefined) return undefined;
    const open = (id: string) => {
      const note = pages?.find(
        (candidate) =>
          candidate.id === id || candidate.redirectedPageIds?.includes(id),
      );
      if (openScoped !== undefined && note !== undefined)
        openScoped(note.id, note.scope);
      else openTerm(note?.id ?? id);
    };
    return {
      load,
      open,
      openPane: open,
      openPaneLabel: openLabel,
      openAlternatePane:
        openAlternatePane === undefined
          ? undefined
          : (id: string) => {
              const note = pages?.find(
                (candidate) =>
                  candidate.id === id ||
                  candidate.redirectedPageIds?.includes(id),
              );
              openAlternatePane(note?.id ?? id, note?.scope);
            },
    };
  }, [load, openTerm, openScoped, openLabel, openAlternatePane, pages]);
  return { termMatcher: matcher, termsContext: context, refresh, pages };
};

/**
 * 選択範囲から質問・ノートの作成ができる範囲。ノートの本文と、その Q&A（#205）で使う。
 * attribute を持つ要素の中の選択だけを対象にする。qa なら attribute の値は Q&A の id で、
 * ノートの作成ではその Q&A を資料にする（無ければノートの本文を資料にする）。
 * ノートの作成は画面を移らずに行い、結果を範囲の下に少しのあいだ出す。
 */
export const WikiSelectionArea = ({
  page,
  actions,
  attribute,
  qa = false,
  terms,
  readScope,
  children,
}: {
  page: Pick<WikiPageDto, "id" | "title" | "scope">;
  actions: WikiSelectionActions | undefined;
  attribute: string;
  qa?: boolean;
  terms?: WikiNoteTerms | undefined;
  readScope?: NoteReadScope | undefined;
  children: (
    termMatcher: ReturnType<typeof useNoteTermMatcher>,
    pages: readonly WikiPageDto[] | undefined,
  ) => ReactNode;
}) => {
  const sourceChatId = actions?.chatId ?? actions?.sourceChatId;
  const container = useRef<HTMLDivElement>(null);
  const selection = useTextSelection(
    container,
    attribute,
    actions !== undefined,
  );
  /** AI で作っている最中のページの語句。 */
  const [generating, setGenerating] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice>();
  const {
    termMatcher,
    termsContext,
    refresh: refreshTerms,
    pages,
  } = useNoteTerms(terms, page.id, actions, generating, readScope);
  useEffect(() => {
    if (notice === undefined) return;
    const timer = setTimeout(() => setNotice(undefined), 8000);
    return () => clearTimeout(timer);
  }, [notice]);

  const generatePage = async (
    term: string,
    qaId: string | undefined,
    target?: "wiki" | "task",
  ) => {
    if (actions === undefined) return;
    const { chatId, taskId } = actions;
    const input =
      chatId !== undefined
        ? { chatId, pageId: page.id, term }
        : taskId !== null
          ? {
              taskId,
              environmentWiki: actions.environmentWiki,
              sourceChatId: actions.sourceChatId,
              pageId: page.id,
              term,
              ...(target === undefined ? {} : { target }),
              ...(qaId === undefined ? {} : { qaId }),
            }
          : undefined;
    if (input === undefined) return;
    setNotice(undefined);
    setGenerating((current) => [...current, term]);
    try {
      const result = await actions.api.wiki.generateFromPage({
        ...input,
        selection: noteModelFor(sourceChatId),
      });
      actions.onPageCreated?.();
      await refreshTerms();
      if (!result.created)
        setNotice({
          tone: "info",
          pageId: result.page.id,
          text: `「${result.page.title}」のノートはすでにあります。`,
        });
    } catch {
      setNotice({
        tone: "error",
        text: `「${term}」のノートを作成できませんでした。もう一度お試しください。`,
      });
    } finally {
      setGenerating((current) => current.filter((t) => t !== term));
    }
  };

  const term = (selection?.diagram?.label ?? selection?.text)?.trim();
  const createBlocker =
    term === undefined || !isPageTerm(term)
      ? "1 行・2〜40 文字の語句を選ぶと、ノートを作れます"
      : generating.some((t) => normalizeTerm(t) === normalizeTerm(term))
        ? "この語句のノートを作成しています"
        : undefined;
  const onAsk = actions?.onAsk;
  const questionFromSelection = (chatId?: string) => {
    if (selection === undefined || onAsk === undefined) return;
    onAsk(
      {
        text: selection.text,
        ...(selection.diagram ? { diagram: selection.diagram } : {}),
        sourcePage: { id: page.id, title: page.title },
        // ノートの本文なら、本文の中の位置も残して下線を引く（#359）
        ...(qa || selection.range === undefined
          ? {}
          : { range: selection.range }),
      },
      chatId,
    );
    container.current?.ownerDocument.getSelection()?.removeAllRanges();
  };

  return (
    <>
      {generating.length > 0 && actions && sourceChatId && (
        <NoteApprovals api={actions.api} chatId={sourceChatId} />
      )}
      {selection !== undefined && actions !== undefined && (
        <SelectionPopup
          selection={selection}
          createGraph={
            qa || !actions.onCreateGraph
              ? undefined
              : () => {
                  actions.onCreateGraph?.(selection.text.trim());
                  container.current?.ownerDocument
                    .getSelection()
                    ?.removeAllRanges();
                }
          }
          ask={{
            onClick:
              onAsk === undefined ? undefined : () => questionFromSelection(),
            title:
              onAsk === undefined
                ? "ここからは質問できません"
                : "選んだ部分を引用して、このノートについて質問します",
          }}
          askChoices={
            onAsk !== undefined && (actions.continueChoices?.length ?? 0) > 0
              ? [
                  {
                    label: "新しいチャットで質問",
                    title: "選んだ部分を引用して、新しい会話を始めます",
                    onClick: () => questionFromSelection(),
                  },
                  ...(actions.continueChoices ?? []).map(
                    ({ label, chatId }) => ({
                      label,
                      title: "選んだ部分を引用して、以前の会話に追加します",
                      onClick: () => questionFromSelection(chatId),
                    }),
                  ),
                ]
              : undefined
          }
          createPageChoices={
            page.scope === "wiki" && actions.taskId !== null
              ? (
                  [
                    { target: "task", label: "このタスクだけに作成" },
                    { target: "wiki", label: "Wikiに作成" },
                  ] as const
                ).map(({ target, label }) => ({
                  label,
                  title: createBlocker ?? label,
                  onClick:
                    term === undefined || createBlocker !== undefined
                      ? undefined
                      : () => {
                          void generatePage(
                            term,
                            qa ? selection.sourceId : undefined,
                            target,
                          );
                          container.current?.ownerDocument
                            .getSelection()
                            ?.removeAllRanges();
                        },
                }))
              : undefined
          }
          createPage={{
            onClick:
              term === undefined || createBlocker !== undefined
                ? undefined
                : () => {
                    void generatePage(
                      term,
                      qa ? selection.sourceId : undefined,
                    );
                    container.current?.ownerDocument
                      .getSelection()
                      ?.removeAllRanges();
                  },
            title:
              createBlocker ??
              (qa
                ? "選んだ語句のノートを、この Q&A を資料にして AI で作ります（画面は移りません）"
                : "選んだ語句のノートを AI で作ります（画面は移りません）"),
          }}
        />
      )}
      <WikiTermsContext.Provider value={termsContext}>
        <div ref={container}>{children(termMatcher, pages)}</div>
      </WikiTermsContext.Provider>
      {notice !== undefined && (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={cn(
            "flex flex-wrap items-center gap-2 text-xs",
            notice.tone === "error"
              ? "text-destructive"
              : "text-muted-foreground",
          )}
        >
          {notice.text}
          {notice.pageId !== undefined &&
            notice.pageId !== page.id &&
            actions?.onOpenPage !== undefined && (
              <button
                type="button"
                className="text-primary underline"
                onClick={() => {
                  if (notice.pageId !== undefined) {
                    actions.onOpenPage?.(notice.pageId);
                  }
                }}
              >
                開く
              </button>
            )}
        </p>
      )}
    </>
  );
};

/** Wiki ページの本文。actions があれば、選択範囲から質問・ページの作成ができる。 */
const WikiPageBody = ({
  page,
  actions,
  terms,
  readScope,
}: {
  page: WikiPageDto;
  actions: WikiSelectionActions | undefined;
  terms: WikiNoteTerms | undefined;
  readScope?: NoteReadScope | undefined;
}) => {
  const taskId = actions !== undefined ? actions.taskId : readScope?.taskId;
  return (
    <WikiSelectionArea
      key={page.id}
      page={page}
      actions={actions}
      terms={terms}
      readScope={readScope}
      attribute="data-wiki-page-body"
    >
      {(termMatcher, pages) => {
        const allowed = noteCitationPageIds(page, pages ?? []);
        const open = (id: string) => {
          if (!allowed.has(id)) return;
          const note = pages?.find(
            (candidate) =>
              candidate.id === id || candidate.redirectedPageIds?.includes(id),
          );
          if (note !== undefined && terms?.openScoped !== undefined)
            terms.openScoped(note.id, note.scope);
          else terms?.open(note?.id ?? id);
        };
        return (
          <div data-wiki-page-body={page.id}>
            <VisualizationScopeContext
              value={
                readScope
                  ? {
                      api: readScope.api,
                      noteId: page.id,
                      taskId: readScope.taskId ?? undefined,
                      chatId: readScope.sourceChatId,
                      environmentWiki: readScope.environmentWiki,
                    }
                  : undefined
              }
            >
              <Markdown
                text={linkNoteCitations(
                  displaySectionMarkdown(page.body, page.id),
                )}
                wikiLinks={{
                  notePageId: page.id,
                  available: (id) => allowed.has(id),
                  href: (id) =>
                    taskId && allowed.has(id)
                      ? pathForWiki(
                          taskId,
                          id,
                          actions?.environmentWiki ??
                            readScope?.environmentWiki,
                        )
                      : "#",
                  onOpen: open,
                }}
                {...(termMatcher === undefined ? {} : { termMatcher })}
              />
            </VisualizationScopeContext>
          </div>
        );
      }}
    </WikiSelectionArea>
  );
};

/**
 * Wiki ページの中身（タイトル・自動作成の注記・別名・本文・最終更新）。
 * Wiki 画面と、会話の右側のペインで使う。
 */
export const WikiPageContent = ({
  page,
  onOpenChat,
  compact = false,
  titleAction,
  selectionActions,
  terms,
  readScope,
  backlinkRevision,
  onSectionUpdated,
  quoteMarks,
}: {
  page: WikiPageDto;
  /** 自動作成の元になった会話を開く。無ければ「元の回答を開く」を出さない。 */
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** ペイン向けに見出しを小さくする。 */
  compact?: boolean;
  /** ページ固有の補助操作。ヘッダーの質問メニューを押し出さない。 */
  titleAction?: ReactNode;
  /** 本文の選択範囲から、質問・ページの作成をできるようにする。 */
  selectionActions?: WikiSelectionActions | undefined;
  /** 本文の用語から、説明とノートを開けるようにする（#210）。 */
  terms?: WikiNoteTerms | undefined;
  readScope?: NoteReadScope | undefined;
  backlinkRevision?: unknown;
  onSectionUpdated?: ((page: WikiPageDto) => void) | undefined;
  /** 本文の、引用して質問した範囲に下線を引く（#359）。 */
  quoteMarks?: NoteQuoteMarks | undefined;
}) => {
  const scope =
    readScope ??
    (selectionActions === undefined
      ? undefined
      : {
          api: selectionActions.api,
          taskId: selectionActions.taskId,
          sourceChatId:
            selectionActions.chatId ?? selectionActions.sourceChatId,
          environmentWiki: selectionActions.environmentWiki,
        });
  const body = useRef<HTMLDivElement>(null);
  const marks = useNoteQuoteMarks(quoteMarks, page.id, body, page.body);
  return (
    <>
      <div className="flex min-w-0 items-center gap-2">
        <h2
          className={cn(
            "min-w-0 flex-1 break-words font-bold",
            compact ? "text-xl" : "text-2xl",
          )}
        >
          {page.title}
        </h2>
        {titleAction}
      </div>
      {page.origin === "auto" && (
        <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
          回答から自動で作成したノートです（編集しても自動で上書きされることはありません）。
          {page.sourceChatId !== null && onOpenChat !== undefined && (
            <button
              type="button"
              className="text-primary underline"
              onClick={() => {
                if (page.sourceChatId !== null) onOpenChat(page.sourceChatId);
              }}
            >
              元の回答を開く
            </button>
          )}
        </p>
      )}
      {page.aliases.length > 0 && (
        <p className="text-muted-foreground text-sm">
          別名: {page.aliases.join("、")}
        </p>
      )}
      {/* 見出しのあるノートだけ、アウトラインの開閉を出す（#353）。ノートを切り替えたら閉じる */}
      <NoteOutline key={page.id} body={body} text={page.body} page={page} />
      <NoteSectionControls
        page={page}
        body={body}
        scope={scope}
        onUpdated={onSectionUpdated}
        onOpen={
          terms === undefined
            ? undefined
            : (row) => {
                if (terms.openBacklink !== undefined) terms.openBacklink(row);
                else if (terms.openScoped !== undefined)
                  terms.openScoped(row.pageId, row.scope);
                else terms.open(row.pageId);
              }
        }
      />
      {scope && (
        <VisualizationLibrary
          key={`viz:${page.id}`}
          scope={{
            api: scope.api,
            noteId: page.id,
            taskId: scope.taskId ?? undefined,
            chatId: scope.sourceChatId,
            environmentWiki: scope.environmentWiki,
          }}
          canExport
          onImported={onSectionUpdated}
        />
      )}
      {page.body.trim() === "" ? (
        <p className="text-muted-foreground text-sm">本文はまだありません。</p>
      ) : (
        // 引用して質問した範囲の下線を押すと、ノートについての会話を開く（#359）。
        // キーボードでは「このノートについて質問」から開ける
        <div
          ref={body}
          className={cn(marks.hovering && "cursor-pointer")}
          {...marks.handlers}
        >
          {marks.preview}
          <WikiPageBody
            page={page}
            actions={selectionActions}
            terms={terms}
            readScope={scope}
          />
        </div>
      )}
      {scope !== undefined && terms !== undefined && (
        <NoteBacklinks
          pageId={page.id}
          pageRevision={page.updatedAt}
          scope={scope}
          revision={backlinkRevision}
          pagesRevision={terms.pages}
          onOpen={(row) => {
            if (terms.openBacklink !== undefined) terms.openBacklink(row);
            else if (terms.openScoped !== undefined)
              terms.openScoped(row.pageId, row.scope);
            else terms.open(row.pageId);
          }}
        />
      )}
      <p className="text-muted-foreground text-xs">
        最終更新: {new Date(page.updatedAt).toLocaleString("ja-JP")}
      </p>
    </>
  );
};

type State =
  | { status: "loading" }
  | { status: "ready"; page: WikiPageDto }
  | { status: "missing" }
  | { status: "error" };

/**
 * 回答中の用語・引用から開く Wiki ページのペイン。会話の右側（狭い画面では全面）に出す。
 * 開くとペインにフォーカスを移し、Escape か閉じるボタンで閉じる。
 */
export const WikiPane = ({
  api,
  taskId,
  chatId,
  environmentWiki = false,
  taskWikiId,
  pageId,
  onClose,
  onOpenFull,
  onOpenChat,
  onOpenPage,
  onAskNote,
  openNoteConversationId,
  chatById,
  onAskAppend,
  onAskBranch,
  branchDisabledReason,
  onAskSelection,
  onWikiPageCreated,
  revision = 0,
  onTitle,
}: {
  api: ApiClient;
  /** ページを開いた会話のタスク（未所属スレッド限定ノートでは null。#407）。 */
  taskId: string | null;
  /**
   * ページを開いたスレッドの会話（#556）。スレッド限定ノートの選択範囲から、
   * 同じスレッドにノートを作るのに使う。
   */
  chatId?: string | undefined;
  environmentWiki?: boolean | undefined;
  taskWikiId?: string | null | undefined;
  pageId: string;
  onClose: () => void;
  /** Wiki 画面でページを開く。 */
  onOpenFull?: ((environmentWiki?: boolean) => void) | undefined;
  /** 自動作成の元になった会話を開く。 */
  onOpenChat?: ((chatId: string) => void) | undefined;
  /** 選択範囲から作ったページを、このペインで開く。 */
  onOpenPage?: ((pageId: string) => void) | undefined;
  /** ノート全体について新しいチャット（サイドチャット）で質問する。 */
  onAskNote?:
    | ((title: string, chatId?: string, environmentWiki?: boolean) => void)
    | undefined;
  openNoteConversationId?: string | undefined;
  chatById?: ((id: string) => ChatDto | undefined) | undefined;
  /** ノートの参照を開いた元の会話の末尾に追加して質問する（#557）。 */
  onAskAppend?: ((note: NoteRefData) => void) | undefined;
  /** ノートの参照を開いた回答から分岐して質問する（#557）。 */
  onAskBranch?: ((note: NoteRefData) => void) | undefined;
  /** 分岐点は分かっているが一時的に分岐できない理由（#557）。 */
  branchDisabledReason?: string | undefined;
  /**
   * 本文の選んだ部分を引用して、このページについて質問する。scope はノートの公開範囲で、
   * スレッド限定ノート（#556）なら、スレッドの会話から分岐して質問する。
   */
  onAskSelection?:
    | ((
        quote: WikiPageQuote,
        scope: WikiPageDto["scope"],
        chatId?: string,
        environmentWiki?: boolean,
      ) => void)
    | undefined;
  /** 選択範囲からページを作ったあとに呼ぶ。 */
  onWikiPageCreated?: ((taskId: string) => void) | undefined;
  /**
   * 変わるたびにページを読み直す（Claude が会話の中で Wiki を編集したかもしれないとき）。
   * 表示中のページは読み込み中の表示にせず、そのまま差し替える。
   */
  revision?: number;
  /** ノートのタイトルが分かったとき（経路の切り替えに出す。#254）。 */
  onTitle?: ((title: string) => void) | undefined;
}) => {
  const [state, setState] = useState<State>({ status: "loading" });
  const panel = useRef<HTMLElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const loadedPage = state.status === "ready" ? state.page : undefined;
  const pageEnvironmentWiki = noteEnvironmentWiki(loadedPage, environmentWiki);
  const ownerChatId = noteOwnerChatId(loadedPage, chatId, chatById);
  // 本文の用語を照合する、同じ Wiki のノート（#210）。会話で Wiki が変わったら読み直す
  const { pages, refresh: refreshPages } = useWikiPages(
    api,
    taskId ?? undefined,
    pageEnvironmentWiki,
    loadedPage?.scope === "wiki" ? loadedPage.wikiId : taskWikiId,
  );
  const seenRevision = useRef(revision);
  useEffect(() => {
    if (seenRevision.current === revision) return;
    seenRevision.current = revision;
    void refreshPages();
  }, [revision, refreshPages]);
  const loadTerm = useCallback(
    (id: string) => api.wiki.get({ id }).catch(() => undefined),
    [api],
  );
  const terms = useMemo<WikiNoteTerms | undefined>(
    () =>
      onOpenPage === undefined
        ? undefined
        : { pages, load: loadTerm, open: onOpenPage },
    [pages, loadTerm, onOpenPage],
  );
  useEffect(() => {
    panel.current?.focus();
  }, []);

  const [editing, setEditing] = useState(false);
  const [graphSelection, setGraphSelection] = useState<{
    pageId: string;
    excerpt: string;
  }>();
  const load = useCallback(async () => {
    setState({ status: "loading" });
    setEditing(false);
    try {
      setState({ status: "ready", page: await api.wiki.get({ id: pageId }) });
    } catch (failure) {
      const code = (failure as { code?: unknown } | undefined)?.code;
      setState({ status: code === "NOT_FOUND" ? "missing" : "error" });
    }
  }, [api, pageId]);
  useEffect(() => {
    void load();
  }, [load]);
  const loaded = useRef(revision);
  useEffect(() => {
    if (loaded.current === revision) return;
    loaded.current = revision;
    let active = true;
    api.wiki.get({ id: pageId }).then(
      (page) => {
        if (active) setState({ status: "ready", page });
      },
      (failure) => {
        if (!active) return;
        const code = (failure as { code?: unknown } | undefined)?.code;
        if (code === "NOT_FOUND") setState({ status: "missing" });
      },
    );
    return () => {
      active = false;
    };
  }, [api, pageId, revision]);

  const title = state.status === "ready" ? state.page.title : undefined;
  const pageScope = state.status === "ready" ? state.page.scope : "wiki";
  const pageWikiKind =
    state.status === "ready" ? state.page.wikiKind : undefined;
  const isWikiScope = pageScope === "wiki";
  const editable = state.status === "ready";
  // Wiki のノートとタスク限定ノート（#442）は、タスクの会話で質問できる
  const askable = pageScope === "wiki" || pageScope === "task";
  const originCanAccess = pageScope !== "thread" || ownerChatId === chatId;
  const headerLabel =
    pageScope === "thread"
      ? "スレッド限定ノート"
      : pageScope === "task"
        ? "タスク限定ノート"
        : pageWikiKind === "task"
          ? "タスク限定 Wiki"
          : pageWikiKind === "environment"
            ? "環境の Wiki"
            : "Wiki";
  useEffect(() => {
    if (title !== undefined) onTitle?.(title);
  }, [title, onTitle]);
  /**
   * 本文の選択範囲から質問・ノートの作成をするための設定（#556）。Wiki のノートとタスク限定ノートは
   * タスクの範囲で、スレッド限定ノートは開いたスレッドの範囲で扱う。
   */
  const { conversations, refresh: refreshConversations } = useWikiConversations(
    api,
    taskId,
    askable && state.status === "ready" ? state.page.id : undefined,
    revision,
    openNoteConversationId,
    chatById,
  );
  const continueChoices = wikiContinueChoices(
    conversations,
    openNoteConversationId,
  );
  const onAsk =
    onAskSelection === undefined
      ? undefined
      : (quote: WikiPageQuote, chatId?: string) =>
          onAskSelection(
            quote,
            pageScope,
            pageScope === "thread" ? ownerChatId : chatId,
            pageEnvironmentWiki,
          );
  const selectionActions: WikiSelectionActions | undefined =
    pageScope === "thread"
      ? ownerChatId === undefined
        ? undefined
        : {
            api,
            taskId: null,
            chatId: ownerChatId,
            onAsk,
            onCreateGraph: (excerpt) => setGraphSelection({ pageId, excerpt }),
            onPageCreated: () => void refreshPages(),
            onOpenPage,
          }
      : taskId === null
        ? undefined
        : {
            api,
            taskId,
            sourceChatId: chatId,
            environmentWiki:
              pageWikiKind === "environment"
                ? true
                : pageWikiKind === "task"
                  ? false
                  : environmentWiki,
            onAsk,
            onCreateGraph: (excerpt) => setGraphSelection({ pageId, excerpt }),
            continueChoices,
            onPageCreated: () => {
              void refreshPages();
              onWikiPageCreated?.(taskId);
            },
            onOpenPage,
          };

  const noteRef: NoteRefData | undefined =
    state.status === "ready"
      ? { pageId: state.page.id, title: state.page.title }
      : undefined;
  const askActions: AskNoteActions | undefined =
    noteRef === undefined
      ? undefined
      : {
          onAskNew:
            askable && onAskNote !== undefined
              ? () => onAskNote(noteRef.title, undefined, pageEnvironmentWiki)
              : undefined,
          continueActions:
            onAskNote === undefined
              ? undefined
              : continueChoices.map(({ label, chatId }) => ({
                  id: chatId,
                  label,
                  onSelect: () =>
                    onAskNote(noteRef.title, chatId, pageEnvironmentWiki),
                })),
          historyActions:
            onAskNote === undefined
              ? undefined
              : wikiHistoryChoices(conversations, openNoteConversationId).map(
                  ({ label, chatId }) => ({
                    id: chatId,
                    label,
                    onSelect: () =>
                      onAskNote(noteRef.title, chatId, pageEnvironmentWiki),
                  }),
                ),
          onAskAppend:
            onAskAppend === undefined || !originCanAccess
              ? undefined
              : () => onAskAppend(noteRef),
          onAskBranch:
            onAskBranch === undefined || !originCanAccess
              ? undefined
              : () => onAskBranch(noteRef),
          branchDisabledReason,
        };

  const header = (controls?: ReactNode) => (
    <header className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b px-4 py-2">
      <div className="min-w-36 flex-1">
        <p className="truncate font-medium text-sm">{headerLabel}</p>
        {title !== undefined && (
          <p className="truncate text-muted-foreground text-xs" title={title}>
            {title}
          </p>
        )}
      </div>
      <div className="flex max-w-full flex-wrap items-center gap-1">
        {askActions !== undefined && hasAskNoteActions(askActions) && (
          <AskNoteMenu actions={askActions} onOpen={refreshConversations} />
        )}
        <NotePopoutButton />
        {editable &&
          (controls ?? (
            <NoteModes editing={false} toggle={() => setEditing(true)} />
          ))}
        {isWikiScope && onOpenFull !== undefined && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => onOpenFull(pageWikiKind === "environment")}
          >
            <BookOpen className="size-3.5" />
            Wiki で開く
          </Button>
        )}
        <Button
          variant="ghost"
          size="icon"
          aria-label="ノートを閉じる"
          onClick={onClose}
        >
          <X aria-hidden />
        </Button>
      </div>
    </header>
  );
  useScrollPosition({
    memoryKey: editing ? undefined : `side:note:${pageId}`,
    viewport,
    content,
  });
  return (
    <aside
      ref={panel}
      data-note-pane=""
      tabIndex={-1}
      aria-label="ノート"
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background outline-none lg:border-l"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !event.defaultPrevented && !editing) {
          event.preventDefault();
          onClose();
        }
      }}
    >
      {state.status === "ready" &&
        (taskId !== null || chatId !== undefined) && (
          <NoteRelationGraph
            key={pageId}
            api={api}
            noteId={state.page.id}
            title={state.page.title}
            taskId={taskId ?? undefined}
            chatId={ownerChatId}
            environmentWiki={pageEnvironmentWiki}
            selectionRequest={
              graphSelection?.pageId === pageId ? graphSelection : undefined
            }
            onUpdated={() => {
              void refreshPages();
              void api.wiki
                .get({ id: pageId })
                .then((page) => setState({ status: "ready", page }));
            }}
          />
        )}
      {editing && state.status === "ready" ? (
        <ExistingNoteEditor
          selectionActions={selectionActions}
          compact
          key={pageId}
          api={api}
          page={state.page}
          visualizationScope={{
            api,
            noteId: state.page.id,
            taskId: taskId ?? undefined,
            chatId: ownerChatId,
            environmentWiki: pageEnvironmentWiki,
          }}
          header={header}
          onDone={(updated) => {
            setState({ status: "ready", page: updated });
            setEditing(false);
            void refreshPages();
            if (taskId) onWikiPageCreated?.(taskId);
          }}
        />
      ) : (
        <>
          {header()}
          <div
            ref={viewport}
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-none [scrollbar-gutter:stable]"
          >
            <div ref={content} className="flex flex-col gap-3 p-4">
              {state.status === "loading" && (
                <p role="status" className="text-muted-foreground text-sm">
                  読み込み中…
                </p>
              )}
              {state.status === "missing" && (
                <p className="text-muted-foreground text-sm">
                  このノートは削除されたか、存在しません。
                </p>
              )}
              {state.status === "error" && (
                <div className="flex flex-col items-start gap-2 text-sm">
                  <p role="alert" className="text-destructive">
                    ノートを読み込めませんでした。
                  </p>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => void load()}
                  >
                    再読み込み
                  </Button>
                </div>
              )}
              {state.status === "ready" && (
                <MergedNoteSources
                  api={api}
                  page={state.page}
                  onChanged={() => {
                    void load();
                    void refreshPages();
                    if (taskId !== null) onWikiPageCreated?.(taskId);
                  }}
                />
              )}
              {state.status === "ready" && (
                <WikiPageContent
                  page={state.page}
                  onSectionUpdated={(updated) => {
                    setState({ status: "ready", page: updated });
                    void refreshPages();
                    if (taskId !== null) onWikiPageCreated?.(taskId);
                  }}
                  onOpenChat={onOpenChat}
                  compact
                  titleAction={
                    <NoteMergeButton
                      api={api}
                      page={state.page}
                      onMerged={(target) => {
                        setState({ status: "ready", page: target });
                        void refreshPages();
                        if (taskId !== null) onWikiPageCreated?.(taskId);
                      }}
                    />
                  }
                  selectionActions={selectionActions}
                  terms={terms}
                  readScope={{
                    api,
                    taskId,
                    sourceChatId: ownerChatId,
                    environmentWiki: pageEnvironmentWiki,
                  }}
                  backlinkRevision={revision ?? pages}
                  quoteMarks={
                    askable && taskId !== null
                      ? {
                          api,
                          taskId,
                          revision,
                          onOpen:
                            onAskNote === undefined
                              ? undefined
                              : (chatId) =>
                                  onAskNote(
                                    state.page.title,
                                    chatId,
                                    pageEnvironmentWiki,
                                  ),
                        }
                      : undefined
                  }
                />
              )}
            </div>
          </div>
        </>
      )}
    </aside>
  );
};
