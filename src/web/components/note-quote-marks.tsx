import {
  type MouseEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { type NoteQuote, noteQuotesOf } from "../lib/note-quotes.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  createQuoteHighlighter,
  isGeneratingStatus,
} from "../lib/quote-highlight.ts";
import { findQuoteRange } from "../lib/quote-range.ts";
import {
  lineRectAt,
  quoteAtPoint,
  SideQuotePreview,
} from "./side-quote-preview.tsx";

/** ノートの本文に、引用して質問した範囲の下線を引くための設定（#359）。 */
export type NoteQuoteMarks = {
  api: ApiClient;
  /** ノートについての会話のタスク。 */
  taskId: string;
  /** サイドチャットで質問・回答があるたびに変わる値（質問を読み直す）。 */
  revision?: number | undefined;
  /** 下線を押したとき、ノートについての会話（サイドチャット）を開く。 */
  onOpen?: ((chatId: string) => void) | undefined;
};

/** 生成中の質問があるあいだ、会話を読み直す間隔。 */
const POLL_MS = 1500;
/** 質問を送った直後は会話ができるまで時間がかかるので、生成中でなくても何度か読み直す。 */
const POLL_TIMES_AFTER_ACTIVITY = 5;

type ConversationQuote = NoteQuote & { chatId: string };
type Entry = Omit<ConversationQuote, "range" | "text" | "messageId"> & {
  range: Range;
};

/**
 * ノートの本文の、引用して質問した範囲（#359）。メインのチャットの回答と同じく紫の破線を引き、
 * 回答の生成中は生成中の下線にする。ポインターを重ねると質問をプレビューし、押すとノートについての
 * 会話を開く。body はノートの本文（`[data-wiki-page-body]`）を含む要素。
 * 返した handlers を body に付け、preview を描画する。
 */
export const useNoteQuoteMarks = (
  marks: NoteQuoteMarks | undefined,
  pageId: string,
  body: RefObject<HTMLElement | null>,
  text: string,
): {
  handlers: {
    onMouseMove: (event: MouseEvent) => void;
    onMouseLeave: () => void;
    onClick: (event: MouseEvent) => void;
  };
  hovering: boolean;
  preview: ReactNode;
} => {
  const api = marks?.api;
  const taskId = marks?.taskId;
  const revision = marks?.revision ?? 0;
  const [loaded, setLoaded] = useState<{
    pageId: string;
    quotes: ConversationQuote[];
  }>();
  const firstRevision = useRef(revision);
  useEffect(() => {
    if (api === undefined || taskId === undefined) {
      setLoaded(undefined);
      return;
    }
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let times = 0;
    const minTimes =
      revision === firstRevision.current ? 1 : POLL_TIMES_AFTER_ACTIVITY;
    const load = async () => {
      times++;
      const result = await api.wiki
        .quoteQuestions({ taskId, pageId })
        .catch(() => undefined);
      if (!active) return;
      if (result !== undefined) {
        const quotes = result.flatMap(({ chat, messages }) =>
          noteQuotesOf(pageId, chat, messages).map((quote) => ({
            ...quote,
            chatId: chat.id,
          })),
        );
        setLoaded((current) =>
          current?.pageId === pageId &&
          JSON.stringify(current.quotes) === JSON.stringify(quotes)
            ? current
            : { pageId, quotes },
        );
      }
      const busy = result?.some(({ chat }) => isGeneratingStatus(chat.status));
      if (busy || times < minTimes) {
        timer = setTimeout(() => void load(), POLL_MS);
      }
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [api, taskId, pageId, revision]);

  const entries = useRef<Entry[]>([]);
  const [hovered, setHovered] = useState<{
    question: string;
    left: number;
    top: number;
    bottom: number;
  }>();
  const quoteKey = JSON.stringify(
    loaded?.pageId === pageId ? loaded.quotes : [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: 本文が変わったら（空から書いたときなど）引き直す
  useEffect(() => {
    const root = body.current?.querySelector("[data-wiki-page-body]");
    if (root == null || !("highlights" in CSS)) return;
    const quotes = JSON.parse(quoteKey) as ConversationQuote[];
    const highlighter = createQuoteHighlighter(root);
    let frame = 0;
    const update = () => {
      frame = 0;
      entries.current = quotes.flatMap((quote) => {
        const range = findQuoteRange(root, quote);
        return range === undefined
          ? []
          : [
              {
                range,
                question: quote.question,
                generating: quote.generating,
                chatId: quote.chatId,
              },
            ];
      });
      highlighter.set(entries.current);
    };
    update();
    // 用語のリンクや編集で本文の DOM が変わったら引き直す
    const observer = new MutationObserver(() => {
      if (frame === 0) frame = requestAnimationFrame(update);
    });
    if (quotes.length > 0) {
      observer.observe(root, {
        subtree: true,
        childList: true,
        characterData: true,
      });
    }
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      entries.current = [];
      highlighter.clear();
      setHovered(undefined);
    };
  }, [body, quoteKey, text]);

  // スクロールしたら、プレビューを閉じる（下線の位置からずれるため）
  const hovering = hovered !== undefined;
  useEffect(() => {
    if (!hovering) return;
    const hide = () => setHovered(undefined);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [hovering]);

  const onOpen = marks?.onOpen;
  return {
    handlers: {
      onMouseMove: (event) => {
        const entry = quoteAtPoint(
          entries.current,
          event.clientX,
          event.clientY,
        );
        if (entry === undefined) {
          if (hovered !== undefined) setHovered(undefined);
          return;
        }
        const rect = lineRectAt(entry.range, event.clientX, event.clientY);
        if (
          hovered?.question === entry.question &&
          hovered.top === rect.top &&
          hovered.left === rect.left
        ) {
          return;
        }
        setHovered({ question: entry.question, ...rect });
      },
      onMouseLeave: () => setHovered(undefined),
      onClick: (event) => {
        // 文字を選んでいる途中のクリックや、用語のリンクのクリックでは開かない
        if (window.getSelection()?.isCollapsed === false) return;
        if (
          event.target instanceof Element &&
          event.target.closest("button, a") !== null
        ) {
          return;
        }
        const entry = quoteAtPoint(
          entries.current,
          event.clientX,
          event.clientY,
        );
        if (onOpen !== undefined && entry !== undefined) {
          setHovered(undefined);
          onOpen(entry.chatId);
        }
      },
    },
    hovering,
    preview:
      hovered === undefined || onOpen === undefined ? null : (
        <SideQuotePreview chatId={`note:${pageId}`} {...hovered} />
      ),
  };
};
