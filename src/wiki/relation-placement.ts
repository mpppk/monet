import { Result } from "@praha/byethrow";
import {
  relationToGraphItems,
  type Visualization,
} from "../chat/visualization.ts";
import {
  changedFrames,
  frameNameOf,
  gatherFrames,
  overlappingFrames,
  relationFrames,
} from "./relation-frames.ts";
import {
  type GraphItem,
  graphLayout,
  withGridPositions,
} from "./relation-graph.ts";
import { layoutGraph } from "./relation-layout.ts";
import {
  DEFAULT_RELATION_LAYOUT,
  RELATION_COORDINATE_MAX,
  RELATION_NODE_HEIGHT,
  type RelationLayoutId,
} from "./relation-layout-options.ts";

/** ノードの ID と重ならない、枠の ID。 */
const frameId = (name: string) => `\u0000frame:${name}`;

/**
 * 図全体を並べ直す。手で動かした位置も変えるので、利用者が頼んだときだけ使う。
 * 枠は中のノードをまとめた箱として配置する。枠の位置は、後からノードの座標で決まる。
 */
export const arrangeGraph = (
  items: readonly GraphItem[],
  algorithm: RelationLayoutId = DEFAULT_RELATION_LAYOUT,
) =>
  Result.pipe(
    layoutGraph(
      {
        nodes: items.flatMap((item) => {
          const frame = frameNameOf(item);
          return item.kind === "node"
            ? [
                {
                  id: item.id,
                  ...(frame === undefined ? {} : { parent: frameId(frame) }),
                },
              ]
            : [];
        }),
        groups: relationFrames(items).map(({ name }) => ({
          id: frameId(name),
        })),
        edges: items.flatMap((item) => (item.kind === "edge" ? [item] : [])),
      },
      algorithm,
    ),
    Result.map(({ nodes }) =>
      items.map((item): GraphItem => ({ ...item, ...nodes.get(item.id) })),
    ),
  );

/**
 * 座標の無いノードだけを配置する。座標のあるノードは動かさず、その下に足す。
 * ただし、ノードが増えた枠と changed の枠がほかと重なるなら、その枠だけを図の下へまとめ直す。
 */
export const placeNewNodes = async (
  items: readonly GraphItem[],
  changed: ReadonlySet<string> = new Set(),
): Promise<GraphItem[]> => {
  const placed = await placeMissing(items);
  const before = new Map(items.map((item) => [item.id, item]));
  const grown = new Set(
    placed.flatMap((item) => {
      const old = before.get(item.id);
      const name = frameNameOf(item);
      return name !== undefined &&
        old?.kind === "node" &&
        (old.x === undefined || old.y === undefined)
        ? [name]
        : [];
    }),
  );
  const crossing = overlappingFrames(placed).filter(
    (name) => changed.has(name) || grown.has(name),
  );
  return crossing.length ? gatherFrames(placed, crossing) : placed;
};

const placeMissing = async (
  items: readonly GraphItem[],
): Promise<GraphItem[]> => {
  const nodes = items.filter((item) => item.kind === "node");
  const missing = new Set(
    nodes
      .filter(({ x, y }) => x === undefined || y === undefined)
      .map(({ id }) => id),
  );
  if (missing.size === 0) return [...items];
  const added = items.filter((item) =>
    item.kind === "node"
      ? missing.has(item.id)
      : missing.has(item.from) && missing.has(item.to),
  );
  const arranged = await arrangeGraph(added);
  // 配置できなくても、図の作成や編集は失敗させない。
  const placed = new Map(
    (Result.isSuccess(arranged) ? arranged.value : graphLayout(added)).map(
      (item) => [item.id, item],
    ),
  );
  const bottom = Math.max(
    0,
    ...nodes.flatMap(({ id, y }) =>
      missing.has(id) || y === undefined ? [] : [y + RELATION_NODE_HEIGHT + 32],
    ),
  );
  return items.map((item) => {
    const next = missing.has(item.id) ? placed.get(item.id) : undefined;
    return item.kind === "node" && next?.kind === "node"
      ? {
          ...item,
          x: next.x,
          y: Math.min(RELATION_COORDINATE_MAX, bottom + (next.y ?? 0)),
        }
      : item;
  });
};

/**
 * 図のデータの、座標の無いノードを配置する。
 * current は更新する前の図。座標を省いたノードが残っていれば、今の位置を引き継ぐ。
 */
export const placeVisualization = async (
  data: Visualization,
  current?: Visualization | undefined,
): Promise<Visualization> => {
  if (data.kind !== "relation") return data;
  const shown =
    current?.kind === "relation"
      ? withGridPositions(relationToGraphItems(current))
      : [];
  const before = new Map(shown.map((item) => [item.id, item]));
  const next = relationToGraphItems(data);
  const items = await placeNewNodes(
    next.map((item) => {
      const old = before.get(item.id);
      return item.kind === "node" && old?.kind === "node"
        ? { ...item, x: item.x ?? old.x, y: item.y ?? old.y }
        : item;
    }),
    // 位置を指定したノードは、枠に重なっていても指定どおりに置く。
    changedFrames(
      shown,
      next.filter((item) => item.kind === "node" && item.x === undefined),
    ),
  );
  const placed = new Map(items.map((item) => [item.id, item]));
  return {
    ...data,
    nodes: data.nodes.map((node) => {
      const item = placed.get(node.id);
      return item?.kind === "node" ? { ...node, x: item.x, y: item.y } : node;
    }),
  };
};
