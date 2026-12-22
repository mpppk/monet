import {
  ArrowLeft,
  ChevronRight,
  GitBranch,
  History,
  MessageCircle,
  MessageSquarePlus,
  Sparkles,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";
import { Button } from "./ui/button.tsx";

/**
 * 「このノートについて質問」メニューの選択肢（#557）。
 * 使える行き先だけを渡す（使えない行き先は undefined にする）。
 */
export type AskNoteActions = {
  /** ノートを参照する新しいチャット（サイドチャット）を開く。 */
  onAskNew?: (() => void) | undefined;
  continueActions?:
    | readonly { id?: string; label: string; onSelect: () => void }[]
    | undefined;
  /** 現在開いている会話に絞らない全質問履歴（#1083）。 */
  historyActions?:
    | readonly { id: string; label: string; onSelect: () => void }[]
    | undefined;
  /** ノートの参照を開いた元の会話の末尾に続ける入力欄を開く。 */
  onAskAppend?: (() => void) | undefined;
  /** ノートの参照を開いた回答を起点に分岐の入力欄を開く。 */
  onAskBranch?: (() => void) | undefined;
  /** 分岐点は分かっているが一時的に分岐できない理由（生成中など）。 */
  branchDisabledReason?: string | undefined;
};

/** AskNoteActions に表示すべき選択肢が 1 つ以上あるか。 */
export const hasAskNoteActions = (
  actions: AskNoteActions | undefined,
): boolean =>
  actions !== undefined &&
  (actions.onAskNew !== undefined ||
    (actions.continueActions?.length ?? 0) > 0 ||
    (actions.historyActions?.length ?? 0) > 0 ||
    actions.onAskAppend !== undefined ||
    actions.onAskBranch !== undefined ||
    actions.branchDisabledReason !== undefined);

type MenuEntry = {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: (() => void) | undefined;
  disabled?: boolean;
  title?: string;
  submenu?: "history" | "back";
};

/**
 * 「このノートについて質問」ボタンと、質問先を選ぶメニュー（#557）。
 * 行き先を選ぶと、メニューを閉じて移動先の入力欄にフォーカスする（ボタンへは戻さない）。
 */
export const AskNoteMenu = ({
  actions,
  label = "このノートについて質問",
  triggerRef,
  onOpen,
  align = "end",
}: {
  actions: AskNoteActions;
  label?: string;
  /** 閉じたときなど外からボタンにフォーカスを戻したいときに渡す。 */
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  /** 履歴を開く前に、最新の会話タイトルなどを取り直す。 */
  onOpen?: (() => void) | undefined;
  align?: "start" | "end";
}) => {
  const [open, setOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const restoreHistoryFocus = useRef(false);
  const popupDocument = useColumnDocument();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const buttonRef = triggerRef ?? internalTriggerRef;
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const rootItems: MenuEntry[] = [];
  if (actions.onAskNew !== undefined) {
    rootItems.push({
      id: "new",
      label: "新しいチャットで質問",
      icon: <Sparkles className="size-4 shrink-0" aria-hidden />,
      onSelect: actions.onAskNew,
      title: "ノートを参照するサイドチャットを開きます",
    });
  }
  for (const action of actions.continueActions ?? []) {
    rootItems.push({
      ...action,
      id: `continue:${action.id ?? action.label}`,
      icon: <MessageCircle className="size-4 shrink-0" aria-hidden />,
    });
  }
  const history = actions.historyActions ?? [];
  if (history.length > 0) {
    rootItems.push({
      id: "history",
      label: "質問の履歴を開く",
      icon: <History className="size-4 shrink-0" aria-hidden />,
      onSelect: history.length === 1 ? history[0]?.onSelect : undefined,
      title:
        history.length === 1
          ? history[0]?.label
          : "すべての質問会話を表示します",
      ...(history.length > 1 ? { submenu: "history" as const } : {}),
    });
  }
  if (actions.onAskAppend !== undefined) {
    rootItems.push({
      id: "append",
      label: "元のチャットに追加",
      icon: <MessageSquarePlus className="size-4 shrink-0" aria-hidden />,
      onSelect: actions.onAskAppend,
      title: "元の会話の末尾に続けて質問します",
    });
  }
  if (
    actions.onAskBranch !== undefined ||
    actions.branchDisabledReason !== undefined
  ) {
    rootItems.push({
      id: "branch",
      label: "元のチャットから分岐",
      icon: <GitBranch className="size-4 shrink-0" aria-hidden />,
      onSelect: actions.onAskBranch,
      disabled: actions.onAskBranch === undefined,
      title:
        actions.branchDisabledReason ??
        "参照を開いた回答を起点に、分岐して質問します",
    });
  }

  const items: MenuEntry[] = historyOpen
    ? [
        {
          id: "history-back",
          label: "質問先に戻る",
          icon: <ArrowLeft className="size-4 shrink-0" aria-hidden />,
          onSelect: undefined,
          submenu: "back",
        },
        ...history.map((action) => ({
          ...action,
          id: `history:${action.id}`,
          icon: <MessageCircle className="size-4 shrink-0" aria-hidden />,
        })),
      ]
    : rootItems;

  const focusItem = (index: number) => {
    const count = items.length;
    if (count === 0) return;
    itemRefs.current[((index % count) + count) % count]?.focus();
  };

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setHistoryOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  const selectItem = (item: MenuEntry | undefined) => {
    if (item === undefined || item.disabled === true) return;
    if (item.submenu === "history") {
      setHistoryOpen(true);
      return;
    }
    if (item.submenu === "back") {
      restoreHistoryFocus.current = true;
      setHistoryOpen(false);
      return;
    }
    close(false);
    item.onSelect?.();
  };

  // 戻るときだけ履歴を指していた場所にフォーカスを戻す。タイトル更新だけではフォーカスを動かさない。
  const historyIndex = useRef(-1);
  historyIndex.current = rootItems.findIndex((item) => item.id === "history");
  useEffect(() => {
    if (!open) return;
    const index = restoreHistoryFocus.current
      ? historyIndex.current
      : historyOpen
        ? 1
        : 0;
    restoreHistoryFocus.current = false;
    const menu = menuRef.current;
    const item = itemRefs.current[Math.max(index, 0)];
    if (menu !== null) {
      menu.scrollTop =
        item === null || item === undefined
          ? 0
          : Math.max(0, item.offsetTop + item.offsetHeight - menu.clientHeight);
    }
    item?.focus({ preventScroll: true });
  }, [open, historyOpen]);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setHistoryOpen(false);
      }
    };
    const owner = rootRef.current?.ownerDocument ?? popupDocument ?? document;
    owner.addEventListener("pointerdown", onPointerDown);
    return () => owner.removeEventListener("pointerdown", onPointerDown);
  }, [open, popupDocument]);

  useLayoutEffect(() => {
    const root = rootRef.current;
    const menu = menuRef.current;
    if (!open || root === null || menu === null) return;
    const owner = (popupDocument ?? root.ownerDocument).defaultView ?? window;
    const column = root.closest("[data-column]");
    const stack = root.closest("[data-column-stack]");
    const place = () => {
      const anchor = root.getBoundingClientRect();
      const bounds = column?.getBoundingClientRect();
      const viewport = stack?.getBoundingClientRect();
      const left = Math.max(0, bounds?.left ?? 0, viewport?.left ?? 0) + 4;
      const right =
        Math.min(
          owner.innerWidth,
          bounds?.right ?? owner.innerWidth,
          viewport?.right ?? owner.innerWidth,
        ) - 4;
      const available = Math.max(0, right - left);
      const top = Math.max(0, bounds?.top ?? 0, viewport?.top ?? 0);
      const bottom = Math.min(
        owner.innerHeight,
        bounds?.bottom ?? owner.innerHeight,
        viewport?.bottom ?? owner.innerHeight,
      );
      const below = bottom - anchor.bottom - 8;
      const above = anchor.top - top - 8;
      const flip = below < 160 && above > below;
      menu.style.maxHeight = `${Math.max(48, Math.min(360, flip ? above : below))}px`;
      menu.style.top = flip ? "auto" : "100%";
      menu.style.bottom = flip ? "100%" : "auto";
      menu.style.minWidth = `${Math.min(208, available)}px`;
      menu.style.maxWidth = `${Math.min(352, available)}px`;
      const width = menu.getBoundingClientRect().width;
      const aligned = align === "start" ? anchor.left : anchor.right - width;
      menu.style.left = `${Math.max(left, Math.min(aligned, right - width)) - anchor.left}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(menu);
    owner.addEventListener("resize", place);
    owner.addEventListener("scroll", place, true);
    return () => {
      observer.disconnect();
      owner.removeEventListener("resize", place);
      owner.removeEventListener("scroll", place, true);
    };
  }, [align, open, popupDocument]);

  if (items.length === 0) return null;

  const onMenuKeyDown = (event: KeyboardEvent) => {
    const current = itemRefs.current.indexOf(
      (rootRef.current?.ownerDocument ?? popupDocument ?? document)
        .activeElement as HTMLButtonElement,
    );
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focusItem(current + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focusItem(current - 1);
        break;
      case "Home":
        event.preventDefault();
        focusItem(0);
        break;
      case "End":
        event.preventDefault();
        focusItem(items.length - 1);
        break;
      case "ArrowRight":
        if (items[current]?.submenu === "history") {
          event.preventDefault();
          selectItem(items[current]);
        }
        break;
      case "ArrowLeft":
        if (historyOpen) {
          event.preventDefault();
          restoreHistoryFocus.current = true;
          setHistoryOpen(false);
        }
        break;
      case "Escape":
        event.preventDefault();
        close(true);
        break;
      case "Tab":
        close(false);
        break;
    }
  };

  return (
    <div ref={rootRef} className="relative">
      <Button
        ref={buttonRef}
        aria-label={label}
        title={label}
        variant="outline"
        size="sm"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => {
          if (open) close(false);
          else {
            onOpen?.();
            setOpen(true);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            if (!open) onOpen?.();
            setOpen(true);
          }
        }}
      >
        <MessageCircle className="size-3.5" aria-hidden />
      </Button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={historyOpen ? "質問の履歴を開く" : "質問先を選択"}
          tabIndex={-1}
          className="absolute top-full z-50 mt-1 flex w-max flex-col overflow-y-auto overscroll-contain rounded-md border bg-background p-1 shadow-md"
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <button
              key={item.id}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled === true ? true : undefined}
              aria-haspopup={item.submenu === "history" ? "menu" : undefined}
              title={item.title}
              className={cn(
                "flex shrink-0 items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus:bg-accent",
                item.disabled === true &&
                  "cursor-not-allowed text-muted-foreground hover:bg-transparent",
              )}
              onClick={() => selectItem(item)}
            >
              {item.icon}
              <span className="min-w-0 flex-1 break-words">{item.label}</span>
              {item.submenu === "history" && (
                <ChevronRight aria-hidden className="size-3.5 shrink-0" />
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
