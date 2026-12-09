import { useEffect, useId, useRef } from "react";
import { cn } from "../lib/utils.ts";
import { Dialog } from "./ui/dialog.tsx";

/** グラフに出すカラム（#351）。上から順（メインから深さ優先、開いた順）。 */
export type PathGraphItem = {
  key: string;
  /** 開いた元のカラム（メインなら undefined）。 */
  parentKey: string | undefined;
  /** メインからの深さ（メインのすぐ右が 1）。 */
  depth: number;
  /** 表示している経路にあるか。 */
  onPath: boolean;
  /** カラムの種類と名前（「会話「…」」「ノート「…」」など）。 */
  label: string;
  kind?: "root" | "branch" | "fork" | "side-chat" | "wiki";
  branchEdge?: boolean;
  archived?: boolean;
  disabled?: boolean;
};

const kindLabels = {
  root: "会話",
  branch: "分岐",
  fork: "分岐点",
  "side-chat": "サイドチャット",
  wiki: "Wikiノート",
};

const ROW = 36;
const STEP = 22;
const DOT = 5;

/**
 * カラムの経路のグラフ（#351）。メインを根に、表示している経路と、隠している別の経路を
 * Git のコミットグラフのようにノードと分岐線で描く。表示している経路は塗りつぶしと太字で強調する。
 * ノードはボタンなので、ポインター・キーボード・タッチのどれでも名前を確かめて選べる。
 */
export const PathGraph = ({
  items,
  root,
  current,
  onSelect,
}: {
  items: readonly PathGraphItem[];
  root?: PathGraphItem | undefined;
  /** いまのカラム（グラフを開いたカラム）。 */
  current: string;
  onSelect: (key: string) => void;
}) => {
  const graphList = useRef<HTMLOListElement>(null);
  const labelId = useId();
  useEffect(() => {
    graphList.current
      ?.querySelector(`[data-graph-node="${CSS.escape(current)}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [current]);
  const rows = [
    root ??
      ({
        key: undefined,
        parentKey: undefined,
        depth: 0,
        onPath: true,
        label: "メイン",
      } as const),
    ...items,
  ];
  const rowOf = new Map(rows.map((item, index) => [item.key, index]));
  const x = (depth: number) => 14 + depth * STEP;
  const y = (row: number) => row * ROW + ROW / 2;
  const maxDepth = Math.max(0, ...items.map((item) => item.depth));
  const width = x(maxDepth) + DOT + 4;
  const height = rows.length * ROW;
  const isActiveEdge = (item: PathGraphItem) =>
    item.onPath && item.branchEdge !== true;
  const edges = [
    ...items.filter((item) => !isActiveEdge(item)),
    ...items.filter(isActiveEdge),
  ];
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
        {edges.map((item) => {
          const row = rowOf.get(item.key) ?? 0;
          const parentRow =
            item.parentKey === undefined ? 0 : (rowOf.get(item.parentKey) ?? 0);
          const px = x(item.depth - 1);
          const cx = x(item.depth);
          const py = y(parentRow);
          const cy = y(row);
          const r = Math.min(8, cy - py);
          const active = isActiveEdge(item);
          return (
            <path
              key={item.key}
              d={`M ${px} ${py} V ${cy - r} Q ${px} ${cy} ${px + r} ${cy} H ${cx}`}
              fill="none"
              data-branch-edge={item.branchEdge ? "" : undefined}
              strokeWidth={active ? 2.5 : 1.5}
              className={
                active ? "stroke-primary" : "stroke-muted-foreground/50"
              }
            />
          );
        })}
        {rows.map((item, row) => (
          <circle
            key={item.key ?? "main"}
            cx={x(item.depth)}
            cy={y(row)}
            r={DOT}
            strokeWidth={2}
            className={
              item.onPath || item.key === current
                ? "fill-primary stroke-primary"
                : "fill-background stroke-muted-foreground"
            }
          />
        ))}
      </svg>
      <ol ref={graphList} aria-label="経路のグラフ" className="relative">
        {rows.map((item, index) => {
          const style = {
            height: ROW,
            paddingLeft: x(item.depth) + DOT + 8,
          };
          if (item.key === undefined) {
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
          const kindId =
            item.kind === undefined ? undefined : `${labelId}-${index}`;
          return (
            <li key={key} style={style} className="flex items-center gap-1.5">
              {item.kind !== undefined && (
                <span
                  id={kindId}
                  className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-muted-foreground text-xs"
                >
                  {item.archived
                    ? `${kindLabels[item.kind]}・アーカイブ済み`
                    : kindLabels[item.kind]}
                </span>
              )}
              <button
                type="button"
                data-graph-node={key}
                data-graph-kind={item.kind}
                disabled={item.disabled}
                aria-describedby={kindId}
                aria-current={key === current ? "location" : undefined}
                title={item.label}
                className={cn(
                  "min-w-0 max-w-full truncate rounded px-1.5 py-0.5 text-left text-sm enabled:hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                  item.onPath ? "font-semibold" : "text-muted-foreground",
                  key === current && "bg-accent",
                )}
                onClick={() => onSelect(key)}
              >
                {item.label}
                {item.onPath &&
                  (item.kind === undefined ||
                    item.kind === "side-chat" ||
                    item.kind === "wiki") && (
                    <span className="sr-only">（表示している経路）</span>
                  )}
              </button>
            </li>
          );
        })}
      </ol>
    </div>
  );
};

/** 経路のグラフのダイアログ（#351）。ノードを選ぶと、その経路に切り替えて閉じる。 */
export const PathGraphDialog = ({
  open,
  onOpenChange,
  items,
  root,
  current,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly PathGraphItem[];
  root?: PathGraphItem | undefined;
  current: string;
  onSelect: (key: string) => void;
}) => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title="経路をグラフで表示"
    help={
      root === undefined
        ? "メインから開いたカラムの経路です。塗りつぶした線とノードが、いま表示している経路です。ノードを選ぶと、その経路に切り替えます。"
        : "会話の分岐とサイドカラムを表示します。分岐点を選ぶと元の回答に移り、サイドカラムを選ぶとそのカラムまでの経路を開きます。"
    }
    className="max-w-xl"
  >
    <div className="max-h-[60dvh] overflow-auto">
      <PathGraph
        items={items}
        root={root}
        current={current}
        onSelect={(key) => {
          onSelect(key);
          onOpenChange(false);
        }}
      />
    </div>
  </Dialog>
);
