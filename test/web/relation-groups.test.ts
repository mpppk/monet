import { expect, test } from "bun:test";
import {
  relationGroupColor,
  relationGroups,
} from "../../src/web/lib/relation-groups.ts";

test("分類を出てくる順に色へ割り当て、線がノードの前後どちらにあっても変えない", () => {
  const edge = { kind: "edge", group: "線だけ" } as const;
  const nodes = [
    { kind: "node", group: "社内" },
    { kind: "node" },
    { kind: "node", group: " 社内 " },
    { kind: "node", group: "社外" },
  ] as const;
  const groups = relationGroups([...nodes, edge]);
  expect(groups).toEqual([
    { name: "社内", color: "var(--relation-group-1)" },
    { name: "社外", color: "var(--relation-group-2)" },
    { name: "線だけ", color: "var(--relation-group-3)" },
  ]);
  expect(relationGroups([edge, ...nodes])).toEqual(groups);
  expect(relationGroupColor(groups, "社外")).toBe("var(--relation-group-2)");
  expect(relationGroupColor(groups, undefined)).toBeUndefined();
});

test("7 つ目からの分類は、見分けにくい色を作らず中立の色にする", () => {
  const colors = relationGroups(
    Array.from({ length: 8 }, (_, i) => ({
      kind: "node" as const,
      group: `分類${i}`,
    })),
  ).map(({ color }) => color);
  expect(new Set(colors.slice(0, 6)).size).toBe(6);
  expect(colors.slice(6)).toEqual([
    "var(--muted-foreground)",
    "var(--muted-foreground)",
  ]);
});
