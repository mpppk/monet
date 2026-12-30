import type { ReactNode } from "react";
import { pathForChat } from "../lib/route.ts";
import { cn } from "../lib/utils.ts";

export const WORKER_LINK_STYLE =
  "rounded-sm font-medium text-primary underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring";

/** 担当の会話を開くリンク。onOpenSide を渡すと、今の会話を残してサイドチャットで開く。 */
export const WorkerLink = ({
  chatId,
  title,
  description,
  className,
  onOpenSide,
  children,
}: {
  chatId: string;
  title?: string | undefined;
  /** 名前に続けて読み上げる補足。 */
  description?: string | undefined;
  className?: string | undefined;
  onOpenSide?: ((id: string) => void) | undefined;
  children: ReactNode;
}) => (
  <a
    href={pathForChat(chatId)}
    title={title}
    aria-description={description}
    className={cn(WORKER_LINK_STYLE, className)}
    onClick={(event) => {
      if (
        !onOpenSide ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      onOpenSide(chatId);
    }}
  >
    {children}
  </a>
);
