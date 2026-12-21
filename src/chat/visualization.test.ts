import { expect, test } from "bun:test";
import {
  flowMermaid,
  VISUALIZATION_OK,
  VISUALIZATION_WIRE_NAME,
  visualizationOf,
  visualizationSchema,
} from "./visualization.ts";

const chart = {
  kind: "bar" as const,
  title: "四半期の集計",
  categories: ["春", "夏"],
  series: [{ name: "実績", values: [10, -5] }],
};

test("成功した Monet ツールの型が正しい結果だけを描画する", () => {
  const part = {
    toolName: VISUALIZATION_WIRE_NAME,
    state: "output-available",
    input: chart,
    output: VISUALIZATION_OK,
  };
  expect(visualizationOf(part)).toEqual(chart);
  expect(visualizationOf({ ...part, state: "output-error" })).toBeUndefined();
  expect(
    visualizationOf({ ...part, toolName: "mcp__other__visualize" }),
  ).toBeUndefined();
  expect(
    visualizationOf({ ...part, output: "different result" }),
  ).toBeUndefined();
  expect(
    visualizationOf({ ...part, input: { ...chart, categories: ["春"] } }),
  ).toBeUndefined();
  expect(
    visualizationSchema.safeParse({ ...chart, html: "<b>別の文言</b>" })
      .success,
  ).toBe(false);
});

test("フロー図は参照先を検証し、文言を構文として解釈しない", () => {
  const flow = {
    kind: "flow",
    title: "集計",
    nodes: [
      { id: "x", label: '受付"\nend' },
      { id: "y", label: "完了" },
    ],
    edges: [{ from: "x", to: "y" }],
  } as const;
  const valid = visualizationSchema.parse(flow);
  if (valid.kind !== "flow") throw new Error("expected flow");
  expect(flowMermaid(valid)).toBe(
    'flowchart TD\nn0["受付#34; end"]\nn1["完了"]\nn0 --> n1',
  );
  expect(
    visualizationSchema.safeParse({ ...flow, edges: [{ from: "x", to: "z" }] })
      .success,
  ).toBe(false);
});
