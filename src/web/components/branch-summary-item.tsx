import { GitBranch, GitMerge } from "lucide-react";
import { useState } from "react";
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
  hasContextHistory = false,
  hasRecordedContextHistory = false,
  onOpenSource,
  onArchive,
  inherited,
  onRetry,
  onIncludeChange,
}: {
  inherited: boolean;
  onRetry?: (() => Promise<void>) | undefined;
  onArchive?: (() => void) | undefined;
  onIncludeChange?: ((include: boolean) => Promise<void>) | undefined;
  data: BranchSummaryData;
  /** 取り込み元の今の名前。取り込み元が無くなっていれば undefined（取り込んだときの名前を出す）。 */
  sourceLabel: string | undefined;
  /** AI に渡したか。サイドチャットの記録は実際の入力に添えた記録で判定する。 */
  delivered: boolean;
  /** 過去の送信はあるが、旧バージョンでは送信内容の記録が残っていない場合もある。 */
  hasContextHistory?: boolean;
  hasRecordedContextHistory?: boolean;
  /** 取り込み元の分岐を開く。開けなければ undefined。 */
  onOpenSource: (() => void) | undefined;
}) => {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);
  const [retryError, setRetryError] = useState(false);
  const label =
    data.sideChat === "started"
      ? "サイドチャットで実行を開始"
      : data.sideChat === "completed"
        ? "サイドチャットの結果"
        : "分岐から取り込んだ要約";
  const Icon = data.sideChat === undefined ? GitMerge : GitBranch;
  return (
    <section
      aria-label={label}
      data-side-chat-receipt={data.sideChat}
      data-branch-summary
      className="flex flex-col gap-2 rounded-lg border border-dashed bg-muted/30 p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center gap-1.5 font-medium">
          <Icon className="size-4 text-muted-foreground" aria-hidden />
          {label}
        </span>
        <span className="text-muted-foreground text-xs">
          「{sourceLabel ?? data.sourceLabel}」
          {data.sideChat === undefined
            ? `の ${data.questionCount} 件の質問`
            : ""}
        </span>
      </header>
      {data.summaryState && (
        <div
          className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs"
          role="status"
        >
          {inherited
            ? "分岐時の回答の抜粋です。"
            : data.summaryState === "pending"
              ? "要約を作成中です。回答の冒頭を表示しています。"
              : "要約を作成できなかったため、回答の冒頭を表示しています。"}
          {!inherited &&
            data.summaryState === "failed" &&
            sourceLabel !== undefined && (
              <Button
                variant="outline"
                size="sm"
                disabled={!onRetry || pending}
                onClick={() => {
                  if (!onRetry) return;
                  setPending(true);
                  setRetryError(false);
                  void onRetry()
                    .catch(() => setRetryError(true))
                    .finally(() => setPending(false));
                }}
              >
                要約を再作成
              </Button>
            )}
          {retryError && (
            <span role="alert">
              再作成できませんでした。元の回答を確認してください。
            </span>
          )}
        </div>
      )}
      <div data-branch-summary-text>
        <Markdown text={data.summary} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {onOpenSource !== undefined ? (
          <Button variant="outline" size="sm" onClick={onOpenSource}>
            {data.sideChat === undefined
              ? "取り込み元を開く"
              : "サイドチャットを開く"}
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
        {data.sideChat !== undefined && (
          <Button
            variant="outline"
            size="sm"
            aria-pressed={data.includeInContext !== false}
            disabled={onIncludeChange === undefined || pending}
            onClick={() => {
              if (!onIncludeChange) return;
              setPending(true);
              setError(false);
              void onIncludeChange(data.includeInContext === false)
                .catch(() => setError(true))
                .finally(() => setPending(false));
            }}
          >
            AIのコンテキストに含める
          </Button>
        )}
        {error && <span role="alert">設定を更新できませんでした。</span>}
        <span
          className="text-muted-foreground text-xs"
          data-branch-summary-state
        >
          {data.includeInContext === false
            ? delivered
              ? "今後の引き継ぎから除外します。AIに渡した内容を取り消すには、手前から分岐してください。"
              : hasContextHistory
                ? hasRecordedContextHistory
                  ? "AIに渡していません。コンテキストから除外しています。"
                  : "AIへの引き継ぎ対象外です。過去の引き継ぎ状況は記録されていません。"
                : "AIに渡さない設定です。"
            : delivered
              ? "AI に渡しました。"
              : hasContextHistory
                ? hasRecordedContextHistory
                  ? "この記録はAIに渡していません。"
                  : "過去のAIへの引き継ぎ状況は記録されていません。"
                : "次にこの会話で送るときに、AI へ渡します。"}
        </span>
      </div>
    </section>
  );
};
