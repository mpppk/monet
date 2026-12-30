import {
  type ComponentProps,
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { cn } from "../../lib/utils.ts";
import { useColumnDocument } from "../column-window.tsx";
import { Button } from "./button.tsx";
import { useAnchored } from "./use-anchored.ts";

export type DropdownMenuItem = {
  label: string;
  icon?: ReactNode;
  onSelect: () => void;
  variant?: "default" | "destructive";
  /** 直前に区切り線を入れる。 */
  separatorBefore?: boolean;
  /** 押せないとき。title に理由を書く。 */
  disabled?: boolean;
  /** 項目の説明（押せない理由など）。 */
  title?: string;
  /** 右端に出すショートカット（例: ⌘Enter）。 */
  shortcut?: string;
  /** ラベルの横に添える短い補足（例: 既定）。 */
  badge?: string;
  /** 既定の操作など、少し強調して表示する。 */
  emphasis?: boolean;
};

/** ボタンから開くメニュー（WAI-ARIA の menu button パターン）。 */
export const DropdownMenu = ({
  label,
  icon,
  items,
  triggerClassName = "size-8",
  triggerVariant = "ghost",
  triggerSize = "icon",
  placement = "below",
  align = "end",
  menuLabel,
  disabled = false,
  floating = false,
}: {
  /** ボタンの名前（aria-label / title）。 */
  label: string;
  /** ボタンの中身（アイコン。バッジなど文字を出してもよい）。 */
  icon: ReactNode;
  items: DropdownMenuItem[];
  triggerClassName?: string;
  triggerVariant?: ComponentProps<typeof Button>["variant"];
  triggerSize?: ComponentProps<typeof Button>["size"];
  /** メニューをボタンの下・上のどちらに開くか。 */
  placement?: "below" | "above";
  /** メニューをボタンの右端（end）・左端（start）のどちらに揃えるか。 */
  align?: "start" | "end";
  /** メニューの名前。省くと label。 */
  menuLabel?: string;
  disabled?: boolean;
  /** スクロールする欄の中でも切れないよう、画面を基準に置く（上下は空きに合わせる）。 */
  floating?: boolean;
}) => {
  const [open, setOpen] = useState(false);
  const popupDocument = useColumnDocument();
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  useAnchored(open && floating, triggerRef, menuRef, align);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const focusItem = (index: number) => {
    const count = items.length;
    itemRefs.current[((index % count) + count) % count]?.focus();
  };

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    itemRefs.current[0]?.focus();
    // メニューの外を押したら閉じる
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const owner = popupDocument ?? document;
    owner.addEventListener("pointerdown", onPointerDown);
    return () => owner.removeEventListener("pointerdown", onPointerDown);
  }, [open, popupDocument]);

  const onMenuKeyDown = (event: KeyboardEvent) => {
    const current = itemRefs.current.indexOf(
      (popupDocument ?? document).activeElement as HTMLButtonElement,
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
        ref={triggerRef}
        variant={triggerVariant}
        size={triggerSize}
        className={triggerClassName}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        disabled={disabled}
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
          }
        }}
      >
        {icon}
      </Button>
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel ?? label}
          tabIndex={-1}
          className={cn(
            "z-50 flex min-w-44 flex-col rounded-md border bg-background p-1 shadow-md",
            floating
              ? "fixed text-foreground"
              : [
                  "absolute",
                  placement === "above" ? "bottom-full mb-1" : "top-full mt-1",
                  align === "start" ? "left-0" : "right-0",
                ],
          )}
          onKeyDown={onMenuKeyDown}
        >
          {items.map((item, index) => (
            <Fragment key={item.label}>
              {item.separatorBefore && (
                <hr className="-mx-1 my-1 h-px border-0 bg-border" />
              )}
              <button
                ref={(element) => {
                  itemRefs.current[index] = element;
                }}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-disabled={item.disabled === true ? true : undefined}
                title={item.title}
                className={cn(
                  "flex items-center gap-2 whitespace-nowrap rounded-sm px-2 py-1.5 text-left text-sm outline-none hover:bg-accent focus:bg-accent [&_svg]:size-4 [&_svg]:shrink-0",
                  item.emphasis === true && "font-medium",
                  item.variant === "destructive" && "text-destructive",
                  item.disabled === true &&
                    "cursor-not-allowed text-muted-foreground hover:bg-transparent",
                )}
                onClick={() => {
                  // 押せない項目は、理由（title）を読めるようにフォーカスだけ受ける
                  if (item.disabled === true) return;
                  // 開いたダイアログが閉じたとき、フォーカスがボタンに戻るようにする
                  close(true);
                  item.onSelect();
                }}
              >
                {item.icon}
                {item.label}
                {item.badge !== undefined && (
                  <span className="rounded bg-muted px-1 py-0.5 font-normal text-[10px] text-muted-foreground">
                    {item.badge}
                  </span>
                )}
                {item.shortcut !== undefined && (
                  <kbd className="ml-auto pl-4 font-sans text-muted-foreground text-xs">
                    {item.shortcut}
                  </kbd>
                )}
              </button>
            </Fragment>
          ))}
        </div>
      )}
    </div>
  );
};
