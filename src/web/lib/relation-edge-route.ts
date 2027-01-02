import {
  RELATION_NODE_HEIGHT,
  relationEdgeText,
  relationLabelWidth,
} from "../../wiki/relation-layout-options.ts";

type Point = { x: number; y: number };
export type Rect = Point & { w: number; h: number };
/** 線が通る中間点と、線の上に出す名前の位置。名前の場所が無ければ label を省く。 */
export type EdgeRoute = Point & {
  label?: (Point & { text: string }) | undefined;
};

/** 線の端をつなぐ位置（カードの上端からの割合）。relation-flow-canvas の Handle と揃える。 */
export const SIDE_HANDLE = { forward: 0.5, backward: 0.74 } as const;
const LABEL_HEIGHT = 24;
/** 線をカードから離す距離。 */
const CLEARANCE = 6;
/** まっすぐな線を、垂直な向きへ順に大きくずらして試す。長い線ほど大きくずらす。 */
const STEP = 38;
const STEPS = 9;
const LABEL_POSITIONS = [0.5, 0.38, 0.62, 0.26, 0.74];
const SAMPLES = Array.from({ length: 31 }, (_, i) => i / 30);

const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** 両端と、中間点から決まる 3 次ベジェ曲線の制御点。 */
export const edgeCurve = (
  source: Point,
  target: Point,
  middle: Point,
): [Point, Point, Point, Point] => {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const centerY = (source.y + target.y) / 2;
  const shiftX = (middle.x - (source.x + target.x) / 2) / 0.75;
  const shiftY = (middle.y - centerY) / 0.75;
  return [
    source,
    { x: source.x + dx * 0.34 + shiftX, y: centerY + shiftY - dy * 0.17 },
    { x: target.x - dx * 0.34 + shiftX, y: centerY + shiftY + dy * 0.17 },
    target,
  ];
};
const pointAt = (
  [a, b, c, d]: readonly [Point, Point, Point, Point],
  t: number,
) => {
  const u = 1 - t;
  const mix = (key: "x" | "y") =>
    u * u * u * a[key] +
    3 * u * u * t * b[key] +
    3 * u * t * t * c[key] +
    t * t * t * d[key];
  return { x: mix("x"), y: mix("y") };
};

/**
 * 線の経路を決める。ほかのカードの裏をなるべく通らず、名前がカードやほかの名前に重ならない、
 * いちばんまっすぐな経路を選ぶ。座標だけから決めるので、カードを手で動かしても追従する。
 * 置いた名前は labels に足す。
 */
export const routeEdge = ({
  name,
  source,
  target,
  reverse,
  lane,
  nodes,
  labels,
}: {
  name: string;
  source: Rect;
  target: Rect;
  /** 左へ戻る線は、カードの反対側の端どうしをつなぐ。 */
  reverse: boolean;
  /** 同じ 2 つのカードを結ぶ線の中での順番。1 本だけなら 0。 */
  lane: number;
  nodes: readonly Rect[];
  labels: Rect[];
}): EdgeRoute => {
  const handleY =
    RELATION_NODE_HEIGHT *
    (reverse ? SIDE_HANDLE.backward : SIDE_HANDLE.forward);
  const start = {
    x: reverse ? source.x : source.x + source.w,
    y: source.y + handleY,
  };
  const end = {
    x: reverse ? target.x + target.w : target.x,
    y: target.y + handleY,
  };
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const length = Math.hypot(dx, dy) || 1;
  // 逆向きの線でも同じ側へずれるよう、ずらす向きを下（真横の線なら右）に揃える。
  const flip = dx < 0 || (dx === 0 && dy > 0) ? -1 : 1;
  const normal = { x: (-dy / length) * flip, y: (dx / length) * flip };
  const text = relationEdgeText(name);
  const width = relationLabelWidth(text);
  const hasLabel = text.trim() !== "";
  const side = lane > 0 ? 1 : -1;
  const base =
    lane !== 0
      ? hasLabel
        ? side * STEP
        : lane * STEP * 2
      : !hasLabel && Math.abs(dx) < 80
        ? -52
        : 0;
  const step = Math.max(STEP, length / 20);
  const offsets = Array.from({ length: STEPS }, (_, i) =>
    i === 0 ? [base] : [base + side * step * i, base - side * step * i],
  ).flat();
  const obstacles = nodes.filter((node) => node !== source && node !== target);
  let best: { cost: number; route: EdgeRoute } | undefined;
  for (const offset of offsets) {
    const detour = Math.abs(offset - base);
    if (best !== undefined && best.cost <= detour) break;
    const middle = {
      x: (start.x + end.x) / 2 + normal.x * offset,
      y: (start.y + end.y) / 2 + normal.y * offset,
    };
    const curve = edgeCurve(start, end, middle);
    const points = SAMPLES.map((t) => pointAt(curve, t));
    const crossed = obstacles.filter((node) =>
      points.some(
        ({ x, y }) =>
          x > node.x - CLEARANCE &&
          x < node.x + node.w + CLEARANCE &&
          y > node.y - CLEARANCE &&
          y < node.y + node.h + CLEARANCE,
      ),
    ).length;
    const place = hasLabel
      ? LABEL_POSITIONS.find((t) => {
          const at = pointAt(curve, t);
          const rect = labelRect(at, width);
          return ![...nodes, ...labels].some((other) => overlaps(rect, other));
        })
      : undefined;
    const cost =
      detour +
      crossed * 1000 +
      (!hasLabel
        ? 0
        : place === undefined
          ? 5000
          : Math.abs(place - 0.5) * 100);
    if (best === undefined || cost < best.cost)
      best = {
        cost,
        route: {
          ...middle,
          ...(place === undefined
            ? {}
            : { label: { ...pointAt(curve, place), text } }),
        },
      };
  }
  const route = best?.route ?? { x: 0, y: 0 };
  if (route.label !== undefined) labels.push(labelRect(route.label, width));
  return route;
};
const labelRect = ({ x, y }: Point, width: number): Rect => ({
  x: x - width / 2,
  y: y - LABEL_HEIGHT / 2,
  w: width,
  h: LABEL_HEIGHT,
});
