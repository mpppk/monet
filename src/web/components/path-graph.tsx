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
  current,
  onSelect,
}: {
  items: readonly PathGraphItem[];
  /** いまのカラム（グラフを開いたカラム）。 */
  current: string;
  onSelect: (key: string) => void;
}) => {
  const rows = [
    {
      key: undefined,
      parentKey: undefined,
      depth: 0,
      onPath: true,
      label: "メイン",
    } as const,
    ...items,
  ];
  const rowOf = new Map(items.map((item, i) => [item.key, i + 1]));
  const x = (depth: number) => 14 + depth * STEP;
  const y = (row: number) => row * ROW + ROW / 2;
  const maxDepth = Math.max(0, ...items.map((item) => item.depth));
  const width = x(maxDepth) + DOT + 4;
  const height = rows.length * ROW;
  return (
    <div className="relative" style={{ height }} data-path-graph>
      <svg
        aria-hidden
        className="pointer-events-none absolute top-0 left-0"
        width={width}
        height={height}
      >
        {items.map((item) => {
          const row = rowOf.get(item.key) ?? 0;
          const parentRow =
            item.parentKey === undefined ? 0 : (rowOf.get(item.parentKey) ?? 0);
          const px = x(item.depth - 1);
          const cx = x(item.depth);
          const py = y(parentRow);
          const cy = y(row);
          const r = Math.min(8, cy - py);
          return (
            <path
              key={item.key}
              d={`M ${px} ${py} V ${cy - r} Q ${px} ${cy} ${px + r} ${cy} H ${cx}`}
              fill="none"
              strokeWidth={item.onPath ? 2.5 : 1.5}
              className={
                item.onPath ? "stroke-primary" : "stroke-muted-foreground/50"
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
              item.onPath
                ? "fill-primary stroke-primary"
                : "fill-background stroke-muted-foreground"
            }
          />
        ))}
      </svg>
      <ol aria-label="経路のグラフ" className="relative">
        {rows.map((item) => {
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
          return (
            <li key={key} style={style} className="flex items-center">
              <button
                type="button"
                data-graph-node={key}
                aria-current={key === current ? "location" : undefined}
                title={item.label}
                className={cn(
                  "max-w-full truncate rounded px-1.5 py-0.5 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring",
                  item.onPath ? "font-semibold" : "text-muted-foreground",
                  key === current && "bg-accent",
                )}
                onClick={() => onSelect(key)}
              >
                {item.label}
                {item.onPath && (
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
  current,
  onSelect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  items: readonly PathGraphItem[];
  current: string;
  onSelect: (key: string) => void;
}) => (
  <Dialog
    open={open}
    onOpenChange={onOpenChange}
    title="経路をグラフで表示"
    description="メインから開いたカラムの経路です。塗りつぶした線とノードが、いま表示している経路です。ノードを選ぶと、その経路に切り替えます。"
    className="max-w-xl"
  >
    <div className="max-h-[60dvh] overflow-auto">
      <PathGraph
        items={items}
        current={current}
        onSelect={(key) => {
          onSelect(key);
          onOpenChange(false);
        }}
      />
    </div>
  </Dialog>
);
