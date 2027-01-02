import type { RelationItem } from "../chat/visualization.ts";
import {
  RELATION_COORDINATE_MAX,
  RELATION_FRAME_PADDING,
  RELATION_NODE_HEIGHT,
  RELATION_NODE_WIDTH,
} from "./relation-layout-options.ts";

/** 枠の外にあるものとの間隔。線の名前が入るだけ空ける。 */
const GAP = 106;
const COLUMN = 320;
const ROW = 164;

type NodeItem = Extract<RelationItem, { kind: "node" }>;
type Point = { x: number; y: number };
type Rect = Point & { width: number; height: number };
export type RelationFrame = Rect & { name: string; nodeIds: string[] };

export const frameNameOf = (item: RelationItem): string | undefined =>
  (item.kind === "node" && item.frame?.trim()) || undefined;
const nodeRect = (node: NodeItem): Rect => ({
  x: node.x ?? 16,
  y: node.y ?? 16,
  width: RELATION_NODE_WIDTH,
  height: RELATION_NODE_HEIGHT,
});

/**
 * ノードの所属から枠を作る。枠の位置と大きさは保存せず、中のノードの位置から決める。
 * 配置アルゴリズムは各ノードの絶対座標だけを決めればよく、枠は必ず中のノードに付いてくる。
 */
export const relationFrames = (
  items: readonly RelationItem[],
): RelationFrame[] => {
  const members = new Map<string, NodeItem[]>();
  for (const item of items) {
    const name = frameNameOf(item);
    if (name === undefined || item.kind !== "node") continue;
    const nodes = members.get(name);
    if (nodes) nodes.push(item);
    else members.set(name, [item]);
  }
  return [...members].map(([name, nodes]) => {
    const rects = nodes.map(nodeRect);
    const { top, x: side, bottom } = RELATION_FRAME_PADDING;
    const x = Math.min(...rects.map((rect) => rect.x)) - side;
    const y = Math.min(...rects.map((rect) => rect.y)) - top;
    return {
      name,
      nodeIds: nodes.map(({ id }) => id),
      x,
      y,
      width: Math.max(...rects.map((r) => r.x + r.width)) + side - x,
      height: Math.max(...rects.map((r) => r.y + r.height)) + bottom - y,
    };
  });
};

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.width &&
  a.x + a.width > b.x &&
  a.y < b.y + b.height &&
  a.y + a.height > b.y;

/** 中に入っていないノードか、ほかの枠に重なっている枠の名前。見た目の所属が実際とずれる。 */
export const overlappingFrames = (items: readonly RelationItem[]): string[] => {
  const frames = relationFrames(items);
  return frames
    .filter((frame) => {
      const inside = new Set(frame.nodeIds);
      return (
        frames.some((other) => other !== frame && overlaps(frame, other)) ||
        items.some(
          (item) =>
            item.kind === "node" &&
            !inside.has(item.id) &&
            overlaps(frame, nodeRect(item)),
        )
      );
    })
    .map(({ name }) => name);
};

/** 前の図と比べて、所属が変わったか、ノードが増えた枠の名前。 */
export const changedFrames = (
  before: readonly RelationItem[],
  after: readonly RelationItem[],
): Set<string> => {
  const old = new Map(before.map((item) => [item.id, frameNameOf(item)]));
  return new Set(
    after.flatMap((item) => {
      const from = old.get(item.id);
      const to = frameNameOf(item);
      return from === to ? [] : [from, to].filter((name) => name !== undefined);
    }),
  );
};

/** 枠ごと（枠の無いノードは全部で 1 つ）に格子状に並べ、そのまとまりを重ならないように敷き詰める。 */
export const frameLayout = <T extends RelationItem>(
  items: readonly T[],
): T[] => {
  const blocks = new Map<string | undefined, string[]>();
  for (const item of items) {
    if (item.kind !== "node") continue;
    const name = frameNameOf(item);
    const ids = blocks.get(name);
    if (ids) ids.push(item.id);
    else blocks.set(name, [item.id]);
  }
  const sized = [...blocks].map(([name, ids]) => {
    const cols = Math.ceil(Math.sqrt(ids.length));
    const rows = Math.ceil(ids.length / cols);
    const pad =
      name === undefined ? { top: 0, x: 0, bottom: 0 } : RELATION_FRAME_PADDING;
    return {
      ids,
      cols,
      pad,
      width: (cols - 1) * COLUMN + RELATION_NODE_WIDTH + pad.x * 2,
      height: (rows - 1) * ROW + RELATION_NODE_HEIGHT + pad.top + pad.bottom,
    };
  });
  const area = sized.reduce(
    (sum, block) => sum + (block.width + GAP) * (block.height + GAP),
    0,
  );
  const limit = Math.max(
    ...sized.map(({ width }) => width),
    Math.sqrt(area) * 1.25,
  );
  const positions = new Map<string, Point>();
  let left = 0;
  let top = 0;
  let rowHeight = 0;
  for (const { ids, cols, pad, width, height } of sized) {
    if (left > 0 && left + width > limit) {
      left = 0;
      top += rowHeight + GAP;
      rowHeight = 0;
    }
    ids.forEach((id, i) => {
      positions.set(id, {
        x: 16 + left + pad.x + (i % cols) * COLUMN,
        y: 18 + top + pad.top + Math.floor(i / cols) * ROW,
      });
    });
    left += width + GAP;
    rowHeight = Math.max(rowHeight, height);
  }
  return items.map((item) => ({ ...item, ...positions.get(item.id) }));
};

/** 指定した枠だけを、ほかのノードを動かさずに図の下へ並べ直す。 */
export const gatherFrames = <T extends RelationItem>(
  items: readonly T[],
  names: readonly string[],
): T[] => {
  const moving = new Set(names);
  const moves = (item: RelationItem) => moving.has(frameNameOf(item) ?? "");
  const rest = items.filter((item) => !moves(item));
  const bottom = Math.max(
    ...rest.flatMap((item) =>
      item.kind === "node" ? [(item.y ?? 16) + RELATION_NODE_HEIGHT] : [],
    ),
    ...relationFrames(rest).map(({ y, height }) => y + height),
  );
  // 動かさないノードが無いか、下に余地が無ければ、全体を並べ直す。
  if (!Number.isFinite(bottom)) return frameLayout(items);
  const placed = new Map(
    frameLayout(items.filter(moves)).map((item) => [
      item.id,
      item.kind === "node"
        ? { ...item, y: Math.ceil(bottom + GAP + (item.y ?? 0)) }
        : item,
    ]),
  );
  if (
    [...placed.values()].some(
      (item) => item.kind === "node" && (item.y ?? 0) > RELATION_COORDINATE_MAX,
    )
  )
    return frameLayout(items);
  return items.map((item) => placed.get(item.id) ?? item);
};

/** 枠を動かしたときの中のノードの位置。図の端では、並びを崩さずに枠ごと止める。 */
export const moveFrame = (
  items: readonly RelationItem[],
  frame: RelationFrame,
  to: Point,
): Record<string, Point> => {
  const ids = new Set(frame.nodeIds);
  const nodes = items.flatMap((item) =>
    item.kind === "node" && ids.has(item.id) ? [item] : [],
  );
  const shift = (axis: "x" | "y") => {
    const values = nodes.map((node) => node[axis] ?? 16);
    return Math.max(
      -Math.min(...values),
      Math.min(
        RELATION_COORDINATE_MAX - Math.max(...values),
        Math.round(to[axis] - frame[axis]),
      ),
    );
  };
  const dx = shift("x");
  const dy = shift("y");
  return Object.fromEntries(
    nodes.map((node) => [
      node.id,
      { x: (node.x ?? 16) + dx, y: (node.y ?? 16) + dy },
    ]),
  );
};

/** 枠の名前を変える。線や位置、ほかの枠の所属は変えない。 */
export const renameFrame = <T extends RelationItem>(
  items: readonly T[],
  from: string,
  to: string | undefined,
): T[] =>
  items.map((item) =>
    frameNameOf(item) === from ? { ...item, frame: to } : item,
  );

/** まだ使っていない枠の名前。 */
export const newFrameName = (items: readonly RelationItem[]) => {
  const used = new Set(items.map(frameNameOf));
  let name = "新しい枠";
  for (let i = 2; used.has(name); i += 1) name = `新しい枠 ${i}`;
  return name;
};
