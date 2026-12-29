import type { ReactNode } from "react";
import { Button } from "./ui/button.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

/**
 * 推奨アクションの「開始」。CoS が開始を登録した提案では押せなくし、根拠にした発言をツールチップで出す。
 * disabled のボタンはホバーにもフォーカスにも反応しないので、その間だけ aria-disabled で無効にする。
 */
export const CosStartButton = ({
  startedBy,
  disabled,
  describedBy,
  onClick,
  children,
}: {
  /** CoS が開始の根拠にした利用者の発言。 */
  startedBy: string | undefined;
  disabled: boolean;
  describedBy: string | undefined;
  onClick: () => void;
  children: ReactNode;
}) => {
  const registered = startedBy !== undefined;
  return (
    <Tooltip
      asChild
      enabled={registered}
      triggerContent={
        <Button
          size="sm"
          variant="outline"
          {...(registered
            ? {
                "aria-disabled": true,
                className:
                  "cursor-default opacity-50 hover:bg-background hover:text-inherit",
              }
            : {
                disabled,
                onClick,
                // undefined を渡すと、Tooltip が付ける説明を消してしまう
                ...(describedBy ? { "aria-describedby": describedBy } : {}),
              })}
        >
          {children}
        </Button>
      }
    >
      <span className="block font-medium text-primary">CoS が開始を登録</span>
      根拠にしたあなたの発言「{startedBy}」
    </Tooltip>
  );
};
