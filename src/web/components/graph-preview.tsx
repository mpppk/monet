import { Eye, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { CitationSource } from "../../chat/citations.ts";
import { isCodexAnswer } from "../../chat/codex-directives.ts";
import { senderOf } from "../../chat/message-sender.ts";
import {
  type AnswerQuote,
  noteRefsOf,
  quotesOf,
  type WikiPageQuote,
} from "../../chat/quote.ts";
import { shownTaskEvents } from "../../chat/task-events.ts";
import { threadNoteOf } from "../../chat/thread-note.ts";
import type { ChatDto, MessageDto, WikiPageDto } from "../../router.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { hasOpenDialog, isTextInputTarget } from "../lib/shortcut.ts";
import { cn } from "../lib/utils.ts";
import { NoteRefBlock, QuoteBlock } from "./chat-view.tsx";
import { Markdown } from "./markdown.tsx";
import type { PathGraphNodeKind } from "./path-graph.tsx";
import { TaskEventItem, ThreadNoteItem } from "./thread-note-item.tsx";

/** ホバー時にメインパネルへプレビュー表示する対象（#863）。 */
export type GraphPreviewTarget =
  | {
      kind: "root" | "question" | "branch" | "delegation";
      key: string;
      label: string;
      chatId: string;
    }
  | {
      kind: "fork";
      key: string;
      label: string;
      chatId: string;
      messageId: string;
    }
  | {
      kind: "side-chat";
      key: string;
      label: string;
      /** 送信済みの会話 ID。送信前の下書きのときは undefined。 */
      chatId?: string | undefined;
      draftQuote?: AnswerQuote | WikiPageQuote | undefined;
      draftNoteTitle?: string | undefined;
    }
  | {
      kind: "wiki";
      key: string;
      label: string;
      pageId: string;
    };

const KIND_LABELS: Record<PathGraphNodeKind, string> = {
  root: "元の会話",
  question: "ノートからの質問",
  branch: "分岐",
  delegation: "委任",
  fork: "分岐点",
  "side-chat": "サイドチャット",
  wiki: "Wikiノート",
};

const PREVIEW_DEBOUNCE_MS = 80;

type ConversationCacheEntry = {
  chat: ChatDto;
  messages: MessageDto[];
};

type PreviewState =
  | { status: "loading"; key: string }
  | { status: "error"; key: string; message: string }
  | {
      status: "conversation";
      key: string;
      entry: ConversationCacheEntry;
      focusMessageId?: string | undefined;
    }
  | {
      status: "draft";
      key: string;
      quote?: AnswerQuote | WikiPageQuote | undefined;
      noteTitle?: string | undefined;
    }
  | {
      status: "wiki";
      key: string;
      page: WikiPageDto;
    };

const textPartsOf = (message: MessageDto): string =>
  message.parts
    .filter(
      (part): part is { type: "text"; text: string } =>
        typeof part === "object" &&
        part !== null &&
        (part as { type?: unknown }).type === "text" &&
        typeof (part as { text?: unknown }).text === "string",
    )
    .map((part) => part.text)
    // 回答の本文は、途中のコメントなどのブロックごとに別の段落にする
    .join(message.role === "assistant" ? "\n\n" : "\n")
    .trim();

/**
 * 分岐・経路グラフのノードホバー時に、メインパネルへ重ねて表示する読み取り専用プレビュー（#863）。
 * 元の ChatView をアンマウントせず上に重ねることで、入力中の下書き・スクロール位置・生成中ストリームを保つ。
 * 既読（markRead）・選択会話（chats.select）・URL 履歴は一切変更しない。
 */
export const GraphPreviewOverlay = ({
  api,
  target,
  onEnter,
  onLeave,
  onSelect,
  onClose,
  clearCacheSignal,
}: {
  api: Pick<ApiClient, "chats" | "wiki">;
  target: GraphPreviewTarget;
  onEnter: () => void;
  onLeave: () => void;
  onSelect: (key: string) => void;
  onClose: () => void;
  /** グラフを閉じたときなどにキャッシュを捨てるためのトークン。 */
  clearCacheSignal?: number | undefined;
}) => {
  const chatCacheRef = useRef(new Map<string, ConversationCacheEntry>());
  const pageCacheRef = useRef(new Map<string, WikiPageDto>());
  const requestSeqRef = useRef(0);
  const highlightedRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLElement>(null);

  // プレビューはホバーで開くため、フォーカスを移さなくても操作できる。
  useEffect(() => {
    const doc = overlayRef.current?.ownerDocument;
    const win = doc?.defaultView;
    if (doc === undefined || win == null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.key !== "Escape" && event.key !== "Enter") ||
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        event.repeat ||
        hasOpenDialog(doc)
      )
        return;
      if (event.key === "Enter") {
        if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey)
          return;
        const focused = doc.activeElement;
        // 入力・ボタン等にフォーカスがある場合は通常のキー操作を保つ。
        if (
          isTextInputTarget(focused) ||
          focused?.closest(
            'button, input, textarea, select, a[href], [role="button"], [role="link"], [role="menuitem"], [role="textbox"], [role="combobox"]',
          )
        )
          return;
      }
      event.preventDefault();
      // ノート等、下にあるペインの Esc ハンドラに同じイベントを渡さない。
      event.stopImmediatePropagation();
      if (event.key === "Escape") onClose();
      else onSelect(target.key);
    };
    win.addEventListener("keydown", onKeyDown, true);
    return () => win.removeEventListener("keydown", onKeyDown, true);
  }, [onClose, onSelect, target.key]);

  useEffect(() => {
    if (clearCacheSignal === undefined) return;
    chatCacheRef.current.clear();
    pageCacheRef.current.clear();
  }, [clearCacheSignal]);

  const initialStateFor = (item: GraphPreviewTarget): PreviewState => {
    if (item.kind === "wiki") {
      const cached = pageCacheRef.current.get(item.pageId);
      return cached !== undefined
        ? { status: "wiki", key: item.key, page: cached }
        : { status: "loading", key: item.key };
    }
    if (item.kind === "side-chat" && item.chatId === undefined) {
      return {
        status: "draft",
        key: item.key,
        quote: item.draftQuote,
        noteTitle: item.draftNoteTitle,
      };
    }
    const chatId = item.chatId;
    if (chatId === undefined) {
      return { status: "draft", key: item.key };
    }
    const cached = chatCacheRef.current.get(chatId);
    return cached !== undefined
      ? {
          status: "conversation",
          key: item.key,
          entry: cached,
          focusMessageId: item.kind === "fork" ? item.messageId : undefined,
        }
      : { status: "loading", key: item.key };
  };

  const [state, setState] = useState<PreviewState>(() =>
    initialStateFor(target),
  );

  useEffect(() => {
    const seq = ++requestSeqRef.current;

    if (target.kind === "wiki") {
      const cached = pageCacheRef.current.get(target.pageId);
      if (cached !== undefined) {
        setState({ status: "wiki", key: target.key, page: cached });
        return;
      }
      setState({ status: "loading", key: target.key });
      const timer = setTimeout(() => {
        void api.wiki.get({ id: target.pageId }).then(
          (page) => {
            pageCacheRef.current.set(target.pageId, page);
            if (requestSeqRef.current !== seq) return;
            setState({ status: "wiki", key: target.key, page });
          },
          () => {
            if (requestSeqRef.current !== seq) return;
            setState({
              status: "error",
              key: target.key,
              message: "ノートのプレビューを読み込めませんでした。",
            });
          },
        );
      }, PREVIEW_DEBOUNCE_MS);
      return () => clearTimeout(timer);
    }

    if (target.kind === "side-chat" && target.chatId === undefined) {
      setState({
        status: "draft",
        key: target.key,
        quote: target.draftQuote,
        noteTitle: target.draftNoteTitle,
      });
      return;
    }

    const chatId = target.chatId;
    if (chatId === undefined) {
      setState({ status: "draft", key: target.key });
      return;
    }
    const focusMessageId =
      target.kind === "fork" ? target.messageId : undefined;
    const cached = chatCacheRef.current.get(chatId);
    if (cached !== undefined) {
      setState({
        status: "conversation",
        key: target.key,
        entry: cached,
        focusMessageId,
      });
      return;
    }
    setState({ status: "loading", key: target.key });
    const timer = setTimeout(() => {
      void api.chats.get({ id: chatId }).then(
        (loaded) => {
          const entry: ConversationCacheEntry = {
            chat: loaded.chat,
            messages: loaded.messages,
          };
          chatCacheRef.current.set(chatId, entry);
          if (requestSeqRef.current !== seq) return;
          setState({
            status: "conversation",
            key: target.key,
            entry,
            focusMessageId,
          });
        },
        () => {
          if (requestSeqRef.current !== seq) return;
          setState({
            status: "error",
            key: target.key,
            message: "会話のプレビューを読み込めませんでした。",
          });
        },
      );
    }, PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [api, target]);

  // 分岐点プレビューの該当回答へスクロールする
  useEffect(() => {
    if (state.status !== "conversation" || state.focusMessageId === undefined) {
      return;
    }
    highlightedRef.current?.scrollIntoView({
      block: "center",
      behavior: "instant",
    });
  }, [state]);

  const taskEvents =
    state.status === "conversation"
      ? shownTaskEvents(state.entry.messages)
      : undefined;
  return (
    <section
      ref={overlayRef}
      aria-label="グラフ項目のプレビュー"
      onMouseEnter={onEnter}
      onMouseLeave={onLeave}
      data-graph-preview
      data-graph-preview-kind={target.kind}
      data-graph-preview-key={target.key}
      className="absolute inset-0 z-20 flex min-h-0 flex-col bg-background"
    >
      <div className="flex shrink-0 items-stretch border-b bg-muted/50">
        <button
          type="button"
          onClick={() => onSelect(target.key)}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-4 py-2 text-left text-xs hover:bg-muted"
        >
          <Eye className="size-3.5 shrink-0 text-primary" aria-hidden />
          <span className="shrink-0 rounded border bg-background px-1.5 py-0.5 font-medium text-[11px]">
            {KIND_LABELS[target.kind]}
          </span>
          <span className="min-w-0 flex-1 truncate font-medium text-foreground">
            {target.label}
          </span>
          <span className="shrink-0 text-muted-foreground">
            プレビュー（クリックまたはEnterで移動）
          </span>
        </button>
        <button
          type="button"
          aria-label="プレビューを閉じる"
          title="プレビューを閉じる（Esc）"
          onClick={onClose}
          className="flex shrink-0 items-center justify-center px-3 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div
        key={target.key}
        className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
      >
        {state.status === "loading" && (
          <p
            role="status"
            className="py-8 text-center text-muted-foreground text-sm"
          >
            プレビューを読み込み中…
          </p>
        )}
        {state.status === "error" && (
          <p role="alert" className="py-8 text-center text-destructive text-sm">
            {state.message}
          </p>
        )}
        {state.status === "draft" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-3">
            <p className="text-muted-foreground text-sm">
              まだ送信されていないサイドチャット（下書き）です。
            </p>
            {state.noteTitle !== undefined && state.noteTitle !== "" && (
              <p className="text-sm">
                対象のノート:{" "}
                <span className="font-medium">{state.noteTitle}</span>
              </p>
            )}
            {state.quote !== undefined && (
              <QuoteBlock text={state.quote.text} />
            )}
          </div>
        )}
        {state.status === "wiki" && (
          <article className="mx-auto flex max-w-3xl flex-col gap-3">
            <h2 className="font-semibold text-xl">{state.page.title}</h2>
            {state.page.aliases.length > 0 && (
              <p className="text-muted-foreground text-xs">
                別名: {state.page.aliases.join(" / ")}
              </p>
            )}
            {state.page.body.trim() === "" ? (
              <p className="text-muted-foreground text-sm">
                本文はまだありません。
              </p>
            ) : (
              <Markdown text={state.page.body} />
            )}
          </article>
        )}
        {state.status === "conversation" && (
          <div className="mx-auto flex max-w-3xl flex-col gap-4">
            {state.entry.messages.length === 0 ? (
              <p className="py-8 text-center text-muted-foreground text-sm">
                メッセージはまだありません。
              </p>
            ) : (
              state.entry.messages.map((message) => {
                const isHighlighted =
                  state.focusMessageId !== undefined &&
                  message.id === state.focusMessageId;
                const text = textPartsOf(message);
                const note =
                  message.role === "assistant"
                    ? threadNoteOf(message.parts) &&
                      (taskEvents?.notes.get(message) ?? null)
                    : undefined;
                // 自動の報告の知らせで出す出来事だけの記録
                if (note === null) return null;
                const event =
                  message.role === "user" &&
                  senderOf(message.parts)?.by === "event";
                const typedParts = message.parts as readonly {
                  type: string;
                  data?: unknown;
                }[];
                const quotes =
                  message.role === "user" ? quotesOf(typedParts) : [];
                const refs =
                  message.role === "user" ? noteRefsOf(typedParts) : [];
                if (
                  message.role === "assistant" &&
                  note === undefined &&
                  text === ""
                ) {
                  return null;
                }
                return (
                  <div
                    key={message.id}
                    ref={isHighlighted ? highlightedRef : undefined}
                    data-preview-message-id={message.id}
                    data-preview-highlighted={
                      isHighlighted ? "true" : undefined
                    }
                    className={cn(
                      "flex flex-col gap-2",
                      message.role === "user" && !event
                        ? "items-end"
                        : "items-start",
                      isHighlighted &&
                        "rounded-lg bg-amber-50/60 p-3 ring-2 ring-amber-400 dark:bg-amber-950/30",
                    )}
                  >
                    {event ? (
                      <div className="w-full">
                        <TaskEventItem shown={taskEvents?.events.get(message)}>
                          {text}
                        </TaskEventItem>
                      </div>
                    ) : message.role === "user" ? (
                      <div className="flex max-w-[85%] flex-col items-end gap-1.5">
                        {refs.map((ref) => (
                          <NoteRefBlock key={ref.pageId} note={ref} />
                        ))}
                        {quotes.map((quote) => (
                          <QuoteBlock
                            key={`${message.id}-${quote.text.slice(0, 80)}`}
                            text={quote.text}
                          />
                        ))}
                        {text !== "" && (
                          <div className="whitespace-pre-wrap rounded-2xl bg-muted px-4 py-2.5 text-sm">
                            {text}
                          </div>
                        )}
                      </div>
                    ) : note !== undefined ? (
                      <div className="w-full">
                        <ThreadNoteItem
                          data={note}
                          delivered={false}
                          onOpenSource={undefined}
                        />
                      </div>
                    ) : (
                      <div className="w-full min-w-0 text-sm">
                        <Markdown
                          text={text}
                          codexDirectives={
                            isCodexAnswer(message)
                              ? { streaming: false }
                              : undefined
                          }
                          citations={
                            (
                              message.metadata as
                                | { citations?: { sources?: CitationSource[] } }
                                | undefined
                            )?.citations?.sources
                          }
                          wikiLinks={{
                            href: (pageId) => `#wiki-${pageId}`,
                            onOpen: () => {},
                          }}
                        />
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}
      </div>
    </section>
  );
};
