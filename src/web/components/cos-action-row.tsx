import {
  CircleCheckBig,
  CirclePause,
  CircleStop,
  Ellipsis,
  Hand,
  Hourglass,
  ListOrdered,
  Loader2,
  MessageCircleQuestionMark,
  MessageSquareText,
  Send,
  TriangleAlert,
  X,
} from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { CosRow } from "../lib/cos-delegations.ts";
import { pathForChat } from "../lib/route.ts";
import { TASK_STATUS_LABELS } from "../lib/task-status.ts";
import { cn } from "../lib/utils.ts";
import { useColumnDocument } from "./column-window.tsx";
import { OpenSideChatButton } from "./open-side-chat-button.tsx";
import { Button } from "./ui/button.tsx";
import { DropdownMenu, type DropdownMenuItem } from "./ui/dropdown-menu.tsx";
import { Tooltip } from "./ui/tooltip.tsx";
import { useAnchored } from "./ui/use-anchored.ts";
import { WORKER_LINK_STYLE } from "./worker-link.tsx";

/** 行から開く欄。詳細・書き換えの履歴・委任先の予約。 */
export type CosPanelView = "detail" | "history" | "queue";
const PANEL_NAMES: Record<CosPanelView, string> = {
  detail: "詳細",
  history: "履歴",
  queue: "予約",
};

/** 行の先頭の印。始められる提案では押せるボタンになり、状態が変わると同じ位置で入れ替わる。 */
export type CosLead = {
  icon: ReactNode;
  /** 読み上げの名前。 */
  label: string;
  /** ホバー・フォーカスで出す説明。 */
  tip: ReactNode;
  /** 省くと押せない（状態を示すだけ）。 */
  onClick?: () => void;
  /** 押せる印を、ほかの操作の間だけ止める。 */
  disabled?: boolean;
};

const AMBER = "text-amber-700 dark:text-amber-400";

/** 担当の稼働状況。色だけでなく形でも区別する。チェックは、タスクの完了だけに使う。 */
const workerState = (
  report: CosRow["report"],
): { label: string; icon: ReactNode } => {
  // 同じ担当への新しい依頼があるときは、そちらに結果を出す
  if (!report)
    return {
      label: "開始済み（会話の状態は新しい依頼に表示）",
      icon: <Send className="text-muted-foreground" aria-hidden />,
    };
  const label =
    report.queued && report.state !== "予約中"
      ? `${report.state}・予約あり`
      : report.state;
  if (report.paused)
    return {
      label: `${report.state}・予約が一時停止中`,
      icon: <CirclePause className={AMBER} aria-hidden />,
    };
  switch (report.state) {
    case "生成中":
      return {
        label,
        icon: (
          <Loader2 className="animate-spin text-muted-foreground" aria-hidden />
        ),
      };
    case "エラー":
      return {
        label,
        icon: <TriangleAlert className="text-destructive" aria-hidden />,
      };
    case "中断":
      return { label, icon: <CircleStop className={AMBER} aria-hidden /> };
    case "承認待ち":
      return { label, icon: <Hand className={AMBER} aria-hidden /> };
    case "入力待ち":
      return {
        label,
        icon: <MessageCircleQuestionMark className={AMBER} aria-hidden />,
      };
    case "予約中":
      return {
        label,
        icon: <ListOrdered className="text-muted-foreground" aria-hidden />,
      };
    default:
      return {
        label,
        icon: report.queued ? (
          <ListOrdered className="text-muted-foreground" aria-hidden />
        ) : (
          <MessageSquareText className="text-muted-foreground" aria-hidden />
        ),
      };
  }
};

/**
 * 開始済みの依頼の印と説明。タスクの状態（仕事が済んだか）と担当の状態（会話が動いているか）を分けて伝える。
 * 回答が終わってもタスクが完了とは限らないので、完了の印はタスクの状態だけで決める。
 */
export const actionState = (
  taskStatus: CosRow["taskStatus"],
  report: CosRow["report"],
  routineWait: CosRow["routineWait"] = null,
): { label: string; icon: ReactNode; worker: string; task: string } => {
  const worker = routineWait
    ? {
        label: "開始待ち（条件を定期的に確認中）",
        icon: (
          <Hourglass
            className="text-muted-foreground motion-safe:animate-pulse"
            aria-hidden
          />
        ),
      }
    : workerState(report);
  const task = taskStatus ? TASK_STATUS_LABELS[taskStatus] : "不明";
  return {
    ...(taskStatus === "done"
      ? {
          label: "タスク完了",
          icon: (
            <CircleCheckBig
              className="text-emerald-700 dark:text-emerald-400"
              aria-hidden
            />
          ),
        }
      : worker),
    worker: worker.label,
    task,
  };
};

/** 行に固定して開く欄。外側を押すか Esc で閉じ、フォーカスを開く前の位置へ戻す。 */
const RowPanel = ({
  row,
  label,
  title,
  onClose,
  children,
}: {
  row: React.RefObject<HTMLLIElement | null>;
  label: string;
  title: string;
  /** フォーカスを戻す要素を渡す。外側を押して閉じたときは戻さない。 */
  onClose: (returnTo: HTMLElement | null) => void;
  children: ReactNode;
}) => {
  const owner = useColumnDocument() ?? document;
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useAnchored(true, row, panel, "start");
  useEffect(() => {
    const active = owner.activeElement;
    if (!panel.current?.contains(active)) {
      opener.current = active as HTMLElement | null;
      panel.current?.focus();
    }
    const outside = (event: PointerEvent) => {
      if (!row.current?.contains(event.target as Node)) close.current(null);
    };
    owner.addEventListener("pointerdown", outside);
    return () => owner.removeEventListener("pointerdown", outside);
  }, [owner, row]);
  const dismiss = () => {
    onClose(opener.current);
    opener.current?.focus();
  };
  return (
    <div
      ref={panel}
      role="dialog"
      aria-label={label}
      tabIndex={-1}
      className="fixed z-50 flex max-h-[min(28rem,calc(100dvh-1rem))] w-[min(28rem,calc(100vw-1rem))] flex-col gap-2 overflow-y-auto rounded-md border bg-popover p-3 text-popover-foreground text-xs shadow-lg outline-none"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        dismiss();
      }}
    >
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 font-medium text-sm [overflow-wrap:anywhere]">
          {title}
        </p>
        <Button
          size="icon"
          variant="ghost"
          className="size-6 shrink-0"
          aria-label="閉じる"
          onClick={dismiss}
        >
          <X aria-hidden />
        </Button>
      </div>
      {children}
    </div>
  );
};

/**
 * 推奨アクションの一覧の 1 行。始める前の提案も開始済みの依頼も、印・名前・「…」を同じ位置に並べる。
 * 名前は幅が足りなければ省略し、ホバーかフォーカスで全文と詳細を出す（読むだけで、何も始めない）。
 */
export const CosActionRow = ({
  id,
  title,
  chatId,
  lead,
  needsResume,
  highlighted,
  onOpenSide,
  menu,
  preview,
  view,
  onView,
  panel,
}: {
  id: string;
  title: string;
  /** 開始済みなら、担当の会話。名前がリンクになる。 */
  chatId: string | null;
  lead: CosLead;
  /** 利用者が予約を再開するまで進まない。 */
  needsResume: boolean;
  highlighted: boolean;
  onOpenSide: ((id: string) => void) | undefined;
  menu: DropdownMenuItem[];
  preview: ReactNode;
  view: CosPanelView | undefined;
  onView: (view: CosPanelView | undefined) => void;
  /** 固定して開いた欄の中身。 */
  panel: ReactNode;
}) => {
  const row = useRef<HTMLLIElement>(null);
  // 欄を閉じて名前にフォーカスが戻った直後は、同じ内容を続けて出さない
  const [quiet, setQuiet] = useState(false);
  const unquiet = () => setQuiet(false);
  return (
    <li
      ref={row}
      data-cos-action={id}
      data-cos-moved={highlighted || undefined}
      className={cn(
        "flex h-9 items-center gap-1.5 px-1.5",
        highlighted && "bg-primary/5",
      )}
    >
      {lead.onClick || !chatId ? (
        <Tooltip
          asChild
          interactive={false}
          triggerContent={
            // 押したあとに状態の印へ変わってもフォーカスを保てるよう、disabled にはせず同じボタンを使う
            <Button
              size="icon"
              variant={lead.onClick ? "outline" : "ghost"}
              className={cn(
                "size-7 shrink-0",
                !lead.onClick && "cursor-default hover:bg-transparent",
                lead.disabled && "cursor-default opacity-50",
              )}
              aria-label={lead.label}
              aria-disabled={!lead.onClick || lead.disabled || undefined}
              onClick={() => {
                if (!lead.disabled) lead.onClick?.();
              }}
            >
              {lead.icon}
            </Button>
          }
        >
          {lead.tip}
        </Tooltip>
      ) : (
        <span
          role="img"
          aria-label={lead.label}
          title={typeof lead.tip === "string" ? lead.tip : lead.label}
          className="flex size-7 shrink-0 items-center justify-center [&_svg]:size-4 motion-reduce:[&_svg]:animate-none"
        >
          {lead.icon}
        </span>
      )}
      <Tooltip
        asChild
        interactive={false}
        enabled={view === undefined && !quiet}
        triggerContent={
          chatId ? (
            <a
              href={pathForChat(chatId)}
              data-cos-name
              // Tooltip がボタン用に渡す type を付けない
              type={undefined}
              className={cn(WORKER_LINK_STYLE, "min-w-0 truncate")}
              onBlur={unquiet}
              onMouseLeave={unquiet}
            >
              {title}
            </a>
          ) : (
            <button
              type="button"
              data-cos-name
              aria-haspopup="dialog"
              aria-expanded={view !== undefined}
              className="min-w-0 truncate rounded-sm text-left hover:underline focus-visible:outline-2 focus-visible:outline-ring"
              onBlur={unquiet}
              onMouseLeave={unquiet}
              onClick={() => {
                setQuiet(view !== undefined);
                onView(view === undefined ? "detail" : undefined);
              }}
            >
              {title}
            </button>
          )
        }
      >
        <span className="block font-medium">{title}</span>
        <span className="mt-1 flex flex-col gap-1 text-xs">{preview}</span>
      </Tooltip>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        {needsResume && (
          <span className="mr-1 whitespace-nowrap rounded border border-amber-600/50 bg-amber-500/15 px-1 py-0.5 font-medium text-[10px] text-amber-800 leading-none dark:text-amber-300">
            要再開
          </span>
        )}
        {chatId && onOpenSide && (
          <OpenSideChatButton
            label={`${title}をサイドチャットで開く`}
            onClick={() => onOpenSide(chatId)}
          />
        )}
        <DropdownMenu
          label={`「${title}」のメニュー`}
          icon={<Ellipsis aria-hidden />}
          triggerClassName="size-7"
          floating
          items={menu}
        />
      </div>
      {view !== undefined && (
        <RowPanel
          key={view}
          row={row}
          label={`「${title}」の${PANEL_NAMES[view]}`}
          title={title}
          onClose={(returnTo) => {
            setQuiet(returnTo?.hasAttribute("data-cos-name") === true);
            onView(undefined);
          }}
        >
          {panel}
        </RowPanel>
      )}
    </li>
  );
};
