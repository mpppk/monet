import { expect, test } from "bun:test";
import type { Root } from "hast";
import {
  fileReference,
  rehypeAnswerFiles,
} from "../../src/web/lib/answer-files.ts";

test("ファイル名・行・範囲を判別する", () => {
  expect(fileReference("src/a.ts:42-50")).toEqual({
    path: "src/a.ts",
    line: 42,
    end: 50,
  });
  expect(fileReference("~/日本 語.md:5")?.line).toBe(5);
  expect(fileReference("/work/a.ts")?.path).toBe("/work/a.ts");
  for (const invalid of [
    "and/or",
    "../secret.txt",
    "https://example.com/a.ts",
    "cat a.ts",
    "a.ts:0",
    "a.ts:3-1",
  ])
    expect(fileReference(invalid)).toBeUndefined();
});
test("本文とインラインコードだけを変換し、リンクやコードブロックは保つ", () => {
  const tree: Root = {
    type: "root",
    children: [
      {
        type: "text",
        value: "src/a.ts:5 を確認。 https://example.org/b.ts cat c.ts",
      },
      ...["a", "pre", "code"].map((tagName) => ({
        type: "element" as const,
        tagName,
        properties: {},
        children: [{ type: "text" as const, value: "日本 語.md" }],
      })),
    ],
  };
  rehypeAnswerFiles()(tree);
  expect(JSON.stringify(tree).match(/dataAnswerFile/g)).toHaveLength(2);
});
