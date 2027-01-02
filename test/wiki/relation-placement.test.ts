import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  relationToGraphItems,
  VISUALIZATION_OK,
  VISUALIZATION_WIRE_NAME,
  type Visualization,
  visualizationOf,
  visualizationOutput,
} from "../../src/chat/visualization.ts";
import {
  graphLayout,
  withGridPositions,
} from "../../src/wiki/relation-graph.ts";
import {
  arrangeGraph,
  placeNewNodes,
  placeVisualization,
} from "../../src/wiki/relation-placement.ts";

type Relation = Extract<Visualization, { kind: "relation" }>;
const relation: Relation = {
  kind: "relation",
  title: "図",
  nodes: [
    { id: "a", label: "A", group: "分類", description: "説明" },
    { id: "b", label: "B" },
    { id: "c", label: "C" },
  ],
  edges: [
    { from: "a", to: "b", label: "呼ぶ" },
    { from: "b", to: "c" },
  ],
};
const nodesOf = (data: Visualization) =>
  data.kind === "relation" ? data.nodes : [];

test("座標の無い図は配置し、位置のほかは変えない", async () => {
  const placed = await placeVisualization(relation);
  expect(
    nodesOf(placed).every(({ x, y }) => x !== undefined && y !== undefined),
  ).toBe(true);
  expect({
    ...placed,
    nodes: nodesOf(placed).map(({ x: _x, y: _y, ...node }) => node),
  } as Visualization).toEqual(relation);
  // 座標のある図は、そのまま保つ。
  expect(await placeVisualization(placed)).toEqual(placed);
});

test("座標のあるノードは動かさず、無いノードだけをその下に足す", async () => {
  const items = relationToGraphItems({
    ...relation,
    nodes: [
      { id: "a", label: "A", x: 900, y: 400 },
      ...relation.nodes.slice(1),
    ],
  });
  const placed = await placeNewNodes(items);
  expect(placed[0]).toMatchObject({ x: 900, y: 400 });
  for (const item of placed.slice(1, 3))
    expect(item.kind === "node" && (item.y ?? 0)).toBeGreaterThan(400 + 58);
});

test("以前の図をデータで更新しても、表示していた位置を保つ", async () => {
  const shown = withGridPositions(relationToGraphItems(relation));
  expect(shown).toEqual(graphLayout(relationToGraphItems(relation)));
  const updated = await placeVisualization(
    {
      ...relation,
      nodes: [
        ...relation.nodes.map((node) => ({ ...node, label: `${node.label}2` })),
        { id: "d", label: "D" },
      ],
    },
    relation,
  );
  const after = relationToGraphItems(updated as Relation);
  for (const old of shown.filter(({ kind }) => kind === "node"))
    expect(after.find(({ id }) => id === old.id)).toMatchObject({
      x: old.kind === "node" ? old.x : undefined,
      y: old.kind === "node" ? old.y : undefined,
    });
});

test("並べ直すと手で動かした位置も変わり、線や名前は変わらない", async () => {
  const items = relationToGraphItems({
    ...relation,
    nodes: relation.nodes.map((node) => ({ ...node, x: 5000, y: 5000 })),
  });
  const layered = Result.unwrap(await arrangeGraph(items, "layered"));
  const radial = Result.unwrap(await arrangeGraph(items, "radial"));
  expect(layered).not.toEqual(items);
  expect(radial).not.toEqual(layered);
  expect(layered.map(({ id, label }) => [id, label])).toEqual(
    items.map(({ id, label }) => [id, label]),
  );
});

test("会話の図は作ったときの配置で表示し、以前の図は座標の無いまま返す", async () => {
  const part = {
    toolName: VISUALIZATION_WIRE_NAME,
    state: "output-available",
    input: relation,
  };
  const placed = await placeVisualization(relation);
  const output = visualizationOutput(relation, placed);
  expect(visualizationOf({ ...part, output })).toEqual(placed);
  expect(visualizationOf({ ...part, output: VISUALIZATION_OK })).toEqual(
    relation,
  );
  // 位置が読めない結果でも、図は表示する。
  expect(
    visualizationOf({ ...part, output: `${output.split("=")[0]}=x,y` }),
  ).toEqual(relation);
  // すべての位置を指定した図は、指定どおりに表示する。
  expect(visualizationOutput(placed, placed)).toBe(VISUALIZATION_OK);
});
