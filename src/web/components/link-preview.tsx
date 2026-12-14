import { PanelsTopLeft } from "lucide-react";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { LinkPreview } from "../../links/preview.ts";
import { loadLinkPreview, peekLinkPreview } from "../lib/link-preview-cache.ts";
import type { ApiClient } from "../lib/orpc.ts";
import type { FocusOpenTab } from "../lib/use-open-chrome-tabs.ts";
import { cn } from "../lib/utils.ts";

type PreviewState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; preview: LinkPreview }
  | { status: "unavailable" };

const HOVER_OPEN_DELAY_MS = 250;
const HOVER_CLOSE_DELAY_MS = 180;
const POPOVER_WIDTH = 320;
const POPOVER_GAP = 8;

/** 同時に 2 つのプレビューが重ならないよう、新しく開いたときに他を閉じる。 */
const previewListeners = new Set<(openedId: string) => void>();
const notifyPreviewOpened = (openedId: string) => {
  for (const listener of previewListeners) {
    listener(openedId);
  }
};

type Position = { top: number; left: number; placement: "above" | "below" };

const computePosition = (anchor: HTMLElement): Position => {
  const rect = anchor.getBoundingClientRect();
  const spaceBelow = window.innerHeight - rect.bottom;
  const placement: "above" | "below" =
    spaceBelow >= 160 || spaceBelow >= rect.top ? "below" : "above";
  const top =
    placement === "below" ? rect.bottom + POPOVER_GAP : rect.top - POPOVER_GAP;
  const left = Math.min(
    Math.max(8, rect.left),
    Math.max(8, window.innerWidth - POPOVER_WIDTH - 8),
  );
  return { top, left, placement };
};

/**
 * 関連リンクにホバーまたはキーボードフォーカスしたとき、リンク先のタイトルと短い概要を
 * ポップオーバーでプレビュー表示する（#405）。
 * プレビューの成否や読み込み状態にかかわらず、リンクのクリックで常にリンク先を開ける。
 */
export const RelatedLinkWithPreview = ({
  api,
  url,
  description,
  className,
  linkClassName,
  focusTab,
  children,
}: {
  api: ApiClient;
  url: string;
  description?: string | null | undefined;
  className?: string | undefined;
  linkClassName?: string | undefined;
  focusTab?: FocusOpenTab | undefined;
  children: ReactNode;
}) => {
  const savedDescription = description?.trim() || null;
  const [open, setOpen] = useState(false);
  const [position, setPosition] = useState<Position>();
  const [state, setState] = useState<PreviewState>({ status: "idle" });
  const anchor = useRef<HTMLAnchorElement>(null);
  const wrapper = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const popoverId = useId();

  useEffect(() => () => clearTimeout(timer.current), []);

  useEffect(() => {
    const onOtherOpened = (openedId: string) => {
      if (openedId !== popoverId) {
        clearTimeout(timer.current);
        setOpen(false);
      }
    };
    previewListeners.add(onOtherOpened);
    return () => {
      previewListeners.delete(onOtherOpened);
    };
  }, [popoverId]);

  const openPreview = useCallback(() => {
    clearTimeout(timer.current);
    notifyPreviewOpened(popoverId);
    if (anchor.current !== null) {
      setPosition(computePosition(anchor.current));
    }
    const cached = savedDescription === null ? peekLinkPreview(url) : undefined;
    if (cached !== undefined) {
      setState(cached);
    }
    setOpen(true);
  }, [popoverId, savedDescription, url]);

  const scheduleOpen = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(openPreview, HOVER_OPEN_DELAY_MS);
  };

  const scheduleClose = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(false), HOVER_CLOSE_DELAY_MS);
  };

  useEffect(() => {
    if (!open || savedDescription !== null) return;
    const cached = peekLinkPreview(url);
    if (cached !== undefined) {
      setState(cached);
      return;
    }
    let cancelled = false;
    setState({ status: "loading" });
    void loadLinkPreview(api, url).then((result) => {
      if (!cancelled) setState(result);
    });
    return () => {
      cancelled = true;
    };
  }, [api, open, savedDescription, url]);

  useEffect(() => {
    if (!open) return;
    const reposition = () => {
      if (anchor.current !== null) {
        setPosition(computePosition(anchor.current));
      }
    };
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: リンクとプレビューをまとめてホバー・フォーカスの範囲にする
    <span
      ref={wrapper}
      className={cn("relative min-w-0", className)}
      onMouseEnter={scheduleOpen}
      onMouseLeave={scheduleClose}
      onBlur={(event) => {
        if (!wrapper.current?.contains(event.relatedTarget as Node | null)) {
          clearTimeout(timer.current);
          setOpen(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.preventDefault();
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <a
        ref={anchor}
        href={url}
        onClick={focusTab}
        target="_blank"
        rel="noopener noreferrer"
        aria-describedby={open ? popoverId : undefined}
        className={linkClassName}
        onFocus={openPreview}
      >
        {children}
        {focusTab && (
          <span
            title="Chrome で開いています（クリックでタブに移動）"
            className="shrink-0 text-primary"
          >
            <PanelsTopLeft
              role="img"
              aria-label="Chrome で開いています"
              className="size-3.5"
            />
          </span>
        )}
      </a>
      {open && position !== undefined && (
        <div
          id={popoverId}
          role="dialog"
          aria-label="リンクのプレビュー"
          className={cn(
            "fixed z-40 flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1.5 rounded-lg border bg-popover p-3 text-left text-popover-foreground text-sm shadow-lg",
            position.placement === "above" && "-translate-y-full",
          )}
          style={{ top: position.top, left: position.left }}
          onMouseEnter={() => clearTimeout(timer.current)}
          onMouseLeave={scheduleClose}
        >
          {savedDescription !== null ? (
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-muted-foreground text-xs leading-relaxed">
              {savedDescription}
            </p>
          ) : state.status === "loading" ? (
            <p role="status" className="text-muted-foreground text-xs">
              読み込み中…
            </p>
          ) : state.status === "unavailable" ? (
            <p className="text-muted-foreground text-xs">
              概要を取得できません
            </p>
          ) : state.status === "ready" ? (
            <>
              {state.preview.title !== null && (
                <p className="line-clamp-2 font-semibold leading-snug">
                  {state.preview.title}
                </p>
              )}
              <p className="line-clamp-4 text-muted-foreground text-xs leading-relaxed">
                {state.preview.summary}
              </p>
            </>
          ) : null}
          <p className="truncate text-[11px] text-muted-foreground/80">{url}</p>
        </div>
      )}
    </span>
  );
};
