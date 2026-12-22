import * as DialogPrimitive from "@radix-ui/react-dialog";
import { type ComponentProps, type ReactNode, useRef } from "react";
import { cn } from "../../lib/utils.ts";
import { useColumnDocument } from "../column-window.tsx";
import { HelpTooltip } from "./help-tooltip.tsx";

/** 確認ダイアログ（shadcn/ui の Dialog を簡略化したもの）。 */
export const Dialog = ({
  open,
  onOpenChange,
  title,
  description,
  help,
  headerAction,
  trigger,
  children,
  className,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onEscapeKeyDown,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  /** 機能の説明。確認や警告には description を使う。 */
  help?: ReactNode;
  /** タイトル行の右端に置く操作ボタン。 */
  headerAction?: ReactNode;
  /** ダイアログを開くボタン。閉じるとフォーカスがここに戻る。 */
  trigger?: ReactNode;
  children?: ReactNode;
  className?: string;
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
  onEscapeKeyDown?: (event: KeyboardEvent) => void;
}) => {
  const popupDocument = useColumnDocument();
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      {trigger !== undefined && (
        <DialogPrimitive.Trigger asChild>{trigger}</DialogPrimitive.Trigger>
      )}
      <DialogPrimitive.Portal container={popupDocument?.body ?? null}>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/50" />
        <DialogPrimitive.Content
          onCloseAutoFocus={onCloseAutoFocus}
          onEscapeKeyDown={onEscapeKeyDown}
          {...(description === undefined
            ? { "aria-describedby": undefined }
            : {})}
          onOpenAutoFocus={
            onOpenAutoFocus ??
            (help === undefined
              ? undefined
              : (event) => {
                  event.preventDefault();
                  heading.current?.focus();
                })
          }
          className={cn(
            // 画面より高くなったら（環境の設定など）、中身をスクロールして操作ボタンまで届くようにする
            "fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-full max-w-lg -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-lg border bg-background p-6 shadow-lg",
            className,
          )}
        >
          <div className="flex items-center gap-2">
            <DialogPrimitive.Title
              ref={heading}
              tabIndex={help === undefined ? undefined : -1}
              className="font-semibold text-lg outline-none"
            >
              {title}
            </DialogPrimitive.Title>
            {help !== undefined && (
              <HelpTooltip label={title}>{help}</HelpTooltip>
            )}
            {headerAction !== undefined && (
              <div className="ml-auto flex items-center gap-1">
                {headerAction}
              </div>
            )}
          </div>
          {description !== undefined && (
            <DialogPrimitive.Description className="text-muted-foreground text-sm">
              {description}
            </DialogPrimitive.Description>
          )}
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
};

export const DialogFooter = ({
  className,
  ...props
}: ComponentProps<"div">) => (
  <div className={cn("flex justify-end gap-2", className)} {...props} />
);
