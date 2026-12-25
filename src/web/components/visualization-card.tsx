// biome-ignore-all lint/suspicious/noArrayIndexKey: Recorded chart data is immutable and can contain repeated labels.
import { useId, useState } from "react";
import { flowMermaid, type Visualization } from "../../chat/visualization.ts";
import { originalFlowNodes } from "../lib/diagram-quote.ts";
import { Markdown } from "./markdown.tsx";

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

export function VisualizationCard({ data }: { data: Visualization }) {
  const titleId = useId();
  return (
    <figure
      aria-labelledby={titleId}
      className="min-w-0 rounded-lg border bg-card p-3"
      data-visualization={data.kind}
      ref={(element) => {
        if (element && data.kind === "flow")
          originalFlowNodes.set(element, data.nodes);
      }}
    >
      <figcaption id={titleId} className="mb-2 font-medium">
        {data.title}
      </figcaption>
      {data.kind === "flow" ? (
        <Markdown text={`\`\`\`mermaid\n${flowMermaid(data)}\n\`\`\``} />
      ) : (
        <NumericChart data={data} />
      )}
    </figure>
  );
}

function NumericChart({
  data,
}: {
  data: Exclude<Visualization, { kind: "flow" }>;
}) {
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
    <div className="space-y-2">
      {data.unit !== undefined && (
        <p className="text-xs text-muted-foreground">{data.unit}</p>
      )}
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
      <svg
        role="img"
        aria-label={data.kind === "bar" ? "棒グラフ" : "折れ線グラフ"}
        viewBox="0 0 520 194"
        className="h-auto w-full overflow-visible"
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
    </div>
  );
}
