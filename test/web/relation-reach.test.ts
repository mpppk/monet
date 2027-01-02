import { expect, test } from "bun:test";
import type { RelationItem } from "../../src/chat/visualization.ts";
import { relationReach } from "../../src/web/lib/relation-reach.ts";

const graph = (
  nodes: string,
  edges: readonly string[],
  frames: Record<string, string> = {},
): RelationItem[] => [
  ...[...nodes].map((id) => ({
    kind: "node" as const,
    id,
    label: id,
    evidence: [],
    inferred: false,
    ...(frames[id] === undefined ? {} : { frame: frames[id] }),
  })),
  ...edges.map((id) => ({
    kind: "edge" as const,
    id,
    from: id.charAt(0),
    to: id.charAt(1),
    label: "",
    evidence: [],
    inferred: false,
  })),
];
const reach = (items: RelationItem[], target: string | undefined) => {
  const found = relationReach(items, target);
  return (
    found && {
      nodes: [...found.nodes].sort().join(""),
      edges: [...found.edges].sort(),
    }
  );
};

test("分岐: 矢印を逆にたどれるノードと線だけを含め、別の枝は含めない", () => {
  const items = graph("ABCD", ["AB", "BC", "BD"]);
  expect(reach(items, "C")).toEqual({ nodes: "ABC", edges: ["AB", "BC"] });
  expect(reach(items, "A")).toEqual({ nodes: "A", edges: [] });
});

test("合流: どの経路も、近道の線も含める", () => {
  const items = graph("ABCDE", ["AB", "AC", "BD", "CD", "AD", "DE"]);
  expect(reach(items, "D")).toEqual({
    nodes: "ABCD",
    edges: ["AB", "AC", "AD", "BD", "CD"],
  });
});

test("循環と自分への線があっても止まり、循環から出る線は含めない", () => {
  const items = graph("ABCD", ["AB", "BC", "CA", "BB", "CD"]);
  expect(reach(items, "B")).toEqual({
    nodes: "ABC",
    edges: ["AB", "BB", "BC", "CA"],
  });
});

test("孤立したノードは自分だけを含め、図に無いノードは何も強調しない", () => {
  const items = graph("ABZ", ["AB", "QB"]);
  expect(reach(items, "Z")).toEqual({ nodes: "Z", edges: [] });
  expect(reach(items, "B")).toEqual({ nodes: "AB", edges: ["AB"] });
  expect(reach(items, "Q")).toBeUndefined();
  expect(reach(items, undefined)).toBeUndefined();
});

test("枠をまたぐ線もたどり、同じ枠にあるだけのノードは含めない", () => {
  const items = graph("ABCD", ["AB", "BC"], { A: "1", D: "1", B: "2", C: "3" });
  expect(reach(items, "C")).toEqual({ nodes: "ABC", edges: ["AB", "BC"] });
});
