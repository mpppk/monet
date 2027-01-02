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
  overlappingFrames,
  relationFrames,
} from "../../src/wiki/relation-frames.ts";
import {
  graphLayout,
  withGridPositions,
} from "../../src/wiki/relation-graph.ts";
import { RELATION_LAYOUTS } from "../../src/wiki/relation-layout-options.ts";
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

/** 2 つの枠・1 件だけの枠・枠の無いノード・孤立ノードと、枠の内外をまたぐ循環。 */
const framed: Relation = {
  kind: "relation",
  title: "枠のある図",
  nodes: [
    { id: "user", label: "利用者" },
    { id: "web", label: "Web", frame: "画面" },
    { id: "app", label: "アプリ", frame: "画面" },
    { id: "api", label: "API", frame: "サーバ" },
    { id: "db", label: "DB", frame: "サーバ" },
    { id: "job", label: "集計", frame: "サーバ" },
    { id: "mail", label: "メール", frame: "外部" },
    { id: "alone", label: "未接続" },
    { id: "idle", label: "枠の中の未接続", frame: "サーバ" },
  ],
  edges: [
    { from: "user", to: "web", label: "操作する" },
    { from: "user", to: "app", label: "操作する" },
    { from: "web", to: "api", label: "呼ぶ" },
    { from: "app", to: "api", label: "呼ぶ" },
    { from: "api", to: "db", label: "読み書き" },
    { from: "db", to: "job", label: "集計する" },
    { from: "job", to: "api", label: "結果" },
    { from: "job", to: "mail", label: "知らせる" },
    { from: "mail", to: "user", label: "届く" },
  ],
};
const noCardOverlaps = (items: ReturnType<typeof relationToGraphItems>) => {
  const nodes = items.filter((item) => item.kind === "node");
  return nodes.every((a, i) =>
    nodes
      .slice(i + 1)
      .every(
        (b) =>
          Math.abs((a.x ?? 0) - (b.x ?? 0)) >= 144 ||
          Math.abs((a.y ?? 0) - (b.y ?? 0)) >= 58,
      ),
  );
};
const expectFramed = (items: ReturnType<typeof relationToGraphItems>) => {
  expect(overlappingFrames(items)).toEqual([]);
  expect(noCardOverlaps(items)).toBe(true);
  for (const { x, y } of relationFrames(items)) {
    expect(x).toBeGreaterThanOrEqual(0);
    expect(y).toBeGreaterThanOrEqual(0);
  }
};

for (const { id, label } of RELATION_LAYOUTS)
  test(`「${label}」で並べ直しても、枠どうしや枠の外のノードと重ならない`, async () => {
    const items = relationToGraphItems(framed);
    const placed = Result.unwrap(await arrangeGraph(items, id));
    expectFramed(placed);
    expect(relationFrames(placed).map((f) => [f.name, f.nodeIds])).toEqual(
      relationFrames(items).map((f) => [f.name, f.nodeIds]),
    );
    // 枠が多く、線がまたぐ大きな図。
    const large = relationToGraphItems({
      kind: "relation",
      title: "大きな図",
      nodes: Array.from({ length: 60 }, (_, i) => ({
        id: `n${i}`,
        label: `n${i}`,
        ...(i % 7 === 0 ? {} : { frame: `枠${i % 7}` }),
      })),
      edges: Array.from({ length: 60 }, (_, i) => ({
        from: `n${i}`,
        to: `n${(i * 11 + 5) % 60}`,
        label: "線",
      })),
    });
    expectFramed(Result.unwrap(await arrangeGraph(large, id)));
  }, 30_000);

test("枠のある図の初期配置は重ならず、位置を指定すれば枠もそのまま保つ", async () => {
  const placed = (await placeVisualization(framed)) as Relation;
  expectFramed(relationToGraphItems(placed));
  const moved: Relation = {
    ...placed,
    nodes: placed.nodes.map((node) =>
      node.id === "alone"
        ? { ...node, x: placed.nodes[3]?.x, y: placed.nodes[3]?.y }
        : node,
    ),
  };
  expect(await placeVisualization(moved, placed)).toEqual(moved);
});

test("枠にノードが増えるか所属が変わって重なったら、その枠だけを動かす", async () => {
  const placed = (await placeVisualization(framed)) as Relation;
  const at = (data: Relation, id: string) => {
    const node = data.nodes.find((entry) => entry.id === id);
    return [node?.x, node?.y];
  };
  const unplaced = placed.nodes.map(({ x: _x, y: _y, ...node }) => node);
  const grown = (await placeVisualization(
    {
      ...placed,
      nodes: [...unplaced, { id: "extra", label: "追加", frame: "画面" }],
    },
    placed,
  )) as Relation;
  expectFramed(relationToGraphItems(grown));
  for (const { id, frame } of framed.nodes)
    if (frame !== "画面") expect(at(grown, id)).toEqual(at(placed, id));

  const joined = (await placeVisualization(
    {
      ...placed,
      nodes: unplaced.map((node) =>
        node.id === "user" ? { ...node, frame: "外部" } : node,
      ),
    },
    placed,
  )) as Relation;
  expectFramed(relationToGraphItems(joined));
  for (const { id, frame } of framed.nodes)
    if (frame !== "外部" && id !== "user")
      expect(at(joined, id)).toEqual(at(placed, id));
});
