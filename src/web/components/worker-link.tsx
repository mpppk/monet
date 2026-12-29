import type { ReactNode } from "react";
import { pathForChat } from "../lib/route.ts";

/** 推奨アクションの名前から、担当の会話を開くリンク。 */
export const WorkerLink = ({
  chatId,
  children,
}: {
  chatId: string;
  children: ReactNode;
}) => (
  <a
    href={pathForChat(chatId)}
    className="rounded-sm font-medium text-primary underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-current focus-visible:outline-2 focus-visible:outline-ring"
  >
    {children}
  </a>
);
