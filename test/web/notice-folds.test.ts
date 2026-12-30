import { expect, test } from "bun:test";
import { foldNotices, type ShownItem } from "../../src/web/lib/notice-folds.ts";

/** n: 自動通知、m: 通常のメッセージ、o: そのほか。ID は種類と位置（例: n0）。 */
const items = (text: string): ShownItem[] =>
  [...text].map((char, index) => ({
    id: `${char}${index}`,
    kind: char === "n" ? "notice" : char === "m" ? "message" : "other",
  }));

/** まとまりごとの「最初の通知の ID × 件数」と、折りたたむ通知の一覧。 */
const foldsOf = (text: string) => {
  const folds = foldNotices(items(text));
  return {
    groups: [...new Set(folds.values())].map(
      ({ key, count }) => `${key}×${count}`,
    ),
    ids: [...folds.keys()],
  };
};

test("新しいほうから 2 件目の通常のメッセージより前の通知だけを折りたたむ", () => {
  expect(foldsOf("nmm")).toEqual({ groups: ["n0×1"], ids: ["n0"] });
  // 2 件目より新しい範囲は、間も後ろも展開したまま
  expect(foldsOf("nmnmn")).toEqual({ groups: ["n0×1"], ids: ["n0"] });
  expect(foldsOf("mnmn").ids).toEqual([]);
});

test("続いている通知は 1 つにまとめ、通常のメッセージやほかの項目をまたがない", () => {
  expect(foldsOf("nnmnnnmm")).toEqual({
    groups: ["n0×2", "n3×3"],
    ids: ["n0", "n1", "n3", "n4", "n5"],
  });
  expect(foldsOf("nonnmm").groups).toEqual(["n0×1", "n2×2"]);
});

test("通常のメッセージが 2 件未満なら折りたたまない", () => {
  for (const text of ["", "nnn", "nnmn", "nmo", "nono"])
    expect(foldsOf(text).ids).toEqual([]);
});

test("メッセージが増えると境界が進み、折りたたみ済みのまとまりの識別子は変わらない", () => {
  expect(foldsOf("nmnnm").groups).toEqual(["n0×1"]);
  expect(foldsOf("nmnnmn").groups).toEqual(["n0×1"]);
  expect(foldsOf("nmnnmnm").groups).toEqual(["n0×1", "n2×2"]);
});
