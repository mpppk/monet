import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import type { ElkNode, LayoutOptions } from "elkjs/lib/elk-api.js";
import {
  DEFAULT_RELATION_LAYOUT,
  RELATION_COORDINATE_MAX,
  RELATION_FRAME_PADDING,
  RELATION_NODE_HEIGHT,
  RELATION_NODE_WIDTH,
  type RelationLayoutId,
  relationEdgeText,
  relationLabelWidth,
} from "./relation-layout-options.ts";

/** 関係図の配置。エンジンは ELK（elkjs）で、座標だけを使う。描画・操作は React Flow が受け持つ。 */
export class RelationLayoutError extends ErrorFactory({
  name: "RelationLayoutError",
  message: "関係図を配置できませんでした。もう一度お試しください。",
}) {}

const MARGIN = 16;
const LABEL_HEIGHT = 24;

/**
 * 配置する図。グループは入れ子にでき、線はグループの内外をまたいでも、グループ自体につないでもよい。
 * ノードとグループの ID は重ならないようにする。
 */
export type LayoutGraph = {
  nodes: readonly { id: string; parent?: string | undefined }[];
  groups?: readonly { id: string; parent?: string | undefined }[] | undefined;
  edges: readonly { from: string; to: string; label: string }[];
};
type Point = { x: number; y: number };
type Size = { width: number; height: number };
/** 座標はすべて図の左上からの絶対位置（グループの中でも相対にしない）。 */
export type LayoutResult = {
  nodes: Map<string, Point>;
  groups: Map<string, Point & Size>;
};

type Elk = { layout: (graph: ElkNode) => Promise<ElkNode> };
let engine: Promise<Elk> | undefined;
/** 1.6MB あるので、初めて配置するときに読み込む。 */
const loadElk = () => {
  engine ??= (async () => {
    // elkjs は document の無い環境を Web Worker とみなし、グローバルの onmessage を登録する。
    // 残すと Bun のプロセスが終了しなくなるので、読み込む前の値に戻す。
    const scope = globalThis as { document?: unknown; onmessage?: unknown };
    const isServer = scope.document === undefined;
    const previous = scope.onmessage;
    const { default: ELK } = await import("elkjs/lib/elk.bundled.js");
    const elk = new ELK();
    if (isServer) scope.onmessage = previous ?? null;
    return elk;
  })().catch((cause) => {
    // 一時的な読み込みの失敗を、次の配置まで残さない。
    engine = undefined;
    throw cause;
  });
  return engine;
};

type Box = Size & { id: string };
type Link = { from: string; to: string; label: string };
type Scale = { gap: number; labels: boolean };
const NORMAL: Scale = { gap: 1, labels: true };
/** 座標の上限に収まらない大きな図では、線の名前の場所を取らず間隔を詰める。 */
const COMPACT: Scale = { gap: 0.25, labels: false };
/** 画面に描く枠より少し広く取り、線や隣の枠が縁に付かないようにする。 */
const GROUP_PADDING = {
  top: RELATION_FRAME_PADDING.top + 4,
  side: Math.max(RELATION_FRAME_PADDING.x, RELATION_FRAME_PADDING.bottom) + 6,
};
const padding = `[top=${GROUP_PADDING.top},left=${GROUP_PADDING.side},bottom=${GROUP_PADDING.side},right=${GROUP_PADDING.side}]`;

const edgeLabels = (link: Link, scale: Scale) =>
  scale.labels && link.label.trim()
    ? {
        labels: [
          {
            text: link.label,
            width: relationLabelWidth(relationEdgeText(link.label)),
            height: LABEL_HEIGHT,
          },
        ],
      }
    : {};

const layeredOptions = ({ gap }: Scale): LayoutOptions => ({
  "elk.algorithm": "layered",
  "elk.direction": "RIGHT",
  "elk.edgeLabels.placement": "CENTER",
  "elk.spacing.nodeNode": String(48 * gap),
  "elk.spacing.edgeNode": String(24 * gap),
  "elk.spacing.componentComponent": String(64 * gap),
  "elk.layered.spacing.nodeNodeBetweenLayers": String(64 * gap),
  "elk.layered.spacing.edgeNodeBetweenLayers": String(24 * gap),
  // 循環はどこかで切るので、先に書かれた要素を始点に近づける。
  "elk.layered.cycleBreaking.strategy": "GREEDY_MODEL_ORDER",
  // 元の並び順を、交差が増えない範囲で保つ。
  "elk.layered.considerModelOrder.strategy": "NODES_AND_EDGES",
});

/** 各要素の親グループ。循環した親子関係は配置できない。 */
const parentsOf = (graph: LayoutGraph) => {
  const groups = new Map(
    (graph.groups ?? []).map(({ id, parent }) => [id, parent]),
  );
  for (const id of groups.keys()) {
    const seen = new Set<string>();
    for (
      let at: string | undefined = id;
      at !== undefined;
      at = groups.get(at)
    ) {
      if (seen.has(at)) throw new RelationLayoutError();
      seen.add(at);
    }
  }
  return new Map<string, string | undefined>(
    [...(graph.groups ?? []), ...graph.nodes].map(({ id, parent }) => [
      id,
      parent !== undefined && groups.has(parent) ? parent : undefined,
    ]),
  );
};
/** 自分から外側へたどった並び。最後の undefined が図の全体を表す。 */
const pathUp = (
  parents: ReadonlyMap<string, string | undefined>,
  id: string,
) => {
  const path: (string | undefined)[] = [id];
  for (let at = parents.get(id); at !== undefined; at = parents.get(at))
    path.push(at);
  return [...path, undefined];
};

const elkPositions = (graph: ElkNode) =>
  new Map((graph.children ?? []).map(({ id, x = 0, y = 0 }) => [id, { x, y }]));
const boxesAt = (boxes: readonly Box[], at?: ReadonlyMap<string, Point>) =>
  boxes.map(({ id, width, height }) => ({ id, width, height, ...at?.get(id) }));
const elkEdges = (links: readonly Link[], scale: Scale) =>
  links.map((link, index) => ({
    id: `e${index}`,
    sources: [link.from],
    targets: [link.to],
    ...edgeLabels(link, scale),
  }));

/** 階層は、グループの内外をまたぐ線も含めて ELK が一度に配置できる。 */
const layoutLayered = async (
  elk: Elk,
  graph: LayoutGraph,
  parents: ReadonlyMap<string, string | undefined>,
  links: readonly Link[],
  scale: Scale,
): Promise<LayoutResult> => {
  const childrenOf = (parent: string | undefined): ElkNode[] => [
    ...(graph.groups ?? [])
      .filter(({ id }) => parents.get(id) === parent)
      .map(({ id }) => {
        const children = childrenOf(id);
        return {
          id,
          children,
          layoutOptions: { "elk.padding": padding },
          // 空のグループにも見える大きさを持たせる。
          ...(children.length ? {} : EMPTY_GROUP),
        };
      }),
    ...graph.nodes
      .filter(({ id }) => parents.get(id) === parent)
      .map(({ id }) => ({ id, ...NODE_SIZE })),
  ];
  const root = await elk.layout({
    id: ROOT,
    layoutOptions: {
      ...layeredOptions(scale),
      // 付けると孤立したノードが縦一列に並ぶので、グループがあるときだけ付ける。
      ...(graph.groups?.length
        ? { "elk.hierarchyHandling": "INCLUDE_CHILDREN" }
        : {}),
    },
    children: childrenOf(undefined),
    edges: elkEdges(links, scale),
  });
  const result: LayoutResult = { nodes: new Map(), groups: new Map() };
  const groupIds = new Set((graph.groups ?? []).map(({ id }) => id));
  const collect = (node: ElkNode, origin: Point) => {
    for (const child of node.children ?? []) {
      const at = { x: origin.x + (child.x ?? 0), y: origin.y + (child.y ?? 0) };
      if (groupIds.has(child.id)) {
        result.groups.set(child.id, {
          ...at,
          width: child.width ?? 0,
          height: child.height ?? 0,
        });
        collect(child, at);
      } else result.nodes.set(child.id, at);
    }
  };
  collect(root, { x: 0, y: 0 });
  return result;
};

/** 線でつながったまとまりに分ける。 */
const components = (boxes: readonly Box[], links: readonly Link[]) => {
  const neighbors = neighborsOf(links);
  const seen = new Set<string>();
  return boxes.flatMap(({ id }) => {
    if (seen.has(id)) return [];
    const ids = [id];
    seen.add(id);
    for (const at of ids)
      for (const next of neighbors.get(at) ?? [])
        if (!seen.has(next)) {
          seen.add(next);
          ids.push(next);
        }
    return [boxes.filter((box) => ids.includes(box.id))];
  });
};
const neighborsOf = (links: readonly Link[]) => {
  const result = new Map<string, Set<string>>();
  for (const { from, to } of links)
    for (const [a, b] of [
      [from, to],
      [to, from],
    ] as const)
      result.set(a, (result.get(a) ?? new Set()).add(b));
  return result;
};

/** 中心から幅優先でたどった木。ELK の放射状は木だけを受け付けるので、循環や合流の線を除いて渡す。 */
const spanningTree = (boxes: readonly Box[], links: readonly Link[]) => {
  const neighbors = neighborsOf(links);
  const degree = (id: string) => neighbors.get(id)?.size ?? 0;
  const center = boxes.reduce((best, box) =>
    degree(box.id) > degree(best.id) ? box : best,
  );
  const ids = [center.id];
  const tree: Link[] = [];
  for (const from of ids)
    for (const to of neighbors.get(from) ?? [])
      if (!ids.includes(to)) {
        ids.push(to);
        tree.push({ from, to, label: "" });
      }
  return { ids, tree };
};

/** つながった 1 つのまとまりを配置する。 */
const arrange = async (
  elk: Elk,
  boxes: readonly Box[],
  links: readonly Link[],
  algorithm: Exclude<RelationLayoutId, "layered">,
  scale: Scale,
): Promise<Map<string, Point>> => {
  if (boxes.length === 1)
    return new Map(boxes.map(({ id }) => [id, { x: 0, y: 0 }]));
  const label = scale.labels
    ? Math.max(
        0,
        ...links.map(({ label }) =>
          label.trim() ? relationLabelWidth(relationEdgeText(label)) : 0,
        ),
      )
    : 0;
  const wide = Math.max(...boxes.map(({ width }) => width));
  const distance = wide + (label + 48) * scale.gap;
  if (algorithm === "mrtree") {
    return elkPositions(
      await elk.layout({
        id: ROOT,
        layoutOptions: {
          "elk.algorithm": "mrtree",
          "elk.direction": "RIGHT",
          "elk.spacing.nodeNode": String(Math.max(40, label + 48) * scale.gap),
        },
        children: boxesAt(boxes),
        edges: elkEdges(links, COMPACT),
      }),
    );
  }
  const { ids, tree } = spanningTree(boxes, links);
  const rough =
    algorithm === "radial"
      ? await elk.layout({
          id: ROOT,
          layoutOptions: {
            "elk.algorithm": "radial",
            "elk.radial.radius": String(distance),
            "elk.spacing.nodeNode": String(40 * scale.gap),
          },
          children: ids.flatMap((id) =>
            boxesAt(boxes.filter((box) => box.id === id)),
          ),
          edges: elkEdges(tree, COMPACT),
        })
      : await elk.layout({
          id: ROOT,
          layoutOptions: {
            "elk.algorithm": "stress",
            "elk.stress.desiredEdgeLength": String(distance),
            "elk.stress.iterationLimit": "300",
          },
          children: boxesAt(boxes),
          edges: elkEdges(links, COMPACT),
        });
  // どちらもカードの大きさを十分に見ないので、重なりを取り除く。
  return elkPositions(
    await elk.layout({
      id: ROOT,
      layoutOptions: {
        "elk.algorithm": "sporeOverlap",
        "elk.spacing.nodeNode": String(40 * scale.gap),
      },
      children: boxesAt(boxes, elkPositions(rough)),
    }),
  );
};

/** まとまりごとに配置してから、すき間なく並べる。 */
const arrangeAll = async (
  elk: Elk,
  boxes: readonly Box[],
  links: readonly Link[],
  algorithm: Exclude<RelationLayoutId, "layered">,
  scale: Scale,
): Promise<{ at: Map<string, Point>; size: Size }> => {
  if (boxes.length === 0)
    return { at: new Map(), size: { width: 0, height: 0 } };
  const parts = [];
  for (const part of components(boxes, links)) {
    const ids = new Set(part.map(({ id }) => id));
    const at = await arrange(
      elk,
      part,
      links.filter(({ from }) => ids.has(from)),
      algorithm,
      scale,
    );
    const rects = part.map((box) => ({
      ...box,
      ...(at.get(box.id) ?? { x: 0, y: 0 }),
    }));
    const left = Math.min(...rects.map(({ x }) => x));
    const top = Math.min(...rects.map(({ y }) => y));
    parts.push({
      id: `c${parts.length}`,
      rects: rects.map((rect) => ({
        ...rect,
        x: rect.x - left,
        y: rect.y - top,
      })),
      width: Math.max(...rects.map(({ x, width }) => x + width)) - left,
      height: Math.max(...rects.map(({ y, height }) => y + height)) - top,
    });
  }
  const packed = await elk.layout({
    id: ROOT,
    layoutOptions: {
      "elk.algorithm": "rectpacking",
      "elk.aspectRatio": "1.6",
      "elk.padding": "[top=0,left=0,bottom=0,right=0]",
      "elk.spacing.nodeNode": String(64 * scale.gap),
    },
    children: parts.map(({ id, width, height }) => ({ id, width, height })),
  });
  const origins = elkPositions(packed);
  const at = new Map(
    parts.flatMap(({ id, rects }) => {
      const origin = origins.get(id) ?? { x: 0, y: 0 };
      return rects.map(
        (rect) =>
          [rect.id, { x: origin.x + rect.x, y: origin.y + rect.y }] as const,
      );
    }),
  );
  const placed = boxes.map((box) => ({
    ...box,
    ...(at.get(box.id) ?? { x: 0, y: 0 }),
  }));
  return {
    at,
    size: {
      width: Math.max(...placed.map(({ x, width }) => x + width)),
      height: Math.max(...placed.map(({ y, height }) => y + height)),
    },
  };
};

/**
 * 階層以外は、グループをまたぐ線を扱えない。内側のグループから順に 1 枚のカードとして配置し、
 * またぐ線は、両端を含むいちばん内側のグループの中での、カードどうしの線とみなす。
 */
const layoutNested = async (
  elk: Elk,
  graph: LayoutGraph,
  parents: ReadonlyMap<string, string | undefined>,
  links: readonly Link[],
  algorithm: Exclude<RelationLayoutId, "layered">,
  scale: Scale,
): Promise<LayoutResult> => {
  const lifted = new Map<string | undefined, Link[]>();
  for (const { from, to, label } of links) {
    const a = pathUp(parents, from);
    const b = pathUp(parents, to);
    const common = a.find((id) => id !== from && id !== to && b.includes(id));
    const start = a[a.indexOf(common) - 1];
    const end = b[b.indexOf(common) - 1];
    if (start === undefined || end === undefined || start === end) continue;
    lifted.set(common, [
      ...(lifted.get(common) ?? []),
      { from: start, to: end, label },
    ]);
  }
  const result: LayoutResult = { nodes: new Map(), groups: new Map() };
  type Inner = Awaited<ReturnType<typeof arrangeAll>>;
  const inner = new Map<string | undefined, Inner>();
  const sizes = new Map<string, Size>();
  const members = (parent: string | undefined) => ({
    groups: (graph.groups ?? []).filter(({ id }) => parents.get(id) === parent),
    nodes: graph.nodes.filter(({ id }) => parents.get(id) === parent),
  });
  const measure = async (parent: string | undefined): Promise<Size> => {
    const { groups, nodes } = members(parent);
    for (const { id } of groups) sizes.set(id, await measure(id));
    const boxes = [
      ...groups.map(({ id }) => ({ id, ...(sizes.get(id) ?? EMPTY_GROUP) })),
      ...nodes.map(({ id }) => ({ id, ...NODE_SIZE })),
    ];
    const content = await arrangeAll(
      elk,
      boxes,
      lifted.get(parent) ?? [],
      algorithm,
      scale,
    );
    inner.set(parent, content);
    return boxes.length === 0
      ? EMPTY_GROUP
      : {
          width: content.size.width + GROUP_PADDING.side * 2,
          height: content.size.height + GROUP_PADDING.top + GROUP_PADDING.side,
        };
  };
  await measure(undefined);
  const collect = (parent: string | undefined, origin: Point) => {
    const { groups, nodes } = members(parent);
    const at = (id: string) => {
      const point = inner.get(parent)?.at.get(id) ?? { x: 0, y: 0 };
      return { x: origin.x + point.x, y: origin.y + point.y };
    };
    for (const { id } of nodes) result.nodes.set(id, at(id));
    for (const { id } of groups) {
      const point = at(id);
      result.groups.set(id, { ...point, ...(sizes.get(id) ?? EMPTY_GROUP) });
      collect(id, {
        x: point.x + GROUP_PADDING.side,
        y: point.y + GROUP_PADDING.top,
      });
    }
  };
  collect(undefined, { x: 0, y: 0 });
  return result;
};

/** 余白を付けて左上に寄せ、整数にする。上限を超える分は、全体を縮めて収める。 */
const normalize = (result: LayoutResult) => {
  const rects = [
    ...[...result.nodes.values()].map((at) => ({ ...at, ...NODE_SIZE })),
    ...result.groups.values(),
  ];
  const left = Math.min(...rects.map(({ x }) => x));
  const top = Math.min(...rects.map(({ y }) => y));
  const room = RELATION_COORDINATE_MAX - MARGIN;
  const width = Math.max(...rects.map(({ x }) => x)) - left;
  const height = Math.max(...rects.map(({ y }) => y)) - top;
  const fits = width <= room && height <= room;
  const point = ({ x, y }: Point) => ({
    x: Math.round(MARGIN + (x - left) * Math.min(1, room / width)),
    y: Math.round(MARGIN + (y - top) * Math.min(1, room / height)),
  });
  return {
    fits,
    result: {
      nodes: new Map([...result.nodes].map(([id, at]) => [id, point(at)])),
      groups: new Map(
        [...result.groups].map(([id, rect]) => [
          id,
          { ...rect, ...point(rect) },
        ]),
      ),
    },
  };
};

const ROOT = "root";
const NODE_SIZE: Size = {
  width: RELATION_NODE_WIDTH,
  height: RELATION_NODE_HEIGHT,
};
const EMPTY_GROUP: Size = { width: 192, height: 96 };

/** 図を配置する。同じ図と配置方法からは、いつも同じ結果を返す。 */
export const layoutGraph = (
  graph: LayoutGraph,
  algorithm: RelationLayoutId = DEFAULT_RELATION_LAYOUT,
): Result.ResultAsync<LayoutResult, RelationLayoutError> =>
  Result.try({
    try: async () => {
      if (graph.nodes.length === 0 && !graph.groups?.length)
        return { nodes: new Map(), groups: new Map() };
      const elk = await loadElk();
      const parents = parentsOf(graph);
      // 無い要素への線・自分への線・自分を含むグループへの線は、配置を左右しない。
      const links = graph.edges.filter(
        ({ from, to }) =>
          parents.has(from) &&
          parents.has(to) &&
          !pathUp(parents, from).includes(to) &&
          !pathUp(parents, to).includes(from),
      );
      const run = async (scale: Scale) =>
        normalize(
          algorithm === "layered"
            ? await layoutLayered(elk, graph, parents, links, scale)
            : await layoutNested(elk, graph, parents, links, algorithm, scale),
        );
      const normal = await run(NORMAL);
      return normal.fits ? normal.result : (await run(COMPACT)).result;
    },
    catch: (cause) => new RelationLayoutError({ cause }),
  });
