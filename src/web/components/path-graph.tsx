import { Archive, ArchiveRestore, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "../lib/utils.ts";
import { Dialog } from "./ui/dialog.tsx";

/** グラフのノード種別（#644）。会話の分岐とサイドカラムを同じ線の色でも見分けられるようにする。 */
export type PathGraphNodeKind =
  | "root"
  | "question"
  | "fork"
  | "delegation"
  | "branch"
  | "side-chat"
  | "wiki";

type ArchiveTarget = { kind: "thread" | "branch"; id: string };

/** グラフに出すノード（#351・#644）。上から順（根から深さ優先）に並べる。 */
export type PathGraphItem = {
  key: string;
  /** 親ノードの key（根の直下なら undefined または根の key）。 */
  parentKey: string | undefined;
  /** 根からの深さ（根が 0、根のすぐ右が 1）。 */
  depth: number;
  /** 表示しているサイドカラムの経路にあるか。 */
  onPath: boolean;
  /** 別のスレッドで最後に表示していた経路。現在表示中とは区別する。 */
  rememberedPath?: boolean;
  /** ノードの名前（「会話「…」」「ノート「…」」など）。 */
  label: string;
  /** 種別バッジ（会話の分岐・サイドチャット・Wikiノートなど。#644）。 */
  kind?: PathGraphNodeKind | undefined;
  /**
   * 会話の分岐の線（既存の非表示経路と同じ暗い実線）で描くか（#644）。
   * サイドカラムの経路は false/undefined で、onPath に応じて強調表示する。
   */
  branchEdge?: boolean | undefined;
  /** 直近で閉じたサイドカラムか。 */
  closed?: boolean | undefined;
  detached?: boolean | undefined;
  /** アーカイブ済みのスレッドまたは分岐か。 */
  archiveTarget?: ArchiveTarget;
  archived?: boolean | undefined;
  /** 移動先が失われているなどで選択できないノードか。 */
  disabled?: boolean | undefined;
};

const KIND_BADGE: Record<
  PathGraphNodeKind,
  { label: string; className: string }
> = {
  root: {
    label: "元の会話",
    className: "border-border bg-muted text-foreground",
  },
  question: {
    label: "ノートからの質問",
    className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  fork: {
    label: "分岐点",
    className: "border-border bg-muted/70 text-muted-foreground",
  },
  delegation: {
    label: "委任",
    className:
      "border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300",
  },
  branch: {
    label: "分岐",
    className:
      "border-indigo-500/30 bg-indigo-500/10 text-indigo-700 dark:text-indigo-300",
  },
  "side-chat": {
    label: "サイドチャット",
    className: "border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-300",
  },
  wiki: {
    label: "Wikiノート",
    className:
      "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
  },
};

const ROW = 36;
const STEP = 22;
const DOT = 5;

/**
 * カラム経路・会話分岐のグラフ（#351・#644）。
 * Git のコミットグラフのようにノードと分岐線で描く。
 * - サイドカラムの表示中経路は塗りつぶしと太い実線で強調する。
 * - 会話の分岐は非表示の経路と同じ暗い実線で描き、種別バッジで見分けられるようにする。
 * - 現在地はノードの強調と「現在地」表示で示す。
 */
export const PathGraph = ({
  root,
  items,
  current,
  onSelect,
  onArchive,
  onDismissNote,
  onHoverNode,
  onLeaveGraph,
  listLabel = "経路のグラフ",
}: {
  /** 根のノード（省略時は従来の静的な「メイン」行を出す）。 */
  root?: PathGraphItem | undefined;
  items: readonly PathGraphItem[];
  /** いまの現在地（強調する会話またはカラムの key）。 */
  current: string;
  onSelect: (key: string) => void;
  onArchive?: (target: ArchiveTarget, archived: boolean) => Promise<void>;
  onDismissNote?: (key: string) => void;
  /** ノードへホバー・ホバー解除したときの通知（#863）。 */
  onHoverNode?: ((key: string | undefined) => void) | undefined;
  /** グラフ領域からポインターが離れたときの通知（#863）。 */
  onLeaveGraph?: (() => void) | undefined;
  listLabel?: string | undefined;
}) => {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const archiveButton = (item: PathGraphItem) => {
    const target = item.archiveTarget;
    if (!target || !onArchive) return null;
    const kind = target.kind === "thread" ? "スレッド" : "分岐";
    const action = item.archived ? "復元" : "アーカイブ";
    const label = `この${kind}を${action}（${item.label}）`;
    const Icon = item.archived ? ArchiveRestore : Archive;
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        disabled={saving}
        className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring group-focus-within/row:opacity-100 group-hover/row:opacity-100 [@media(hover:none)]:opacity-100"
        onClick={async () => {
          setSaving(true);
          setError(undefined);
          try {
            await onArchive(target, !item.archived);
          } catch {
            setError(`${kind}「${item.label}」を${action}できませんでした。`);
          } finally {
            setSaving(false);
          }
        }}
      >
        <Icon className="size-4" aria-hidden />
      </button>
    );
  };
  type RowItem =
    | (PathGraphItem & { clickable: true })
    | {
        key: undefined;
        parentKey: undefined;
        depth: 0;
        onPath: true;
        label: "メイン";
        kind?: undefined;
        branchEdge?: undefined;
        archived?: undefined;
        closed?: undefined;
        disabled?: undefined;
        clickable: false;
      };
  const rootRow: RowItem =
    root === undefined
      ? {
          key: undefined,
          parentKey: undefined,
          depth: 0,
          onPath: true,
          label: "メイン",
          clickable: false,
        }
      : { ...root, depth: 0, clickable: true };
  const rows: RowItem[] = [
    rootRow,
    ...items.map((item) => ({ ...item, clickable: true as const })),
  ];
  const rowOf = new Map<string, number>();
  if (root !== undefined) rowOf.set(root.key, 0);
  items.forEach((item, i) => {
    rowOf.set(item.key, i + 1);
  });
  const x = (depth: number) => 14 + depth * STEP;
  const y = (row: number) => row * ROW + ROW / 2;
  const maxDepth = Math.max(0, ...rows.map((item) => item.depth));
  const width = x(maxDepth) + DOT + 4;
  const height = rows.length * ROW;
  return (
    <div
      className="relative"
      style={{ height, minWidth: width + 180 }}
      data-path-graph
    >
      <svg
        aria-hidden
        className="pointer-events-none absolute top-0 left-0"
        width={width}
        height={height}
      >
        {[
          ...items.filter((item) => item.branchEdge === true || !item.onPath),
          ...items.filter((item) => item.branchEdge !== true && item.onPath),
        ].map((item) => {
          if (
            item.kind === "root" ||
            (root !== undefined &&
              item.kind === "wiki" &&
              item.parentKey === undefined)
          )
            return null;
          const row = rowOf.get(item.key) ?? 0;
          const parentRow =
            item.parentKey === undefined ? 0 : (rowOf.get(item.parentKey) ?? 0);
          const parentDepth =
            rows[parentRow]?.depth ?? Math.max(0, item.depth - 1);
          const px = x(parentDepth);
          const cx = x(item.depth);
          const py = y(parentRow);
          const cy = y(row);
          const r = Math.min(8, cy - py, Math.max(0, cx - px));
          const edgeActive = item.branchEdge !== true && item.onPath;
          return (
            <path
              key={item.key}
              data-graph-edge={item.key}
              data-edge-kind={
                item.kind === "delegation"
                  ? "delegation"
                  : item.branchEdge === true
                    ? "branch"
                    : "column"
              }
              data-edge-tone={edgeActive ? "active" : "muted"}
              d={`M ${px} ${py} V ${cy - r} Q ${px} ${cy} ${px + r} ${cy} H ${cx}`}
              fill="none"
              strokeDasharray={
                item.kind === "delegation"
                  ? "3 2"
                  : item.closed
                    ? "4 3"
                    : undefined
              }
              strokeWidth={edgeActive ? 2.5 : 1.5}
              className={
                edgeActive ? "stroke-primary" : "stroke-muted-foreground/50"
              }
            />
          );
        })}
        {rows.map((item, row) => {
          const isCurrent = item.key !== undefined && item.key === current;
          const dotActive = isCurrent || item.onPath;
          return (
            <circle
              key={item.key ?? "main"}
              data-graph-dot={item.key ?? "main"}
              cx={x(item.depth)}
              cy={y(row)}
              opacity={item.closed ? 0.55 : undefined}
              r={DOT}
              strokeWidth={2}
              className={
                dotActive
                  ? "fill-primary stroke-primary"
                  : "fill-background stroke-muted-foreground"
              }
            />
          );
        })}
      </svg>
      <ol
        aria-label={listLabel}
        className="relative"
        onMouseLeave={onLeaveGraph}
      >
        {rows.map((item) => {
          const style = {
            height: ROW,
            paddingLeft: x(item.depth) + DOT + 8,
          };
          if (!item.clickable) {
            return (
              <li
                key="main"
                style={style}
                className="flex items-center font-medium text-sm"
              >
                メイン
              </li>
            );
          }
          const { key } = item;
          const isCurrent = key === current;
          const badge =
            item.kind === undefined ? undefined : KIND_BADGE[item.kind];
          const showLabelText =
            badge === undefined || item.label !== badge.label;
          const isSideColumn =
            item.kind === "side-chat" ||
            item.kind === "wiki" ||
            item.kind === undefined;
          return (
            <li key={key} style={style} className="group/row flex items-center">
              <button
                type="button"
                data-graph-node={key}
                data-graph-kind={item.kind}
                data-graph-parent={item.parentKey}
                data-graph-remembered-path={item.rememberedPath || undefined}
                aria-current={isCurrent ? "location" : undefined}
                disabled={item.disabled === true}
                title={item.label}
                className={cn(
                  "flex min-w-0 max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent",
                  isCurrent
                    ? "bg-accent font-semibold text-foreground ring-1 ring-primary/40"
                    : item.onPath
                      ? "font-semibold text-foreground"
                      : item.kind === "root" ||
                          item.kind === "question" ||
                          item.kind === "branch"
                        ? "text-foreground/90"
                        : "text-muted-foreground",
                )}
                onClick={() => onSelect(key)}
                onMouseEnter={() => onHoverNode?.(key)}
                onMouseLeave={() => onHoverNode?.(undefined)}
              >
                {badge !== undefined && (
                  <span
                    data-graph-badge={item.kind}
                    className={cn(
                      "shrink-0 rounded border px-1.5 py-0 text-[11px] font-medium leading-4",
                      badge.className,
                    )}
                  >
                    {badge.label}
                  </span>
                )}
                {showLabelText && (
                  <span className="min-w-0 truncate">{item.label}</span>
                )}
                {item.detached && (
                  <span className="shrink-0 rounded border px-1 text-[11px] text-muted-foreground">
                    別ウィンドウ
                  </span>
                )}
                {item.closed && (
                  <span className="shrink-0 rounded border border-dashed border-muted-foreground/50 px-1 text-[11px] text-muted-foreground">
                    閉じた
                  </span>
                )}
                {item.archived === true && (
                  <span className="shrink-0 rounded bg-muted px-1 py-0 text-[10px] text-muted-foreground">
                    アーカイブ済み
                  </span>
                )}
                {isCurrent && (
                  <span
                    data-graph-current-badge
                    className="shrink-0 rounded bg-primary px-1.5 py-0 text-[10px] font-medium text-primary-foreground leading-4"
                  >
                    現在地
                  </span>
                )}
                {isSideColumn && item.rememberedPath && (
                  <span className="sr-only">
                    （別のスレッドで表示していた経路）
                  </span>
                )}
                {isSideColumn && item.onPath && (
                  <span className="sr-only">（表示している経路）</span>
                )}
              </button>
              {archiveButton(item)}
              {item.closed && item.kind === "wiki" && onDismissNote && (
                <button
                  type="button"
                  className="inline-flex size-7 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={`${item.label}を履歴から非表示`}
                  title="最近閉じたノートから非表示"
                  onClick={() => onDismissNote(key)}
                >
                  <X className="size-4" aria-hidden />
                </button>
              )}
            </li>
          );
        })}
      </ol>
      {error && (
        <p role="alert" className="text-destructive text-xs">
          {error}
        </p>
      )}
    </div>
  );
};

/** 経路・分岐のグラフのダイアログ（#351・#644）。ノードを選ぶと移動して閉じる。 */
export const PathGraphDialog = ({
  open,
  onOpenChange,
  root,
  items,
  current,
  onSelect,
  title = "経路をグラフで表示",
  help = "メインから開いたカラムの経路です。塗りつぶした線とノードが、いま表示している経路です。ノードを選ぶと、その経路に切り替えます。",
  listLabel = "経路のグラフ",
  headerAction,
  controls,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  root?: PathGraphItem | undefined;
  items: readonly PathGraphItem[];
  current: string;
  onSelect: (key: string) => void;
  title?: string | undefined;
  help?: string | undefined;
  listLabel?: string | undefined;
  headerAction?: ReactNode;
  controls?: ReactNode;
}) => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title={title}
    help={help}
    headerAction={headerAction}
    className="max-w-xl"
  >
    {controls}
    <div className="max-h-[60dvh] overflow-auto">
      <PathGraph
        root={root}
        items={items}
        current={current}
        listLabel={listLabel}
        onSelect={(key) => {
          onSelect(key);
          onOpenChange(false);
        }}
      />
    </div>
  </Dialog>
);
