import { expect, test } from "bun:test";
import {
  edgeCurve,
  type Rect,
  routeEdge,
} from "../../src/web/lib/relation-edge-route.ts";

const card = (x: number, y: number): Rect => ({ x, y, w: 144, h: 58 });
const route = (
  nodes: Rect[],
  options: Partial<Parameters<typeof routeEdge>[0]> = {},
) => {
  const [source, target] = nodes as [Rect, Rect];
  return routeEdge({
    name: "関係",
    source,
    target,
    reverse: source.x > target.x,
    lane: 0,
    nodes,
    labels: [],
    ...options,
  });
};
const overlaps = (a: Rect, b: Rect) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

test("間に何も無ければ、まっすぐな線の中央に名前を置く", () => {
  const { label, ...middle } = route([card(0, 0), card(400, 0)]);
  expect(middle).toEqual({ x: 272, y: 29 });
  expect(label).toEqual({ x: 272, y: 29, text: "関係" });
});

test("間にあるカードを避け、名前もカードに重ねない", () => {
  const between = card(400, 0);
  const { label, ...middle } = route([card(0, 0), card(800, 0), between]);
  const [a, b, c, d] = edgeCurve({ x: 144, y: 29 }, { x: 800, y: 29 }, middle);
  for (let t = 0; t <= 1; t += 0.02) {
    const u = 1 - t;
    const mix = (key: "x" | "y") =>
      u * u * u * a[key] +
      3 * u * u * t * b[key] +
      3 * u * t * t * c[key] +
      t * t * t * d[key];
    expect(
      overlaps({ x: mix("x"), y: mix("y"), w: 0.1, h: 0.1 }, between),
    ).toBe(false);
  }
  expect(
    label &&
      overlaps({ x: label.x - 19, y: label.y - 12, w: 38, h: 24 }, between),
  ).toBe(false);
});

test("同じ 2 つのカードを結ぶ線は、逆向きでも別の側を通る", () => {
  const nodes = [card(0, 0), card(400, 0)];
  const labels: Rect[] = [];
  const there = route(nodes, { lane: -0.5, labels });
  const back = route([...nodes].reverse(), { lane: 0.5, labels });
  expect(there.y).toBeLessThan(0 + 29);
  expect(back.y).toBeGreaterThan(29);
  expect(labels).toHaveLength(2);
  expect(overlaps(labels[0] as Rect, labels[1] as Rect)).toBe(false);
});

test("名前の無い線には、名前の場所を取らない", () => {
  const labels: Rect[] = [];
  expect(route([card(0, 0), card(400, 0)], { name: " ", labels }).label).toBe(
    undefined,
  );
  expect(labels).toEqual([]);
});
