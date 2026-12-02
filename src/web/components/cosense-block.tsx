import { Fragment, useMemo } from "react";
import { CodeBlockCopyButton, type CustomRendererProps } from "streamdown";
import {
  type CosenseInline,
  type CosenseListItem,
  parseCosense,
} from "../lib/cosense.ts";
import { cn } from "../lib/utils.ts";

const renderInlines = (inlines: readonly CosenseInline[]) =>
  inlines.map((part, index) => (
    // biome-ignore lint/suspicious/noArrayIndexKey: 静的テキストの分割結果で並び替えはない
    <Fragment key={index}>
      {part.kind === "bold" ? (
        <strong className="font-semibold">{part.text}</strong>
      ) : (
        part.text
      )}
    </Fragment>
  ));

const CosenseList = ({
  items,
  nested = false,
}: {
  items: readonly CosenseListItem[];
  nested?: boolean;
}) => (
  <ul className={cn("list-disc space-y-0.5 pl-5", nested && "mt-0.5")}>
    {items.map((item, index) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: パース結果の行順で固定
      <li key={index} className="leading-relaxed">
        <span>{renderInlines(item.inlines)}</span>
        {item.children.length > 0 && (
          <CosenseList items={item.children} nested />
        )}
      </li>
    ))}
  </ul>
);

/**
 * `cosense` 言語のコードブロックを本文内でレンダリングする（#410）。
 * Mermaid ブロックと同じ枠とコピー操作を備え、太字と階層付き箇条書きを表示する。
 */
export const CosenseBlock = ({ code }: CustomRendererProps) => {
  const blocks = useMemo(() => parseCosense(code), [code]);

  return (
    <div
      className="group relative my-4 flex w-full flex-col gap-2 rounded-xl border border-border bg-sidebar p-2"
      data-cosense-block=""
    >
      <div className="flex h-8 items-center justify-between text-muted-foreground text-xs">
        <span className="ms-1 font-mono lowercase">cosense</span>
        <div className="flex shrink-0 items-center gap-1">
          <CodeBlockCopyButton code={code} />
        </div>
      </div>
      <div className="overflow-x-auto rounded-md border border-border bg-background p-4 text-sm leading-relaxed">
        {blocks.length === 0 ? (
          <div className="h-[1.5em]" aria-hidden />
        ) : (
          <div className="flex flex-col gap-1">
            {blocks.map((block, index) => {
              if (block.kind === "line") {
                return (
                  // biome-ignore lint/suspicious/noArrayIndexKey: パース結果の行順で固定
                  <p key={index} className="whitespace-pre-wrap">
                    {renderInlines(block.inlines)}
                  </p>
                );
              }
              if (block.kind === "blank") {
                // biome-ignore lint/suspicious/noArrayIndexKey: パース結果の行順で固定
                return <div key={index} className="h-[1.5em]" aria-hidden />;
              }
              // biome-ignore lint/suspicious/noArrayIndexKey: パース結果の行順で固定
              return <CosenseList key={index} items={block.items} />;
            })}
          </div>
        )}
      </div>
    </div>
  );
};
