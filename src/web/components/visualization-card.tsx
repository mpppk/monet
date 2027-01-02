// biome-ignore-all lint/suspicious/noArrayIndexKey: Recorded chart data is immutable and can contain repeated labels.
import { Maximize2, X } from "lucide-react";
import {
  type ReactNode,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  flowMermaid,
  type RelationVisualization,
  relationToGraphItems,
  type Visualization,
} from "../../chat/visualization.ts";
import { withGridPositions } from "../../wiki/relation-graph.ts";
import { originalFlowNodes } from "../lib/diagram-quote.ts";
import { relationGroups } from "../lib/relation-groups.ts";
import { cn } from "../lib/utils.ts";
import { Markdown } from "./markdown.tsx";
import { RelationDetails } from "./relation-details.tsx";
import { RelationFlowCanvas } from "./relation-flow-canvas.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog } from "./ui/dialog.tsx";

const colors = [
  "#2563eb",
  "#b45309",
  "#047857",
  "#9333ea",
  "#be123c",
  "#0e7490",
];
const format = new Intl.NumberFormat("ja", { maximumSignificantDigits: 8 });
const formatAxis = new Intl.NumberFormat("ja", {
  notation: "compact",
  maximumSignificantDigits: 3,
});
const noop = () => {};

/**
 * 図の出し方。thumbnail は一覧の縮小表示で、系列の切り替えとデータの表を出さない。
 * full は全画面で、親の高さいっぱいに広げる。
 */
type View = "inline" | "thumbnail" | "full";
const FULL_BODY = "flex min-h-0 flex-1 flex-col gap-2 *:shrink-0";

function RelationChart({
  data,
  view,
}: {
  data: RelationVisualization;
  view: View;
}) {
  const thumbnail = view === "thumbnail";
  const full = view === "full";
  const [selected, setSelected] = useState<string>();
  const serialized = JSON.stringify(data);
  // biome-ignore lint/correctness/useExhaustiveDependencies: data の内容が同じなら再描画で React Flow の配置計測をリセットしない
  const items = useMemo(
    () => withGridPositions(relationToGraphItems(data)),
    [serialized],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: serialized で同一性を比較する
  const nodeLabel = useMemo(
    () => new Map(data.nodes.map((node) => [node.id, node.label])),
    [serialized],
  );
  const item = items.find(({ id }) => id === selected);
  const root = useRef<HTMLDivElement>(null);
  const open = item !== undefined;
  // 線を押したときや、詳細の中のボタンが入れ替わったときは、フォーカスが図を含む枠
  // （サイドチャットなど。無ければ body）に移る。そのときも Escape で閉じられるよう文書で受け、
  // 入力欄など図の外の Escape には触れない。
  useEffect(() => {
    const element = root.current;
    if (!open || element === null) return;
    const doc = element.ownerDocument;
    const close = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      const target = event.target as Node;
      if (!target.contains(element) && !element.contains(target)) return;
      event.stopPropagation();
      setSelected(undefined);
    };
    doc.addEventListener("keydown", close, true);
    return () => doc.removeEventListener("keydown", close, true);
  }, [open]);
  const hasGroup = [...data.nodes, ...data.edges].some(({ group }) => group);
  const hasFrame = data.nodes.some(({ frame }) => frame);
  const hasDescription = [...data.nodes, ...data.edges].some(
    ({ description }) => description,
  );
  const detailHeads = (
    <>
      {hasGroup && (
        <th scope="col" className="px-2">
          グループ
        </th>
      )}
      {hasDescription && (
        <th scope="col" className="px-2">
          説明
        </th>
      )}
    </>
  );
  const detailCells = (row: {
    group?: string | undefined;
    description?: string | undefined;
  }) => (
    <>
      {hasGroup && <td className="px-2">{row.group}</td>}
      {hasDescription && (
        <td className="whitespace-pre-wrap px-2">{row.description}</td>
      )}
    </>
  );
  return (
    <div className={full ? FULL_BODY : "space-y-2"}>
      <div
        className={cn(
          "@container w-full overflow-hidden",
          thumbnail ? "h-36" : "rounded border",
          full && "min-h-80 flex-1",
        )}
        data-relation-chart=""
        ref={root}
      >
        <div
          className={cn(
            "flex flex-col",
            thumbnail
              ? "h-full"
              : full
                ? "h-full @lg:flex-row"
                : "@lg:h-80 @lg:flex-row",
          )}
        >
          <div
            className={cn(
              "min-w-0",
              thumbnail
                ? "h-full"
                : full
                  ? "min-h-0 flex-1"
                  : "h-80 @lg:h-full @lg:flex-1",
            )}
          >
            <RelationFlowCanvas
              items={items}
              selected={item?.id}
              readOnly
              compact
              thumbnail={thumbnail}
              // 全画面では、大きな図も全体を見られるようにする
              minZoom={full ? 0.02 : undefined}
              onSelect={thumbnail ? noop : setSelected}
              onMove={noop}
              onConnect={noop}
              onSelection={noop}
            />
          </div>
          {item !== undefined && (
            <RelationDetails
              key={item.id}
              item={item}
              items={items}
              groups={relationGroups(items)}
              onSelect={setSelected}
              onClose={() => setSelected(undefined)}
            />
          )}
        </div>
      </div>
      {!thumbnail && (
        <details className="text-xs">
          <summary className="cursor-pointer">データを表示</summary>
          <div className="mt-1 space-y-2 overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr>
                  <th scope="col">ノード</th>
                  <th scope="col" className="px-2">
                    ID
                  </th>
                  {hasFrame && (
                    <th scope="col" className="px-2">
                      枠
                    </th>
                  )}
                  {detailHeads}
                </tr>
              </thead>
              <tbody>
                {data.nodes.map((node) => (
                  <tr key={node.id}>
                    <th scope="row" className="font-normal">
                      {node.label}
                      {node.inferred ? "（推定）" : ""}
                    </th>
                    <td className="px-2 font-mono">{node.id}</td>
                    {hasFrame && <td className="px-2">{node.frame}</td>}
                    {detailCells(node)}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.edges.length > 0 && (
              <table className="w-full text-left">
                <thead>
                  <tr>
                    <th scope="col">起点</th>
                    <th scope="col" className="px-2">
                      関係
                    </th>
                    <th scope="col" className="px-2">
                      終点
                    </th>
                    {detailHeads}
                  </tr>
                </thead>
                <tbody>
                  {data.edges.map((edge, index) => (
                    <tr key={edge.id ?? `${edge.from}-${edge.to}-${index}`}>
                      <td>{nodeLabel.get(edge.from) ?? edge.from}</td>
                      <td className="px-2">
                        {edge.label || "→"}
                        {edge.inferred ? "（推定）" : ""}
                      </td>
                      <td className="px-2">
                        {nodeLabel.get(edge.to) ?? edge.to}
                      </td>
                      {detailCells(edge)}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </details>
      )}
    </div>
  );
}

export function VisualizationCard({
  data,
  view = "inline",
}: {
  data: Visualization;
  view?: View;
}) {
  const titleId = useId();
  const [fullscreen, setFullscreen] = useState(false);
  const thumbnail = view === "thumbnail";
  const full = view === "full";
  return (
    <figure
      aria-labelledby={titleId}
      className={cn(
        "min-w-0 bg-card p-3",
        thumbnail ? "h-full" : "rounded-lg border",
        full && "flex min-h-full flex-1 flex-col",
      )}
      data-visualization-full={full ? "" : undefined}
      data-visualization-thumbnail={thumbnail ? "" : undefined}
      data-visualization={data.kind}
      ref={(element) => {
        if (element && data.kind === "flow")
          originalFlowNodes.set(element, data.nodes);
      }}
    >
      <figcaption
        className={cn(
          "mb-2 flex items-start gap-2 font-medium",
          // 全画面ではダイアログの見出しに出す
          full && "sr-only",
        )}
      >
        <span
          id={titleId}
          className={cn("min-w-0 flex-1", thumbnail && "truncate")}
        >
          {data.title}
        </span>
        {/* フロー図には、図の要素を引用できる Streamdown の全画面表示がある */}
        {view === "inline" && data.kind !== "flow" && (
          <VisualizationFullscreen
            data={data}
            open={fullscreen}
            onOpenChange={setFullscreen}
            trigger={
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="-my-1 size-7 shrink-0"
                aria-label="全画面で表示"
                title="全画面で表示"
              >
                <Maximize2 aria-hidden />
              </Button>
            }
          />
        )}
      </figcaption>
      {data.kind === "flow" ? (
        <Markdown text={`\`\`\`mermaid\n${flowMermaid(data)}\n\`\`\``} />
      ) : data.kind === "relation" ? (
        <RelationChart data={data} view={view} />
      ) : (
        <NumericChart data={data} view={view} />
      )}
    </figure>
  );
}

/** 図の全画面表示。閉じると、開いたボタンにフォーカスが戻る。 */
export function VisualizationFullscreen({
  data,
  open,
  onOpenChange,
  trigger,
  actions,
  children,
  onEscape,
}: {
  data: Visualization;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  trigger: ReactNode;
  /** 閉じるボタンの前に置く操作。 */
  actions?: ReactNode;
  /** 図の横（幅が狭ければ上）に出す内容。 */
  children?: ReactNode;
  /** Escape を受けて、全画面を閉じずに済ませたら true を返す。 */
  onEscape?: () => boolean;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={data.title}
      trigger={trigger}
      className="inset-0 flex h-dvh max-h-none w-full max-w-none translate-x-0 translate-y-0 flex-col gap-3 overflow-hidden rounded-none border-0 p-3 sm:p-4"
      onEscapeKeyDown={(event) => {
        // 図に渡すと、フォーカスのあるノードを React Flow が選び直して詳細が開く
        event.stopPropagation();
        // 関係図の詳細が開いていれば、先にそれだけを閉じる（閉じるのは RelationChart）
        const target = event.target as Element;
        const chart = target.ownerDocument
          .querySelector("[data-visualization-full] [data-relation-details]")
          ?.closest("[data-relation-chart]");
        const details =
          chart != null && (target.contains(chart) || chart.contains(target));
        if (details || onEscape?.() === true) event.preventDefault();
      }}
      headerAction={
        <>
          {actions}
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0"
            aria-label="全画面表示を閉じる"
            title="全画面表示を閉じる"
            onClick={() => onOpenChange(false)}
          >
            <X aria-hidden />
          </Button>
        </>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row-reverse">
        {children}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto">
          <VisualizationCard data={data} view="full" />
        </div>
      </div>
    </Dialog>
  );
}

function NumericChart({
  data,
  view,
}: {
  data: Exclude<Visualization, { kind: "flow" | "relation" }>;
  view: View;
}) {
  const thumbnail = view === "thumbnail";
  const full = view === "full";
  const [hidden, setHidden] = useState<ReadonlySet<number>>(() => new Set());
  const shown = data.series
    .map((series, index) => ({ ...series, index }))
    .filter(({ index }) => !hidden.has(index));
  const numbers = data.series.flatMap(({ values }) => values);
  const lo = Math.min(0, ...numbers);
  const hi = Math.max(0, ...numbers);
  const max = hi === lo ? 1 : hi;
  const left = 54,
    top = 12,
    height = 154,
    plotWidth = 448;
  const stride = plotWidth / data.categories.length;
  const x = (i: number) => left + (i + 0.5) * stride;
  const y = (n: number) => top + ((max - n) / (max - lo)) * height;
  const ticks = [max, lo + (max - lo) / 2, lo];
  const barWidth = Math.min(36, (stride * 0.75) / Math.max(shown.length, 1));
  return (
    <div className={full ? FULL_BODY : "space-y-2"}>
      {data.unit !== undefined && (
        <p className="text-xs text-muted-foreground">{data.unit}</p>
      )}
      {!thumbnail && (
        <fieldset className="flex min-w-0 flex-wrap gap-2">
          <legend className="sr-only">表示する系列</legend>
          {data.series.map(({ name }, index) => (
            <button
              key={`${name}-${index}`}
              type="button"
              className="inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs aria-pressed:bg-muted aria-pressed:font-medium"
              aria-pressed={!hidden.has(index)}
              onClick={() =>
                setHidden((previous) => {
                  const next = new Set(previous);
                  if (next.has(index)) next.delete(index);
                  else next.add(index);
                  return next;
                })
              }
            >
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ backgroundColor: colors[index] }}
              />
              {name}
            </button>
          ))}
        </fieldset>
      )}
      <svg
        role="img"
        aria-label={data.kind === "bar" ? "棒グラフ" : "折れ線グラフ"}
        viewBox="0 0 520 194"
        className={cn(
          "w-full overflow-visible",
          full ? "min-h-48 flex-1" : "h-auto",
        )}
      >
        {ticks.map((tick) => (
          <g key={tick}>
            <line
              x1={left}
              x2={left + plotWidth}
              y1={y(tick)}
              y2={y(tick)}
              stroke="currentColor"
              opacity=".18"
            />
            <text
              x={left - 6}
              y={y(tick)}
              textAnchor="end"
              dominantBaseline="middle"
              fill="currentColor"
              fontSize="10"
            >
              {formatAxis.format(tick)}
            </text>
          </g>
        ))}
        <line
          x1={left}
          x2={left + plotWidth}
          y1={y(0)}
          y2={y(0)}
          stroke="currentColor"
          opacity=".45"
        />
        {data.categories.map((category, i) =>
          i % Math.max(1, Math.ceil(data.categories.length / 7)) === 0 ? (
            <text
              key={`${category}-${i}`}
              x={x(i)}
              y={185}
              textAnchor="middle"
              fill="currentColor"
              fontSize="10"
            >
              {Array.from(category).length > 7
                ? `${Array.from(category).slice(0, 6).join("")}…`
                : category}
            </text>
          ) : null,
        )}
        {shown.map(({ name, values, index }, visibleIndex) => (
          <g key={`${name}-${index}`} fill={colors[index]}>
            {data.kind === "line" && (
              <polyline
                points={values
                  .map((value, i) => `${x(i)},${y(value)}`)
                  .join(" ")}
                stroke={colors[index]}
                strokeWidth="2"
                fill="none"
              />
            )}
            {values.map((value, i) => {
              const tooltip = `${data.categories[i]} · ${name}: ${format.format(value)}${data.unit === undefined ? "" : ` ${data.unit}`}`;
              return data.kind === "line" ? (
                <circle
                  key={`${data.categories[i]}-${i}`}
                  cx={x(i)}
                  cy={y(value)}
                  r="3"
                >
                  <title>{tooltip}</title>
                </circle>
              ) : (
                <rect
                  key={`${data.categories[i]}-${i}`}
                  x={x(i) + (visibleIndex - shown.length / 2) * barWidth}
                  y={Math.min(y(0), y(value))}
                  width={barWidth * 0.9}
                  height={Math.max(1, Math.abs(y(value) - y(0)))}
                >
                  <title>{tooltip}</title>
                </rect>
              );
            })}
          </g>
        ))}
      </svg>
      {!thumbnail && (
        <details className="text-xs">
          <summary className="cursor-pointer">データを表示</summary>
          <div className="overflow-x-auto">
            <table className="mt-1 w-full text-left">
              <thead>
                <tr>
                  <th scope="col">カテゴリ</th>
                  {shown.map(({ index, name }) => (
                    <th key={`${name}-${index}`} scope="col" className="px-2">
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.categories.map((category, i) => (
                  <tr key={`${category}-${i}`}>
                    <th scope="row" className="font-normal">
                      {category}
                    </th>
                    {shown.map(({ index, name, values }) => (
                      <td key={`${name}-${index}`} className="px-2">
                        {format.format(values[i] ?? 0)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}
