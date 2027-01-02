import { expect, test } from "bun:test";
import {
  graphItemsToRelation,
  type RelationItem,
  relationToGraphItems,
  visualizationSchema,
} from "../../src/chat/visualization.ts";
import {
  gatherFrames,
  moveFrame,
  newFrameName,
  overlappingFrames,
  relationFrames,
  renameFrame,
} from "../../src/wiki/relation-frames.ts";
import {
  applyGraphChanges,
  type GraphItem,
  graphLayout,
  semantic,
} from "../../src/wiki/relation-graph.ts";

const node = (id: string, frame?: string, at?: { x: number; y: number }) => ({
  kind: "node" as const,
  id,
  label: id,
  evidence: [],
  inferred: false,
  ...(frame === undefined ? {} : { frame }),
  ...at,
});
const edge = (id: string, from: string, to: string) => ({
  kind: "edge" as const,
  id,
  label: id,
  from,
  to,
  evidence: [],
  inferred: false,
});
const positions = (items: readonly RelationItem[]) =>
  Object.fromEntries(
    items.flatMap((item) =>
      item.kind === "node" ? [[item.id, { x: item.x, y: item.y }]] : [],
    ),
  );
// 複数の枠、枠の無いノード、枠の中・枠どうし・枠の外との線
const sample: GraphItem[] = [
  node("web", "画面"),
  node("db", "サーバ"),
  node("user"),
  node("app", "画面"),
  node("api", "サーバ"),
  node("job", "サーバ"),
  node("mail"),
  edge("inside", "web", "app"),
  edge("across", "app", "api"),
  edge("outside", "user", "web"),
];

test("枠の無い図の自動配置は、これまでと同じ位置にする", () => {
  const items = Array.from({ length: 5 }, (_, i) => node(`n${i}`));
  expect(positions(graphLayout(items))).toEqual({
    n0: { x: 16, y: 18 },
    n1: { x: 336, y: 18 },
    n2: { x: 656, y: 18 },
    n3: { x: 16, y: 182 },
    n4: { x: 336, y: 182 },
  });
});

test("自動配置は枠ごとにまとめ、枠どうしや枠の無いノードと重ねない", () => {
  const laid = graphLayout(sample);
  expect(
    relationFrames(laid).map(({ name, nodeIds }) => [name, nodeIds]),
  ).toEqual([
    ["画面", ["web", "app"]],
    ["サーバ", ["db", "api", "job"]],
  ]);
  expect(overlappingFrames(laid)).toEqual([]);
  // 並び順・線・所属は変えない。
  expect(laid.map(({ id }) => id)).toEqual(sample.map(({ id }) => id));
  expect(laid.filter(({ kind }) => kind === "edge")).toEqual(
    sample.filter(({ kind }) => kind === "edge"),
  );
});

test("要素数の上限でも、枠を重ねずに座標の範囲に収める", () => {
  for (const size of [1, 2, 7, 150]) {
    const laid = graphLayout(
      Array.from({ length: 150 }, (_, i) =>
        node(`n${i}`, i % 3 ? `枠${Math.floor(i / size)}` : undefined),
      ),
    );
    expect(overlappingFrames(laid)).toEqual([]);
    for (const { x, y } of Object.values(positions(laid))) {
      expect(x).toBeWithin(0, 12_001);
      expect(y).toBeWithin(0, 12_001);
    }
  }
});

test("重なった枠だけを下へまとめ、ほかのノードは動かさない", () => {
  const items = [
    node("a", "枠", { x: 16, y: 18 }),
    node("b", undefined, { x: 336, y: 18 }),
    node("c", "枠", { x: 656, y: 18 }),
    node("d", "別の枠", { x: 1400, y: 300 }),
  ];
  expect(overlappingFrames(items)).toEqual(["枠"]);
  const gathered = gatherFrames(items, ["枠"]);
  expect(overlappingFrames(gathered)).toEqual([]);
  expect(positions(gathered)).toMatchObject({
    b: { x: 336, y: 18 },
    d: { x: 1400, y: 300 },
  });
  // 下に余地が無ければ全体を並べ直し、範囲の外には出さない。
  const low = items.map((item) =>
    item.id === "d" ? { ...item, y: 12_000 } : item,
  );
  const relaid = gatherFrames(low, ["枠"]);
  expect(overlappingFrames(relaid)).toEqual([]);
  for (const { y } of Object.values(positions(relaid)))
    expect(y).toBeWithin(0, 12_001);
});

test("枠を動かすと中のノードだけが同じだけ動き、端では並びを崩さずに止まる", () => {
  const items = [
    node("a", "枠", { x: 100, y: 100 }),
    node("b", "枠", { x: 420, y: 300 }),
    node("c", undefined, { x: 900, y: 100 }),
  ];
  const [frame] = relationFrames(items);
  if (!frame) throw new Error("枠がありません");
  expect(moveFrame(items, frame, { x: frame.x + 50, y: frame.y - 20 })).toEqual(
    {
      a: { x: 150, y: 80 },
      b: { x: 470, y: 280 },
    },
  );
  expect(moveFrame(items, frame, { x: -5000, y: 99_999 })).toEqual({
    a: { x: 0, y: 11_800 },
    b: { x: 320, y: 12_000 },
  });
});

test("枠の名前の変更と解除は、ノードの位置と線を変えない", () => {
  const renamed = renameFrame(sample, "画面", "フロント");
  expect(relationFrames(renamed).map(({ name }) => name)).toEqual([
    "フロント",
    "サーバ",
  ]);
  const removed = renameFrame(renamed, "フロント", undefined);
  expect(relationFrames(removed).map(({ name }) => name)).toEqual(["サーバ"]);
  expect(positions(removed)).toEqual(positions(sample));
  expect(removed.slice(-3)).toEqual(sample.slice(-3));
  expect(newFrameName([node("a", "新しい枠"), node("b")])).toBe("新しい枠 2");
});

test("枠を図データに保存して読み戻せ、枠の無い図には何も足さない", () => {
  const data = graphItemsToRelation("図", graphLayout(sample));
  const parsed = visualizationSchema.parse(JSON.parse(JSON.stringify(data)));
  if (parsed.kind !== "relation") throw new Error("関係図ではありません");
  expect(relationFrames(relationToGraphItems(parsed))).toEqual(
    relationFrames(graphLayout(sample)),
  );
  const plain = graphItemsToRelation("図", [
    node("a"),
    { ...node("b"), frame: " " },
  ]);
  expect(JSON.stringify(plain)).not.toContain("frame");
  // 線は囲めない。
  expect(
    visualizationSchema.safeParse({
      ...data,
      edges: [{ from: "web", to: "app", frame: "画面" }],
    }).success,
  ).toBe(false);
});

test("差分で枠を省くと残し、空文字で外す。ノートとの同期の対象にはしない", () => {
  const current = node("a", "枠", { x: 1, y: 2 });
  const kept = applyGraphChanges(
    [current],
    [{ op: "put", item: { ...node("a"), label: "改名" } }],
  );
  expect(kept[0]).toMatchObject({ label: "改名", frame: "枠", x: 1, y: 2 });
  const removed = applyGraphChanges(
    [current],
    [{ op: "put", item: node("a", "") }],
  );
  expect(relationFrames(removed)).toEqual([]);
  expect(semantic(current)).toBe(semantic(node("a")));
});
