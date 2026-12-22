import { describe, expect, test } from "bun:test";
import {
  filterRuleDestinations,
  moveFilterRule,
} from "../../src/web/lib/filter-rule-move.ts";
import {
  type FilterGroup,
  type FilterRule,
  matchesFilter,
} from "../../src/web/lib/thread-filter.ts";

const status = (id: string, value: string): FilterRule => ({
  id,
  field: "taskStatus",
  operator: "=",
  value,
});
const a = status("a", "in_progress");
const b = status("b", "done");
const c = status("c", "needs_review");
const tree: FilterGroup = {
  id: "root",
  combinator: "and",
  rules: [
    a,
    {
      id: "child",
      combinator: "or",
      rules: [b, { id: "deep", combinator: "and", rules: [] }],
    },
    { id: "sibling", combinator: "or", rules: [c] },
  ],
};
const group = (tree: FilterGroup, id: string): FilterGroup => {
  if (tree.id === id) return tree;
  for (const item of tree.rules) {
    if ("combinator" in item) {
      try {
        return group(item, id);
      } catch {}
    }
  }
  throw new Error("グループがありません");
};

describe("条件のグループ間移動（#1054）", () => {
  test("親から子、空の孫、兄弟、ルートに移動しても条件・演算子と元データを維持", () => {
    const before = structuredClone(tree);
    const first = moveFilterRule(tree, "a", {
      groupId: "child",
      beforeId: "b",
    });
    expect(group(first, "root").rules.map((r) => r.id)).toEqual([
      "child",
      "sibling",
    ]);
    expect(group(first, "child").rules.map((r) => r.id)).toEqual([
      "a",
      "b",
      "deep",
    ]);
    expect(group(first, "child").rules[0]).toBe(a);
    const second = moveFilterRule(first, "a", {
      groupId: "deep",
      beforeId: null,
    });
    expect(group(second, "deep").rules).toEqual([a]);
    const third = moveFilterRule(second, "a", {
      groupId: "sibling",
      beforeId: null,
    });
    expect(group(third, "deep").rules).toEqual([]);
    expect(group(third, "sibling").rules).toEqual([c, a]);
    const final = moveFilterRule(third, "a", {
      groupId: "root",
      beforeId: "child",
    });
    expect(final).toEqual(tree);
    expect(tree).toEqual(before);
  });
  test("同一グループで順序を変える、同じ位置なら元ツリーを返す", () => {
    const flat: FilterGroup = {
      id: "root",
      combinator: "or",
      rules: [a, b, c],
    };
    const moved = moveFilterRule(flat, "a", {
      groupId: "root",
      beforeId: null,
    });
    expect(moved.rules).toEqual([b, c, a]);
    expect(moveFilterRule(flat, "a", { groupId: "root", beforeId: "b" })).toBe(
      flat,
    );
    expect(moveFilterRule(moved, "a", { groupId: "root", beforeId: "a" })).toBe(
      moved,
    );
  });
  test("無効な移動先・存在しない条件・グループ自身の移動を拒否", () => {
    expect(
      moveFilterRule(tree, "a", { groupId: "missing", beforeId: null }),
    ).toBe(tree);
    expect(moveFilterRule(tree, "a", { groupId: "child", beforeId: "c" })).toBe(
      tree,
    );
    expect(
      moveFilterRule(tree, "missing", { groupId: "root", beforeId: null }),
    ).toBe(tree);
    expect(
      moveFilterRule(tree, "child", { groupId: "deep", beforeId: null }),
    ).toBe(tree);
    expect(
      filterRuleDestinations(tree).map(({ destination }) => destination),
    ).toContainEqual({ groupId: "deep", beforeId: null });
  });
  test("移した後の論理式を適用し、元のAND/ORは維持する", () => {
    const simple: FilterGroup = {
      id: "root",
      combinator: "and",
      rules: [a, { id: "child", combinator: "or", rules: [b, c] }],
    };
    const subject = {
      origin: "task" as const,
      environmentId: null,
      taskStatus: "done" as const,
      threadState: "read" as const,
      archived: false,
    };
    expect(matchesFilter(simple, subject)).toBe(false);
    const moved = moveFilterRule(simple, "a", {
      groupId: "child",
      beforeId: null,
    });
    expect(matchesFilter(moved, subject)).toBe(true);
    expect(moved.combinator).toBe("and");
    expect(group(moved, "child").combinator).toBe("or");
  });
});
