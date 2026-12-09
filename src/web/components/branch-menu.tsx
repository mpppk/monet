import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  GitBranch,
  Loader2,
  Network,
  PanelRight,
  Plus,
} from "lucide-react";
import {
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import type { ChatDto } from "../../router.ts";
import type { BranchPoint } from "../lib/branch-points.ts";
import { activeBranchesOf, branchLabel } from "../lib/groups.ts";
import { cn } from "../lib/utils.ts";
import { ChatStatusBadge } from "./chat-status-badge.tsx";
import { Button } from "./ui/button.tsx";

/** 一覧の各行の、会話を開くボタンと「新しい分岐を作成」（上下キーで移る）。 */
const rowButtons = (list: HTMLDivElement | null): HTMLButtonElement[] => [
  ...(list?.querySelectorAll<HTMLButtonElement>(
    "button[data-branch-row], button[data-branch-action]",
  ) ?? []),
];

/** ポップアップの一覧のまとまり。複数の回答をまとめるときは回答ごとに分ける（#242）。 */
type PopoverSection = {
  key: string;
  /** まとまりの見出し（1 つだけのときは無し）。 */
  heading?: string;
  chats: readonly ChatDto[];
  /** 一覧の後ろに出す操作（「新しい分岐を作成」など）。close でポップアップを閉じる。 */
  action?: (close: () => void) => ReactNode;
  listLabel?: string;
};

/** 会話の名前。分岐した会話には分岐元を添える（読み上げと、一覧の行の名前に使う）。 */
const fullLabelOf = (chat: ChatDto, branches: readonly ChatDto[]): string => {
  const parent = branches.find((b) => b.id === chat.parentId);
  return parent === undefined
    ? branchLabel(chat)
    : `${branchLabel(chat)}（${branchLabel(parent)} から分岐）`;
};

const byCreatedAt = (a: ChatDto, b: ChatDto) =>
  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();

/**
 * 会話の一覧を出すポップアップ（ヘッダーの会話の切り替えと、分岐点の回答の下で共有する）。
 * 各行で会話を開くか、サイドで開くかを選べ、会話の状態（回答中・承認待ち・エラー・新しい回答）も出す。
 */
const BranchPopover = ({
  trigger: renderTrigger,
  label,
  listLabel,
  sections,
  branches,
  current,
  unread,
  disabled,
  align,
  onSelect,
  onOpenSide,
  onArchive,
}: {
  /** ポップアップを開くボタン。 */
  trigger: (props: {
    ref: RefObject<HTMLButtonElement | null>;
    open: boolean;
    popupId: string;
    toggle: () => void;
  }) => ReactNode;
  /** ポップアップの名前。 */
  label: string;
  listLabel: string;
  /** 一覧に出す会話。 */
  sections: readonly PopoverSection[];
  /** 同じスレッドの会話（分岐元の名前を引く）。 */
  branches: readonly ChatDto[];
  /** 開いている会話（一覧にあれば印を付け、開くとその行に移る）。 */
  current: ChatDto;
  unread: ReadonlySet<string>;
  /** HEAD を前の回答に移している間は切り替えない（状態は見られ、サイドでは開ける）。 */
  disabled: boolean;
  align: "left" | "right";
  onSelect: (chatId: string) => void;
  onOpenSide?: ((chatId: string) => void) | undefined;
  onArchive?:
    | ((chatId: string, archived: boolean) => Promise<void>)
    | undefined;
}) => {
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const popupId = useId();
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    if (restoreFocus) trigger.current?.focus();
  };

  const toggleArchive = async (chat: ChatDto) => {
    if (onArchive === undefined || saving) return;
    setSaving(true);
    setError(undefined);
    try {
      await onArchive(chat.id, chat.branchArchivedAt === null);
    } catch {
      setError("分岐の状態を変更できませんでした。もう一度お試しください。");
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    // 開いている会話の行（無ければ先頭の行）に移る
    const buttons = rowButtons(list.current);
    (
      buttons.find(
        (button) => button.getAttribute("aria-current") === "true",
      ) ?? buttons.find((button) => !button.disabled)
    )?.focus();
    const onPointerDown = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close(true);
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const buttons = rowButtons(list.current);
    if (buttons.length === 0) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const step = event.key === "ArrowDown" ? 1 : -1;
    const next =
      index < 0 ? 0 : (index + step + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  return (
    // 一覧から会話をサイドで開いたら、このポップアップ（の開くボタン）を起点として強調する（#267）
    <div ref={root} data-origin-anchor className="relative min-w-0">
      {renderTrigger({
        ref: trigger,
        open,
        popupId,
        toggle: () => setOpen((prev) => !prev),
      })}
      {open && (
        <div
          id={popupId}
          role="dialog"
          aria-label={label}
          className={cn(
            "absolute top-full z-40 mt-1 flex w-80 max-w-[calc(100vw-1rem)] flex-col gap-1 rounded-md border bg-background p-1 text-sm shadow-lg",
            align === "right" ? "right-0" : "left-0",
          )}
          onKeyDown={onKeyDown}
        >
          <div
            ref={list}
            className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto"
          >
            {sections.map((section) => (
              <div
                key={section.key}
                className={cn(
                  "flex flex-col gap-0.5",
                  section.heading !== undefined &&
                    "border-t pt-1 first:border-t-0 first:pt-0",
                )}
              >
                {section.heading !== undefined && (
                  <p className="truncate px-2 pt-1 font-medium text-muted-foreground text-xs">
                    {section.heading}
                  </p>
                )}
                {section.chats.length > 0 && (
                  <ul
                    aria-label={
                      section.listLabel ??
                      (section.heading === undefined
                        ? listLabel
                        : `${section.heading}から分岐した会話`)
                    }
                    className="flex flex-col gap-0.5"
                  >
                    {[...section.chats].sort(byCreatedAt).map((chat) => {
                      const parent = branches.find(
                        (b) => b.id === chat.parentId,
                      );
                      const selected = chat.id === current.id;
                      const archived = chat.branchArchivedAt !== null;
                      const archiveLabel = archived ? "復元" : "アーカイブ";
                      return (
                        <li
                          key={chat.id}
                          className={cn(
                            "flex items-center gap-1 rounded-md pr-1",
                            selected && "bg-muted",
                          )}
                        >
                          <button
                            type="button"
                            data-branch-row
                            aria-label={fullLabelOf(chat, branches)}
                            className="flex min-w-0 flex-1 flex-col items-start rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                            aria-current={selected ? "true" : undefined}
                            disabled={disabled && !selected}
                            onClick={() => {
                              close(true);
                              if (!selected) onSelect(chat.id);
                            }}
                          >
                            <span
                              className={cn(
                                "w-full truncate",
                                selected && "font-medium",
                              )}
                            >
                              {branchLabel(chat)}
                            </span>
                            {parent !== undefined && (
                              <span className="w-full truncate text-muted-foreground text-xs">
                                {branchLabel(parent)} から分岐
                              </span>
                            )}
                          </button>
                          <ChatStatusBadge
                            status={chat.status}
                            unread={unread.has(chat.id)}
                          />
                          {onOpenSide !== undefined &&
                            !selected &&
                            !archived && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7 shrink-0 text-muted-foreground"
                                aria-label={`「${branchLabel(chat)}」をサイドで開く`}
                                title="メインはそのままで、サイドで開く"
                                onClick={() => {
                                  close(false);
                                  onOpenSide(chat.id);
                                }}
                              >
                                <PanelRight className="size-3.5" />
                              </Button>
                            )}
                          {onArchive !== undefined &&
                            chat.parentId !== null && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7 shrink-0 text-muted-foreground"
                                aria-label={`「${branchLabel(chat)}」を${archiveLabel}`}
                                title={archiveLabel}
                                disabled={saving}
                                onClick={() => void toggleArchive(chat)}
                              >
                                {archived ? (
                                  <ArchiveRestore
                                    className="size-3.5"
                                    aria-hidden
                                  />
                                ) : (
                                  <Archive className="size-3.5" aria-hidden />
                                )}
                              </Button>
                            )}
                        </li>
                      );
                    })}
                  </ul>
                )}
                {section.action?.(() => close(false))}
              </div>
            ))}
          </div>
          {error !== undefined && (
            <p role="alert" className="px-2 text-destructive text-xs">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
};

/** ほかの会話の状況（ヘッダーのボタンに出す）。 */
const summaryOf = (
  others: readonly ChatDto[],
  unread: ReadonlySet<string>,
) => ({
  running: others.filter((chat) => chat.status === "running").length,
  approval: others.filter((chat) => chat.status === "awaiting_approval").length,
  error: others.filter((chat) => chat.status === "error").length,
  unread: others.filter((chat) => chat.status === "idle" && unread.has(chat.id))
    .length,
});

type MenuProps = {
  current: ChatDto;
  /** 同じスレッドの会話（current を含む）。 */
  branches: readonly ChatDto[];
  /** 新しい回答の印が付いた会話。 */
  unread: ReadonlySet<string>;
  /** HEAD を前の回答に移している間は切り替えない（状態は見られ、サイドでは開ける）。 */
  disabled: boolean;
  onSelect: (chatId: string) => void;
  onOpenSide?: ((chatId: string) => void) | undefined;
};

/**
 * 同じスレッドの会話を切り替えるメニュー（#76）。画面上部のヘッダーに出し、
 * どこまでスクロールしていても切り替えられるようにする（#234）。
 * 各会話の状態（回答中・承認待ち・エラー・新しい回答）も出す。
 */
export const BranchMenu = (
  props: MenuProps & {
    onArchive?:
      | ((chatId: string, archived: boolean) => Promise<void>)
      | undefined;
    onOpenGraph?: (() => void) | undefined;
  },
) => {
  const { current, branches, unread, onOpenGraph } = props;
  const active = activeBranchesOf(branches);
  const archived = branches.filter((chat) => chat.branchArchivedAt !== null);
  const summary = summaryOf(
    active.filter((chat) => chat.id !== current.id),
    unread,
  );
  const label = branchLabel(current);
  return (
    <BranchPopover
      {...props}
      sections={[
        { key: "active", chats: active },
        ...(archived.length === 0
          ? []
          : [
              {
                key: "archived",
                heading: "アーカイブ済みの分岐",
                listLabel: "アーカイブ済みの分岐",
                chats: archived,
              },
            ]),
        ...(onOpenGraph === undefined
          ? []
          : [
              {
                key: "graph",
                chats: [],
                action: (close: () => void) => (
                  <button
                    type="button"
                    data-branch-action
                    className="flex items-center gap-2 rounded-md border-t px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => {
                      close();
                      onOpenGraph();
                    }}
                  >
                    <Network
                      aria-hidden
                      className="size-3.5 text-muted-foreground"
                    />
                    分岐・経路グラフを表示
                  </button>
                ),
              },
            ]),
      ]}
      label="会話"
      listLabel="スレッドの会話"
      align="right"
      trigger={({ ref, open, popupId, toggle }) => (
        <Button
          ref={ref}
          type="button"
          variant="outline"
          size="sm"
          className="max-w-[min(28rem,50vw)] gap-1.5 px-2"
          aria-label="会話を切り替える"
          title={`会話: ${label}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popupId : undefined}
          onClick={toggle}
        >
          <GitBranch className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate" data-testid="current-branch">
            {label}
          </span>
          {current.branchArchivedAt !== null && (
            <span className="shrink-0 text-muted-foreground text-xs">
              アーカイブ済み
            </span>
          )}
          {summary.approval > 0 && (
            <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] text-amber-700 dark:text-amber-400">
              承認待ち {summary.approval}
            </span>
          )}
          {summary.running > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-[10px] text-muted-foreground">
              <Loader2 aria-hidden className="size-3 animate-spin" />
              回答中 {summary.running}
            </span>
          )}
          {summary.error > 0 && (
            <span className="shrink-0 rounded bg-destructive/15 px-1.5 py-0.5 text-[10px] text-destructive">
              エラー {summary.error}
            </span>
          )}
          {summary.unread > 0 && (
            <span className="flex shrink-0 items-center gap-1 text-[10px] text-sky-700 dark:text-sky-400">
              <span aria-hidden className="size-2 rounded-full bg-sky-500" />
              新しい回答 {summary.unread}
            </span>
          )}
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
        </Button>
      )}
    />
  );
};

/**
 * 回答の「ここから分岐」（#242）。新しい分岐を作る操作と、その回答から分岐した会話（#235）を、
 * 分岐のアイコン 1 つにまとめる。既存の分岐があれば、アイコンの隣に件数を出す（#287）。
 * 回答 1 つで分岐が無ければ押すとすぐに新しい分岐を作り始め、それ以外はメニューから選ぶ。
 * 会話の末尾の回答も同じに扱う（今の会話に続けて書くのは「メッセージを追加」と入力欄。#459）。
 * 閉じたターンの見出しのように複数の回答をまとめて出すときは、メニューを回答ごとに分ける。
 */
export const BranchFromHere = ({
  points,
  createBlocker,
  ...props
}: MenuProps & {
  points: readonly BranchPoint[];
  /** 新しい分岐を作れない理由（生成中など）。 */
  createBlocker?: string | undefined;
}) => {
  if (points.length === 0) return null;
  const forks = points.flatMap((point) => point.forks);
  const [only] = points;
  const buttonClass = cn(
    "h-7 text-muted-foreground",
    forks.length > 0 ? "gap-0.5 px-1.5" : "w-7 px-0",
  );
  const icon = (
    <>
      <GitBranch aria-hidden className="size-3.5" />
      {forks.length > 0 && (
        <span aria-hidden className="text-xs tabular-nums">
          {forks.length}
        </span>
      )}
    </>
  );
  // 回答 1 つだけで分岐がまだ無ければ、メニューを挟まずに新しい分岐を作り始める
  if (forks.length === 0 && points.length === 1 && only !== undefined) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={buttonClass}
        aria-label="ここから分岐"
        title={
          only.onCreate === undefined
            ? (createBlocker ?? "この回答からは分岐できません。")
            : "ここから分岐（この回答を起点に、新しい分岐として書く）"
        }
        data-fork-count={0}
        disabled={only.onCreate === undefined}
        onClick={only.onCreate}
      >
        {icon}
      </Button>
    );
  }
  const several = points.length > 1;
  const actionClass =
    "flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <BranchPopover
      {...props}
      sections={points.map((point) => ({
        key: point.messageId,
        ...(several ? { heading: point.label } : {}),
        chats: point.forks,
        action: (close: () => void) => (
          <button
            type="button"
            data-branch-action
            className={actionClass}
            disabled={point.onCreate === undefined}
            title={
              point.onCreate === undefined
                ? (createBlocker ?? "この回答からは分岐できません。")
                : "この回答の続きとして、新しい会話を作る"
            }
            aria-label={
              several
                ? `${point.label}から新しい分岐を作成`
                : "新しい分岐を作成"
            }
            onClick={() => {
              close();
              point.onCreate?.();
            }}
          >
            <Plus aria-hidden className="size-3.5 text-muted-foreground" />
            新しい分岐を作成
          </button>
        ),
      }))}
      label="ここから分岐"
      listLabel="この回答から分岐した会話"
      align="left"
      trigger={({ ref, open, popupId, toggle }) => (
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          size="sm"
          className={buttonClass}
          aria-label="ここから分岐"
          title={
            forks.length === 0
              ? "ここから分岐（回答を選んで、新しい分岐を作る）"
              : `ここから分岐（この回答から分岐した会話 ${forks.length} 件を開くか、新しく書く）`
          }
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? popupId : undefined}
          data-fork-count={forks.length}
          onClick={toggle}
        >
          {icon}
        </Button>
      )}
    />
  );
};
