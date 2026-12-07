import { CircleHelp } from "lucide-react";
import type { ReactNode } from "react";
import { Tooltip } from "./tooltip.tsx";

/** 機能の説明を見出しや入力欄の横から開く。 */
export const HelpTooltip = ({
  label,
  children,
  descriptionId,
}: {
  label: string;
  children: ReactNode;
  descriptionId?: string | undefined;
}) => (
  <Tooltip
    label={`${label}の説明`}
    descriptionId={descriptionId}
    triggerClassName="inline-flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
    triggerContent={<CircleHelp className="size-4" aria-hidden />}
  >
    {children}
  </Tooltip>
);
