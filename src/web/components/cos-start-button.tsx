import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";
import { DropdownMenu, type DropdownMenuItem } from "./ui/dropdown-menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

/**
 * 推奨アクションの「開始」。menu があれば、別の始め方を選ぶ ⌄ を右隣に一体で出す。
 * CoS が開始を登録した提案では押せなくし、根拠にした発言をツールチップで出す。
 * disabled のボタンはホバーにもフォーカスにも反応しないので、その間だけ aria-disabled で無効にする。
 */
export const CosStartButton = ({
  startedBy,
  disabled,
  describedBy,
  onClick,
  menu,
  children,
}: {
  /** CoS が開始の根拠にした利用者の発言。 */
  startedBy: string | undefined;
  disabled: boolean;
  describedBy: string | undefined;
  onClick: () => void;
  menu: { label: string; items: DropdownMenuItem[] } | undefined;
  children: ReactNode;
}) => {
  const registered = startedBy !== undefined;
  // menu の有無が変わってもボタンのフォーカスを保てるよう、常に同じ要素で囲む
  return (
    <div className="flex shrink-0">
      <Tooltip
        asChild
        enabled={registered}
        // すぐ下の「開始を取り消す」に重なっても押せるようにする
        interactive={false}
        triggerContent={
          <Button
            size="sm"
            variant="outline"
            className={cn(
              menu && "rounded-r-none focus-visible:z-10",
              registered &&
                "cursor-default opacity-50 hover:bg-background hover:text-inherit",
            )}
            {...(registered
              ? { "aria-disabled": true }
              : { disabled, onClick, "aria-describedby": describedBy })}
          >
            {children}
          </Button>
        }
      >
        <span className="block font-medium text-primary">CoS が開始を登録</span>
        根拠にしたあなたの発言「{startedBy}」
      </Tooltip>
      {menu && (
        <DropdownMenu
          label={menu.label}
          icon={<ChevronDown aria-hidden />}
          items={menu.items}
          triggerVariant="outline"
          triggerClassName="-ml-px h-8 w-7 rounded-l-none"
          disabled={disabled}
        />
      )}
    </div>
  );
};
