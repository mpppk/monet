import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { Result } from "@praha/byethrow";
import {
  type LayoutGraph,
  layoutGraph,
} from "../../src/wiki/relation-layout.ts";
import {
  RELATION_COORDINATE_MAX,
  RELATION_LAYOUTS,
  RELATION_NODE_HEIGHT,
  RELATION_NODE_WIDTH,
  relationLabelWidth,
} from "../../src/wiki/relation-layout-options.ts";

type Rect = { x: number; y: number; width: number; height: number };
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  b.x < a.x + a.width &&
  a.y < b.y + b.height &&
  b.y < a.y + a.height;
const inside = (inner: Rect, outer: Rect) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height;

const graphOf = (
  count: number,
  edges: readonly (readonly [number, number])[],
  label = "関連する",
): LayoutGraph => ({
  nodes: Array.from({ length: count }, (_, i) => ({ id: `n${i}` })),
  edges: edges.map(([from, to]) => ({ from: `n${from}`, to: `n${to}`, label })),
});
const layout = async (...args: Parameters<typeof layoutGraph>) => {
  const result = Result.unwrap(await layoutGraph(...args));
  const rect = (id: string): Rect => {
    const at = result.nodes.get(id);
    if (at === undefined) throw new Error(`${id} が配置されていません`);
    return { ...at, width: RELATION_NODE_WIDTH, height: RELATION_NODE_HEIGHT };
  };
  return { ...result, rect };
};

/** 上限に近い図の配置は CPU を 1 秒ほど使うので、ほかの処理で混んでいても終わる長さにする。 */
const TIMEOUT = 30_000;
const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const graphs: Record<string, LayoutGraph> = {
  "1 つだけのノード": graphOf(1, []),
  つながりの無いノード: graphOf(12, []),
  "循環・相互の線・孤立ノード": graphOf(9, [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 0],
    [2, 4],
    [4, 2],
    [5, 6],
    [6, 5],
  ]),
  合流する流れ: graphOf(6, [
    [0, 1],
    [0, 2],
    [1, 3],
    [2, 3],
    [3, 4],
    [0, 5],
  ]),
  "自分への線と、無いノードへの線": graphOf(2, [
    [0, 0],
    [0, 1],
    [1, 99],
  ]),
  "中心から広がる 30 ノード": graphOf(
    30,
    range(29).map((i) => [0, i + 1] as const),
  ),
  上限に近い長い鎖: graphOf(
    75,
    range(74).map((i) => [i, i + 1] as const),
    "とても長い名前を付けた関係の線のラベル",
  ),
};

describe.each(RELATION_LAYOUTS.map(({ id, label }) => [label, id] as const))(
  "配置方法「%s」",
  (_, algorithm) => {
    test.each(Object.entries(graphs))(
      "%s を、重ねずに保存できる座標へ配置する",
      async (_, graph) => {
        const { nodes, rect } = await layout(graph, algorithm);
        expect([...nodes.keys()].sort()).toEqual(
          graph.nodes.map(({ id }) => id).sort(),
        );
        for (const { x, y } of nodes.values())
          for (const value of [x, y]) {
            expect(Number.isInteger(value)).toBe(true);
            expect(value).toBeGreaterThanOrEqual(0);
            expect(value).toBeLessThanOrEqual(RELATION_COORDINATE_MAX);
          }
        const hits = graph.nodes.flatMap(({ id }, i) =>
          graph.nodes
            .slice(i + 1)
            .filter((other) => overlaps(rect(id), rect(other.id)))
            .map((other) => `${id}-${other.id}`),
        );
        expect(hits).toEqual([]);
        if (graph.nodes.length <= 30)
          expect((await layout(graph, algorithm)).nodes).toEqual(nodes);
      },
      TIMEOUT,
    );

    test(
      "グループの枠は中の要素だけを囲み、またぐ線・入れ子・未所属・空のグループも扱える",
      async () => {
        const graph: LayoutGraph = {
          groups: [
            { id: "g1" },
            { id: "g2" },
            { id: "g3", parent: "g2" },
            { id: "empty" },
          ],
          nodes: [
            { id: "a", parent: "g1" },
            { id: "b", parent: "g1" },
            { id: "c", parent: "g2" },
            { id: "d", parent: "g3" },
            { id: "free" },
            { id: "alone" },
          ],
          edges: [
            { from: "a", to: "b", label: "内側" },
            { from: "b", to: "c", label: "またぐ" },
            { from: "c", to: "d", label: "入れ子へ" },
            { from: "d", to: "a", label: "戻る" },
            { from: "free", to: "g1", label: "枠へ" },
            { from: "c", to: "g2", label: "自分の枠へ" },
          ],
        };
        const { groups, rect } = await layout(graph, algorithm);
        const members: Record<string, string[]> = {
          g1: ["a", "b"],
          g2: ["c", "d"],
          g3: ["d"],
          empty: [],
        };
        expect([...groups.keys()].sort()).toEqual(Object.keys(members).sort());
        for (const [id, group] of groups)
          for (const node of graph.nodes)
            if (members[id]?.includes(node.id))
              expect(inside(rect(node.id), group)).toBe(true);
            else expect(overlaps(rect(node.id), group)).toBe(false);
        const group = (id: string) => groups.get(id) as Rect;
        expect(inside(group("g3"), group("g2"))).toBe(true);
        expect(overlaps(group("g1"), group("g2"))).toBe(false);
        expect(overlaps(group("g1"), group("empty"))).toBe(false);
        expect(overlaps(group("g2"), group("empty"))).toBe(false);
      },
      TIMEOUT,
    );
  },
);

test("階層は線の向きに左から右へ並べ、線の名前が入る間隔を空ける", async () => {
  const label = "とても重要な依存の関係";
  const graph = graphOf(
    4,
    [
      [0, 1],
      [1, 2],
      [0, 3],
    ],
    label,
  );
  const { rect } = await layout(graph);
  for (const { from, to } of graph.edges)
    expect(rect(to).x - rect(from).x - RELATION_NODE_WIDTH).toBeGreaterThan(
      relationLabelWidth(label),
    );
});

test("親子関係が循環したグループは、配置せずにエラーを返す", async () => {
  const result = await layoutGraph({
    groups: [
      { id: "g1", parent: "g2" },
      { id: "g2", parent: "g1" },
    ],
    nodes: [{ id: "a", parent: "g1" }],
    edges: [],
  });
  expect(Result.isFailure(result)).toBe(true);
});

test(
  "配置した後に、プロセスの終了を妨げない",
  async () => {
    const child = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { layoutGraph } = await import(${JSON.stringify(
          join(import.meta.dir, "../../src/wiki/relation-layout.ts"),
        )}); await layoutGraph({ nodes: [{ id: "a" }], edges: [] });`,
      ],
      { stdout: "ignore", stderr: "inherit", timeout: 20_000 },
    );
    expect(await child.exited).toBe(0);
  },
  TIMEOUT,
);
