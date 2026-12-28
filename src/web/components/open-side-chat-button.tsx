import { ChevronRight } from "lucide-react";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

/** 会話をサイドチャットで開くボタン。右に開くことを示すので、行の右端に置く。 */
export const OpenSideChatButton = ({
  label,
  className,
  onClick,
}: {
  /** 読み上げ用の名前。 */
  label: string;
  className?: string | undefined;
  onClick: () => void;
}) => (
  <Tooltip
    asChild
    interactive={false}
    triggerContent={
      <Button
        variant="ghost"
        size="icon"
        className={cn("size-7", className)}
        aria-label={label}
        onClick={onClick}
      >
        <ChevronRight aria-hidden />
      </Button>
    }
  >
    サイドチャットで開く
  </Tooltip>
);
