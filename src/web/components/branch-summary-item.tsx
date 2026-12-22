import { ChevronDown, ChevronRight, GitBranch, GitMerge } from "lucide-react";
import { type ReactNode, useId, useRef, useState } from "react";
import type { BranchSummaryData } from "../../chat/branch-summary.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./markdown.tsx";
import { Button } from "./ui/button.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";
import { Tooltip } from "./ui/tooltip.tsx";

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
  startDetails,
  startExcerpt,
  loadQuestion,
}: {
  inherited: boolean;
  startDetails?: ReactNode;
  startExcerpt?: string | undefined;
  loadQuestion?: (() => Promise<string | undefined>) | undefined;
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
  const pendingRef = useRef(false);
  const [expandedOverride, setExpandedOverride] = useState<boolean>();
  const summaryId = useId();
  const characters = Array.from(data.summary.trim());
  const long =
    characters.length > 120 || data.summary.trim().split(/\r?\n/).length > 3;
  // 要約が更新されても手動選択を維持する。AI への引き継ぎと独立した表示状態。
  const collapsible = data.sideChat === "completed";
  const expanded = !collapsible || (expandedOverride ?? !long);
  const preview =
    characters.slice(0, 180).join("") + (characters.length > 180 ? "…" : "");
  const included = data.includeInContext !== false;
  const beginUpdate = () => {
    if (pendingRef.current) return false;
    pendingRef.current = true;
    setPending(true);
    return true;
  };
  const finishUpdate = () => {
    pendingRef.current = false;
    setPending(false);
  };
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
        {collapsible && (
          <Button
            variant="ghost"
            size="icon"
            aria-label={expanded ? "結果を折りたたむ" : "結果を展開"}
            aria-expanded={expanded}
            aria-controls={summaryId}
            className="ml-auto size-7 shrink-0"
            onClick={() => setExpandedOverride(!expanded)}
          >
            {expanded ? (
              <ChevronDown aria-hidden />
            ) : (
              <ChevronRight aria-hidden />
            )}
          </Button>
        )}
        {collapsible && (
          <QuestionLabel
            key={data.fromMessageId}
            fullQuestion={data.questionText}
            excerpt={startExcerpt}
            loadQuestion={loadQuestion}
          />
        )}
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
                  if (!onRetry || !beginUpdate()) return;
                  setRetryError(false);
                  void onRetry()
                    .catch(() => setRetryError(true))
                    .finally(finishUpdate);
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
      <div id={summaryId} data-branch-summary-text data-expanded={expanded}>
        {expanded ? (
          <Markdown text={data.summary} />
        ) : (
          <div
            className={cn(
              "whitespace-pre-line break-words text-muted-foreground",
              long ? "line-clamp-3" : "line-clamp-1",
            )}
          >
            {preview}
          </div>
        )}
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
          <div className="flex max-w-full flex-wrap items-center gap-1.5">
            <button
              type="button"
              role="switch"
              aria-label="AIのコンテキストに含める"
              aria-checked={included}
              disabled={inherited || onIncludeChange === undefined || pending}
              aria-busy={pending}
              className="inline-flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 text-xs focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50"
              onClick={() => {
                if (inherited || !onIncludeChange || !beginUpdate()) return;
                setError(false);
                void onIncludeChange(!included)
                  .catch(() => setError(true))
                  .finally(finishUpdate);
              }}
            >
              <span
                aria-hidden
                className={cn(
                  "relative h-4 w-8 shrink-0 rounded-full border transition-colors",
                  included
                    ? "border-primary bg-primary"
                    : "border-muted-foreground bg-muted",
                )}
              >
                <span
                  className={cn(
                    "absolute start-0.5 top-0.5 size-2.5 rounded-full transition-transform",
                    included
                      ? "translate-x-4 bg-primary-foreground"
                      : "bg-muted-foreground",
                  )}
                />
              </span>
              <span>AIのコンテキストに含める</span>
              <span aria-hidden className="shrink-0 font-medium">
                {included ? "ON" : "OFF"}
              </span>
            </button>
            <HelpTooltip label="AIのコンテキストに含める">
              ON なら今後の AI 入力の引き継ぎ対象、OFF
              なら対象外です。折りたたんでも引き継ぎの設定は変わりません。
            </HelpTooltip>
          </div>
        )}
        {error && <span role="alert">設定を更新できませんでした。</span>}
        <span
          className="basis-full text-muted-foreground text-xs"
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
      {startDetails && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-2 focus-visible:outline-ring">
            開始記録の設定
          </summary>
          <div className="mt-1">{startDetails}</div>
        </details>
      )}
    </section>
  );
};

/** 新規カードは質問全文を保存し、旧カードは使用時だけ取り込み元を取得する。 */
const QuestionLabel = ({
  fullQuestion,
  excerpt,
  loadQuestion,
}: {
  fullQuestion?: string | undefined;
  excerpt?: string | undefined;
  loadQuestion?: (() => Promise<string | undefined>) | undefined;
}) => {
  const [loaded, setLoaded] = useState<string>();
  const [loading, setLoading] = useState(false);
  const requested = useRef(false);
  const full = fullQuestion ?? loaded;
  const short = Array.from(
    (full ?? excerpt ?? "送信した質問").replace(/\s+/g, " "),
  );
  const load = () => {
    if (full !== undefined || requested.current || !loadQuestion) return;
    requested.current = true;
    setLoading(true);
    void loadQuestion()
      .then(setLoaded)
      .catch(() => {})
      .finally(() => setLoading(false));
  };
  return (
    <div className="min-w-0 basis-full">
      <Tooltip
        asChild
        label="送信した質問の全文"
        triggerContent={
          <button
            type="button"
            onMouseEnter={load}
            onFocus={load}
            onClick={(event) => {
              event.currentTarget.focus();
              load();
            }}
            className="block max-w-full truncate rounded-sm text-left text-xs text-muted-foreground underline decoration-dotted underline-offset-2 focus-visible:outline-2 focus-visible:outline-ring"
          >
            質問: {short.slice(0, 48).join("")}
            {short.length > 48 ? "…" : ""}
          </button>
        }
      >
        <span className="whitespace-pre-wrap break-words">
          {full ??
            (loading
              ? "質問を取得中…"
              : excerpt !== undefined
                ? `開始記録の抜粋（全文を取得できませんでした）:\n${excerpt}`
                : "質問の全文を取得できませんでした。")}
        </span>
      </Tooltip>
    </div>
  );
};
