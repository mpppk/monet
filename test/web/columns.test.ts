import { describe, expect, test } from "bun:test";
import {
  type Column,
  type ColumnTree,
  closeColumn,
  emptyTree,
  findColumn,
  MAIN_COLUMN,
  openColumn,
  pathGraph,
  pathOf,
  recentColumns,
  reopenColumn,
  siblingsOf,
  switchColumn,
  switchToPath,
} from "../../src/web/lib/columns.ts";

type Value = { label: string };

const open = (
  tree: ColumnTree<Value>,
  key: string,
  from: string,
  options: {
    identities?: string[];
    main?: string[];
    max?: number;
    transient?: boolean;
  } = {},
) =>
  openColumn(tree, {
    key,
    identities: options.identities ?? [`page:${key}`],
    value: { label: key },
    from,
    transient: options.transient,
    ...(options.main === undefined ? {} : { mainIdentities: options.main }),
    ...(options.max === undefined ? {} : { max: options.max }),
  });

const keys = (tree: ColumnTree<Value>) => pathOf(tree).map((node) => node.key);

/** メイン → A → B と開いた状態。 */
const chain = () => {
  let tree = emptyTree<Value>();
  tree = open(tree, "A", MAIN_COLUMN).tree;
  tree = open(tree, "B", "A").tree;
  return tree;
};

describe("カラムの経路（#254）", () => {
  test("開いた元のカラムのすぐ右に開き、それより右の経路は隠して残す", () => {
    const tree = open(chain(), "C", MAIN_COLUMN).tree;
    expect(keys(tree)).toEqual(["C"]);
    expect(tree.nodes.map((node) => node.key)).toEqual(["A", "B", "C"]);
    expect(siblingsOf(tree, "C").map((node) => node.key)).toEqual(["A", "C"]);
    // 別の経路に切り替えると、A → B がそのまま戻る
    expect(keys(switchColumn(tree, "A"))).toEqual(["A", "B"]);
  });

  test("同じ会話から順に開いた末端のノートを経路に残さない（#342）", () => {
    let tree = emptyTree<Value>();
    for (const key of ["A", "B", "C"]) {
      tree = open(tree, key, MAIN_COLUMN, { transient: true }).tree;
      expect(keys(tree)).toEqual([key]);
      expect(siblingsOf(tree, key).map((node) => node.key)).toEqual([key]);
    }
    expect(tree.nodes).toHaveLength(1);
  });

  test("子カラムのある経路には切り替えて戻れ、切り替え前の葉は残さない（#342）", () => {
    const parent = open(emptyTree<Value>(), "A", MAIN_COLUMN, {
      transient: true,
    }).tree;
    const withChild = open(parent, "B", "A").tree;
    const switched = open(withChild, "C", MAIN_COLUMN, {
      transient: true,
    }).tree;
    expect(keys(switched)).toEqual(["C"]);
    expect(siblingsOf(switched, "C").map((node) => node.key)).toEqual([
      "A",
      "C",
    ]);
    const restored = switchColumn(switched, "A");
    expect(keys(restored)).toEqual(["A", "B"]);
    expect(restored.nodes.map((node) => node.key)).toEqual(["A", "B"]);
  });

  test("右端にセッション詳細を足しただけならノートを経路に残さない（#342）", () => {
    const parent = open(emptyTree<Value>(), "A", MAIN_COLUMN, {
      transient: true,
    }).tree;
    const withDetails = open(parent, "details", "end").tree;
    const switched = open(withDetails, "B", MAIN_COLUMN, {
      transient: true,
    }).tree;
    expect(keys(switched)).toEqual(["B"]);
    expect(switched.nodes.map((node) => node.key)).toEqual(["B"]);
  });

  test("途中のカラムから開くと、その右だけを入れ替える", () => {
    const tree = open(chain(), "C", "A").tree;
    expect(keys(tree)).toEqual(["A", "C"]);
    expect(keys(switchColumn(tree, "B"))).toEqual(["A", "B"]);
  });

  test("セッション詳細など（end）は、表示している経路の右端に足す", () => {
    expect(keys(open(chain(), "D", "end").tree)).toEqual(["A", "B", "D"]);
  });

  test("表示している経路（メインを含む）にあるものは開かずにそのカラムを返す。隠した経路にあるものは新しく開く", () => {
    const tree = chain();
    expect(open(tree, "X", "B", { identities: ["page:A"] })).toMatchObject({
      kind: "existing",
      key: "A",
    });
    expect(
      open(tree, "X", "B", { identities: ["chat:m"], main: ["chat:m"] }),
    ).toMatchObject({ kind: "existing", key: MAIN_COLUMN });
    const hiddenA = open(tree, "C", MAIN_COLUMN).tree;
    const reopened = open(hiddenA, "A2", "C", { identities: ["page:A"] });
    expect(reopened.kind).toBe("opened");
    expect(keys(reopened.tree)).toEqual(["C", "A2"]);
  });

  test("閉じると、そこから開いたカラムも閉じ、同じ元の別の経路（最後に表示したもの）を出す", () => {
    let tree = open(chain(), "C", MAIN_COLUMN).tree;
    tree = switchColumn(tree, "A");
    tree = open(tree, "D", MAIN_COLUMN).tree;
    // メインから A（→ B）、C、D の 3 本。A が D の前に最後に表示した経路
    tree = closeColumn(tree, "D");
    expect(keys(tree)).toEqual(["A", "B"]);
    tree = closeColumn(tree, "A");
    expect(tree.nodes.map((node) => node.key)).toEqual(["C"]);
    expect(keys(tree)).toEqual(["C"]);
  });

  test("上限を超えたら、最後に表示したのが古い隠した経路から捨てる", () => {
    let tree = chain(); // A → B
    tree = open(tree, "C", MAIN_COLUMN).tree; // C（A → B は隠す）
    tree = open(tree, "D", MAIN_COLUMN, { max: 3 }).tree; // 4 個目
    expect(tree.nodes.map((node) => node.key)).toEqual(["C", "D"]);
    expect(keys(tree)).toEqual(["D"]);
  });
});

describe("findColumn（#248）", () => {
  const columns: Column<{ kind: string }>[] = [
    { key: "a", kind: "chat", identities: ["chat:c1", "wikichat:p1"] },
    { key: "b", kind: "page", identities: ["page:p2"] },
  ];

  test("会話は分岐ごとの会話 ID、ノートはノート ID で見つける", () => {
    expect(findColumn(columns, ["chat:c1"])).toBe("a");
    expect(findColumn(columns, ["wikichat:p1"])).toBe("a");
    expect(findColumn(columns, ["page:p2"])).toBe("b");
    expect(findColumn(columns, ["chat:c2"])).toBeUndefined();
  });

  test("メインに出ているものは、メインのカラム", () => {
    expect(findColumn(columns, ["chat:main"], ["chat:main"])).toBe(MAIN_COLUMN);
  });
});

describe("カラムの起点（#267）", () => {
  const origin = (chatId: string) => ({ kind: "sideQuote" as const, chatId });
  const openWith = (
    tree: ColumnTree<Value>,
    key: string,
    from: string,
    identities: string[],
    chatId: string,
  ) =>
    openColumn(tree, {
      key,
      identities,
      value: { label: key },
      from,
      origin: origin(chatId),
    });

  test("開いたカラムに起点を残し、すでに開いているカラムを選び直すと起点を移す", () => {
    const first = openWith(emptyTree(), "A", MAIN_COLUMN, ["page:p"], "1");
    expect(pathOf(first.tree)[0]?.origin).toEqual(origin("1"));
    const again = openWith(first.tree, "X", MAIN_COLUMN, ["page:p"], "2");
    expect(again).toMatchObject({ kind: "existing", key: "A" });
    expect(pathOf(again.tree)[0]?.origin).toEqual(origin("2"));
    expect(again.tree.nodes).toHaveLength(1);
  });

  test("起点を渡さなければ、選び直しても起点はそのまま", () => {
    const first = openWith(emptyTree(), "A", MAIN_COLUMN, ["page:p"], "1");
    const again = open(first.tree, "X", MAIN_COLUMN, {
      identities: ["page:p"],
    });
    expect(again.tree).toBe(first.tree);
  });

  test("メインに出ているものを選んでも、カラムの起点は変えない", () => {
    const first = openWith(emptyTree(), "A", MAIN_COLUMN, ["page:p"], "1");
    const result = openColumn(first.tree, {
      key: "X",
      identities: ["chat:m"],
      value: { label: "X" },
      from: "A",
      mainIdentities: ["chat:m"],
      origin: origin("2"),
    });
    expect(result).toMatchObject({ kind: "existing", key: MAIN_COLUMN });
    expect(result.tree).toBe(first.tree);
  });
});

describe("経路のグラフ（#351）", () => {
  /** メイン → A → B → D、A → C（隠した経路）、メイン → E（表示中）。 */
  const branched = () => {
    let tree = chain();
    tree = open(tree, "D", "B").tree;
    tree = open(tree, "C", "A").tree;
    tree = switchColumn(tree, "B");
    tree = open(tree, "E", MAIN_COLUMN).tree;
    return tree;
  };

  test("メインから深さ優先・開いた順に並べ、表示している経路を示す", () => {
    const tree = branched();
    expect(keys(tree)).toEqual(["E"]);
    expect(
      pathGraph(tree).map(({ node, depth, onPath }) => [
        node.key,
        node.parent,
        depth,
        onPath,
      ]),
    ).toEqual([
      ["A", MAIN_COLUMN, 1, false],
      ["B", "A", 2, false],
      ["D", "B", 3, false],
      ["C", "A", 2, false],
      ["E", MAIN_COLUMN, 1, true],
    ]);
  });

  test("隠した経路の奥のカラムを選ぶと、途中の親も含めてその経路に切り替え、続きも戻る", () => {
    const tree = branched();
    expect(keys(switchToPath(tree, "D"))).toEqual(["A", "B", "D"]);
    // 途中のカラムを選ぶと、以前その先に表示していたカラムも続けて戻る
    expect(keys(switchToPath(tree, "B"))).toEqual(["A", "B", "D"]);
    expect(keys(switchToPath(tree, "C"))).toEqual(["A", "C"]);
    expect(switchToPath(tree, "missing")).toBe(tree);
  });

  test("経路に登録しない一時表示の末端のノート（#342）は含めない", () => {
    let tree = emptyTree<Value>();
    tree = open(tree, "A", MAIN_COLUMN).tree;
    tree = open(tree, "T", "A", { transient: true }).tree;
    expect(pathGraph(tree).map(({ node }) => node.key)).toEqual(["A"]);
    // 一時表示のノートから先に開いたら、経路の途中として含める
    tree = open(tree, "U", "T").tree;
    expect(pathGraph(tree).map(({ node }) => node.key)).toEqual([
      "A",
      "T",
      "U",
    ]);
  });
});

describe("閉じたカラム（#806）", () => {
  const remember = (before: ColumnTree<Value>, after: ColumnTree<Value>) => ({
    ...after,
    closed: recentColumns(before, after),
  });
  test("一時表示の切り替えを新しい順に5件まで記録し、通常の操作で開き直すと除く", () => {
    let tree = emptyTree<Value>();
    for (const key of "ABCDEFG")
      tree = remember(
        tree,
        open(tree, key, MAIN_COLUMN, { transient: true }).tree,
      );
    expect(tree.closed?.map((node) => node.key)).toEqual([
      "F",
      "E",
      "D",
      "C",
      "B",
    ]);
    const next = remember(
      tree,
      open(tree, "new", MAIN_COLUMN, { identities: ["page:E"] }).tree,
    );
    expect(next.closed.map((node) => node.key)).toEqual([
      "G",
      "F",
      "D",
      "C",
      "B",
    ]);
  });
  test("親が残っていれば隠れた経路に戻り、親がなければメインの右に開く", () => {
    const tree = chain();
    const childClosed = remember(tree, closeColumn(tree, "B"));
    const hidden = open(childClosed, "C", MAIN_COLUMN).tree;
    const restored = reopenColumn(hidden, "B");
    expect(keys(restored)).toEqual(["A", "B"]);
    expect(restored.closed).toEqual([]);
    const removed = remember(tree, closeColumn(tree, "A"));
    expect(keys(reopenColumn(removed, "B"))).toEqual(["B"]);
  });
  test("上限で消えたカラムを残し、補助カラムは除く", () => {
    const tree = open(chain(), "details", "end").tree;
    const next = open(tree, "C", MAIN_COLUMN, { max: 2 }).tree;
    expect(recentColumns(tree, next).map((node) => node.key)).toEqual([
      "B",
      "A",
    ]);
  });
});
