import { expect, test } from "bun:test";
import {
  flowMermaid,
  graphItemsToRelation,
  relationToGraphItems,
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

test("関係図（relation）を検証し、キャンバス要素と相互変換できる", () => {
  const relation = {
    kind: "relation" as const,
    title: "認証の構成",
    nodes: [
      {
        id: "web",
        label: "Web UI",
        x: 16,
        y: 20,
        evidence: [{ noteId: "n1", quote: "Web UI" }],
      },
      { id: "api", label: "API サーバ", inferred: true },
    ],
    edges: [{ from: "web", to: "api", label: "oRPC で通信" }],
  };
  const parsed = visualizationSchema.parse(relation);
  if (parsed.kind !== "relation") throw new Error("expected relation");
  const items = relationToGraphItems(parsed);
  expect(items).toEqual([
    {
      kind: "node",
      id: "web",
      label: "Web UI",
      evidence: [{ noteId: "n1", quote: "Web UI" }],
      inferred: false,
      x: 16,
      y: 20,
    },
    {
      kind: "node",
      id: "api",
      label: "API サーバ",
      evidence: [],
      inferred: true,
    },
    {
      kind: "edge",
      id: "e0",
      from: "web",
      to: "api",
      label: "oRPC で通信",
      evidence: [],
      inferred: false,
    },
  ]);
  expect(graphItemsToRelation(parsed.title, items)).toEqual({
    kind: "relation",
    title: "認証の構成",
    nodes: [
      {
        id: "web",
        label: "Web UI",
        x: 16,
        y: 20,
        evidence: [{ noteId: "n1", quote: "Web UI" }],
      },
      { id: "api", label: "API サーバ", inferred: true },
    ],
    edges: [{ id: "e0", from: "web", to: "api", label: "oRPC で通信" }],
  });
  expect(
    visualizationSchema.safeParse({
      ...relation,
      edges: [{ id: "web", from: "web", to: "api" }],
    }).success,
  ).toBe(false);
  expect(
    visualizationSchema.safeParse({
      ...relation,
      edges: [{ from: "web", to: "missing" }],
    }).success,
  ).toBe(false);
});
