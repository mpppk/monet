import { expect, test } from "bun:test";
import { type BacklinkPage, noteBacklinks } from "../../src/wiki/backlinks.tsx";

const page = (
  id: string,
  title: string,
  body = "",
  extra: Partial<BacklinkPage> = {},
): BacklinkPage => ({
  id,
  title,
  body,
  wikiId: "w",
  scope: "wiki",
  aliases: [],
  ...extra,
});

test("ノート本文の実際の明示リンクと用語リンクを、参照元ごとにまとめる", () => {
  const target = page("target", "関係タプル", "関係タプル自体", {
    aliases: ["Relation tuple"],
  });
  const source = page(
    "source",
    "参照元",
    [
      "これは関係タプルの説明です。**Relation tuple**を使います。",
      "",
      "リンクは[こちら](wiki:target)です。",
      "",
      "コード内の `関係タプル` と [関係タプル](https://example.com)",
      "",
      "```",
      "[関係タプル](wiki:target)",
      "```",
      "",
      "$$\\text{関係タプル}$$",
      "",
      "不明な[関係タプル](wiki:missing)",
      "",
      "https://example.com/関係タプル",
      "",
      "![関係タプル](https://example.com/image.png)",
    ].join("\n"),
  );
  const alias = page("alias", "別名参照", "Relation tupleとは");
  const noLink = page("no-link", "非参照", "[別の資料](wiki:missing)");
  const pages = [source, target, alias, noLink];
  const rows = noteBacklinks(target.id, pages, () => pages);
  expect(rows.map(({ pageId, count }) => ({ pageId, count }))).toEqual([
    { pageId: "source", count: 3 },
    { pageId: "alias", count: 1 },
  ]);
  expect(rows[0]?.excerpts.map((excerpt) => excerpt.text)).toEqual([
    "関係タプル",
    "Relation tuple",
    "こちら",
  ]);
  expect(rows[0]?.excerpts[0]).toMatchObject({
    before: "これは",
    after: expect.stringContaining("説明"),
  });
});

test("同名の優先順位と長い語優先、明示リンクの公開範囲を用語照合と同じ規則で扱う", () => {
  const target = page("target", "関係タプル", "", { aliases: ["略称"] });
  const shadow = page("shadow", "関係タプル", "", {
    wikiId: "task-w",
    scope: "task",
  });
  const long = page("long", "関係タプルモデル");
  const source = page(
    "source",
    "参照元",
    "関係タプル 関係タプルモデル 略称 [明示](wiki:target)",
  );
  const pages = [shadow, target, long, source];
  expect(
    noteBacklinks(target.id, [source, target], () => pages)[0]?.count,
  ).toBe(2);
  expect(noteBacklinks(shadow.id, [source], () => pages)[0]?.count).toBe(1);
  const anotherWiki = { ...target, wikiId: "other" };
  const explicitOnly = { ...source, body: "[明示](wiki:target)" };
  expect(
    noteBacklinks(target.id, [explicitOnly], () => [anotherWiki, source]),
  ).toEqual([]);
  expect(noteBacklinks(target.id, [source], () => [source])).toEqual([]);
});

test("保存後の本文・タイトル・別名の変更に追従し、古い解析で照合しない", () => {
  const target = page("target", "ノートB");
  const source = page("source", "ノートA", "古い用語を説明する。");
  expect(noteBacklinks(target.id, [source], () => [target, source])).toEqual(
    [],
  );
  const renamed = { ...target, aliases: ["古い用語"] };
  expect(
    noteBacklinks(target.id, [source], () => [renamed, source])[0]?.count,
  ).toBe(1);
  expect(
    noteBacklinks(target.id, [{ ...source, body: "更新済み" }], () => [
      renamed,
      source,
    ]),
  ).toEqual([]);
  expect(noteBacklinks(target.id, [source], () => [target, source])).toEqual(
    [],
  );
});
