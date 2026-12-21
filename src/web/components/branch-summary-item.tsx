import { GitMerge } from "lucide-react";
import type { BranchSummaryData } from "../../chat/branch-summary.ts";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";

/**
 * 分岐から取り込んだ要約（#481）。取り込み先の会話の末尾に足したもので、次に送るときに AI へ渡す。
 * 取り込み元の分岐を開ける。
 */
export const BranchSummaryItem = ({
  data,
  sourceLabel,
  delivered,
  onOpenSource,
  onArchive,
}: {
  onArchive?: (() => void) | undefined;
  data: BranchSummaryData;
  /** 取り込み元の今の名前。取り込み元が無くなっていれば undefined（取り込んだときの名前を出す）。 */
  sourceLabel: string | undefined;
  /** AI に渡したか（このあとに質問を送ったか）。 */
  delivered: boolean;
  /** 取り込み元の分岐を開く。開けなければ undefined。 */
  onOpenSource: (() => void) | undefined;
}) => (
  <section
    aria-label="分岐から取り込んだ要約"
    data-branch-summary
    className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/30 p-3 text-sm"
  >
    <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <span className="flex items-center gap-1.5 font-medium">
        <GitMerge className="size-4 text-muted-foreground" aria-hidden />
        分岐から取り込んだ要約
      </span>
      <span className="text-muted-foreground text-xs">
        「{sourceLabel ?? data.sourceLabel}」の {data.questionCount} 件の質問
      </span>
    </header>
    <div data-branch-summary-text>
      <Markdown text={data.summary} />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      {onOpenSource !== undefined ? (
        <Button variant="outline" size="sm" onClick={onOpenSource}>
          取り込み元を開く
        </Button>
      ) : (
        sourceLabel === undefined && (
          <span className="text-muted-foreground text-xs">
            取り込み元の会話は削除されています。
          </span>
        )
      )}
      {onArchive && (
        <Button variant="outline" size="sm" onClick={onArchive}>
          取り込み元をアーカイブ
        </Button>
      )}
      <span className="text-muted-foreground text-xs" data-branch-summary-state>
        {delivered
          ? "AI に渡しました。"
          : "次にこの会話で送るときに、AI へ渡します。"}
      </span>
    </div>
  </section>
);
