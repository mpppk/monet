import {
  GitBranch,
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
    | readonly { label: string; onSelect: () => void }[]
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
    actions.onAskAppend !== undefined ||
    actions.onAskBranch !== undefined ||
    actions.branchDisabledReason !== undefined);

type MenuEntry = {
  label: string;
  icon: ReactNode;
  onSelect: (() => void) | undefined;
  disabled?: boolean;
  title?: string;
};

/**
 * 「このノートについて質問」ボタンと、質問先を選ぶメニュー（#557）。
 * 行き先を選ぶと、メニューを閉じて移動先の入力欄にフォーカスする（ボタンへは戻さない）。
 */
export const AskNoteMenu = ({
  actions,
  label = "このノートについて質問",
  triggerRef,
  align = "end",
}: {
  actions: AskNoteActions;
  label?: string;
  /** 閉じたときなど外からボタンにフォーカスを戻したいときに渡す。 */
  triggerRef?: RefObject<HTMLButtonElement | null> | undefined;
  align?: "start" | "end";
}) => {
  const [open, setOpen] = useState(false);
  const popupDocument = useColumnDocument();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const internalTriggerRef = useRef<HTMLButtonElement>(null);
  const buttonRef = triggerRef ?? internalTriggerRef;
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const items: MenuEntry[] = [];
  if (actions.onAskNew !== undefined) {
    items.push({
      label: "新しいチャットで質問",
      icon: <Sparkles className="size-4 shrink-0" aria-hidden />,
      onSelect: actions.onAskNew,
      title: "ノートを参照するサイドチャットを開きます",
    });
  }
  for (const action of actions.continueActions ?? []) {
    items.push({
      ...action,
      icon: <MessageCircle className="size-4 shrink-0" aria-hidden />,
    });
  }
  if (actions.onAskAppend !== undefined) {
    items.push({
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
    items.push({
      label: "元のチャットから分岐",
      icon: <GitBranch className="size-4 shrink-0" aria-hidden />,
      onSelect: actions.onAskBranch,
      disabled: actions.onAskBranch === undefined,
      title:
        actions.branchDisabledReason ??
        "参照を開いた回答を起点に、分岐して質問します",
    });
  }

  const focusItem = (index: number) => {
    const count = items.length;
    if (count === 0) return;
    itemRefs.current[((index % count) + count) % count]?.focus();
  };

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) buttonRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus({ preventScroll: true });
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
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
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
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
          aria-label="質問先を選択"
          tabIndex={-1}
          className="absolute top-full z-50 mt-1 flex w-max flex-col rounded-md border bg-background p-1 shadow-md"
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <button
              key={item.label}
              ref={(element) => {
                itemRefs.current[index] = element;
              }}
              type="button"
              role="menuitem"
              tabIndex={-1}
              aria-disabled={item.disabled === true ? true : undefined}
              title={item.title}
              className={cn(
                "flex items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus:bg-accent",
                item.disabled === true &&
                  "cursor-not-allowed text-muted-foreground hover:bg-transparent",
              )}
              onClick={() => {
                if (item.disabled === true) return;
                close(false);
                item.onSelect?.();
              }}
            >
              {item.icon}
              <span className="min-w-0 break-words">{item.label}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
