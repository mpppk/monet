import { expect, test } from "bun:test";
import {
  linkNoteCitations,
  pageIdFromHref,
  sectionFromHref,
} from "../../src/wiki/citations.ts";
import {
  displaySectionMarkdown,
  noteHeadings,
  reconcileSections,
  resolveSection,
  rewriteSectionLinks,
  sectionLinks,
  sectionStates,
} from "../../src/wiki/sections.ts";

test("日本語、固定アンカー、重複見出しを解析し、コードの偽見出しを除く", () => {
  const body =
    "# 認証方式\n本文\n## 詳細 {#auth}\n\n```md\n# 無効\n```\n## 同名\nA\n## 同名\nB";
  const headings = noteHeadings(body, "p");
  expect(headings.map((h) => [h.title, h.anchor])).toEqual([
    ["認証方式", "認証方式"],
    ["詳細", "auth"],
    ["同名", "同名-1"],
    ["同名", "同名-2"],
  ]);
  expect(resolveSection(headings, "同名")).toBeUndefined();
  expect(displaySectionMarkdown(body, "p")).not.toContain("{#auth}");
  expect(displaySectionMarkdown(body, "p")).toContain("# 無効");
});
test("明確な rename は安定IDを保ち、該当リンクだけ更新、旧アンカーも解決", () => {
  const before = "# 認証方式\n本文\n# 詳細 {#auth}\n説明";
  const after = "# 認証の仕組み\n本文\n# 詳細 {#auth}\n説明";
  const sections = sectionStates(before, "p");
  const update = reconcileSections("p", before, sections, after);
  expect(update.sections[0]?.id).toBe(sections[0]?.id);
  expect(resolveSection(update.sections, "認証方式")?.anchor).toBe(
    "認証の仕組み",
  );
  const note =
    "[認証方式](wiki:p#認証方式) [自分の表記](wiki:p#認証方式) [詳細](wiki:p#auth)\n\n`[偽](wiki:p#認証方式)`";
  const changed = rewriteSectionLinks(note, "a", "p", update.renames);
  expect(changed).toContain(
    "[認証の仕組み](wiki:p#" + encodeURIComponent("認証の仕組み") + ")",
  );
  expect(changed).toContain(
    "[自分の表記](wiki:p#" + encodeURIComponent("認証の仕組み") + ")",
  );
  expect(changed).toContain("[詳細](wiki:p#auth)");
  expect(changed).toContain("`[偽](wiki:p#認証方式)`");
  expect(sectionLinks(note)).toHaveLength(3);
});
test("重複見出しの移動、削除後のアンカー再利用を安全に扱う", () => {
  const before = "# 同じ\nA\n# 同じ\nB";
  const old = sectionStates(before, "p");
  const reordered = "# 同じ\nB\n# 同じ\nA";
  const moved = reconcileSections("p", before, old, reordered);
  expect(moved.sections.slice(0, 2).map((h) => h.id)).toEqual([
    old[1]?.id ?? "",
    old[0]?.id ?? "",
  ]);
  expect(moved.sections.slice(0, 2).map((h) => h.anchor)).toEqual([
    "同じ-2",
    "同じ-1",
  ]);
  const removed = reconcileSections("p", reordered, moved.sections, "");
  const added = reconcileSections(
    "p",
    "",
    removed.sections,
    "# 同じ-1\n別の意味",
  );
  expect(added.sections[0]?.anchor).not.toBe("同じ-1");
  expect(
    resolveSection(
      noteHeadings("# 同じ-1\n別の意味", "p", added.sections),
      "同じ-1",
    ),
  ).toBeUndefined();
});

test("複雑なMarkdownリンクも構文木を通じて書き換え、コードは無変更", () => {
  const raw = '[**詳細**](<wiki:p#new heading> "補足")\n\n`[例](wiki:p#auth)`';
  expect(sectionLinks(raw)[0]).toMatchObject({
    pageId: "p",
    anchor: "new heading",
    rawLabel: "**詳細**",
  });
  expect(linkNoteCitations(raw)).toBe(
    '[**詳細**](#wiki-p%23new%20heading "補足")\n\n`[例](wiki:p#auth)`',
  );
  expect(pageIdFromHref("#wiki-p%23new%20heading")).toBe("p");
  expect(sectionFromHref("#wiki-p%23new%20heading")).toBe("new heading");
});
