import { expect, test } from "bun:test";
import {
  loadRelationEdgeLabels,
  setRelationEdgeLabels,
} from "../../src/web/lib/relation-edge-labels.ts";

test("関係図の線の名前は、未設定や不正な値なら常に表示する", () => {
  for (const value of [null, "", "hover", "always"])
    expect(loadRelationEdgeLabels({ getItem: () => value })).toBe("always");
  expect(
    loadRelationEdgeLabels({
      getItem: () => {
        throw new Error("使えない");
      },
    }),
  ).toBe("always");
});

test("保存した表示方法を読み戻せる", () => {
  const values = new Map<string, string>();
  const storage = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
  setRelationEdgeLabels("active", storage);
  expect(loadRelationEdgeLabels(storage)).toBe("active");
  setRelationEdgeLabels("always", storage);
  expect(loadRelationEdgeLabels(storage)).toBe("always");
});
