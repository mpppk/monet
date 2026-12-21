import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readColumnMemory, writeColumnMemory } from "./column-memory.ts";
import {
  type ColumnOrigin,
  captureOrigin,
  trackPointer,
} from "./column-origin.ts";

/**
 * メインの右に並べるカラム（#248）。identities のどれかが同じなら、同じものを開いているとみなす。
 */
export type Column<T> = T & {
  key: string;
  /** 会話は `chat:<会話 ID>`（分岐ごと）、ノートは `page:<ノート ID>` など。 */
  identities: readonly string[];
};

/** メインのカラムのキー（スクロール・強調の対象で、経路の根）。 */
export const MAIN_COLUMN = "main";

/** 隠した経路を含めて、開いておけるカラムの数（#254）。 */
export const MAX_COLUMNS = 10;

/**
 * カラムの経路（#254）。カラムは開いた元のカラム（parent）を持つ木になる。
 * 表示するのは、メインから各カラムの「表示している子」（active）をたどった 1 本の経路だけで、
 * ほかの枝は別の経路として隠しておく。
 */
export type ColumnNode<T> = Column<T> & {
  /** 開いた元のカラム（メインなら MAIN_COLUMN）。 */
  parent: string;
  /** 最後に表示した順（大きいほど新しい）。隠した経路を捨てる順に使う。 */
  shownAt: number;
  /** 子のない間は、同じ元の別のカラムに切り替えたときに取り除く。 */
  transient?: boolean | undefined;
  /** 開いた起点（元のカラムの中で強調する。#267）。分からなければ undefined。 */
  origin?: ColumnOrigin | undefined;
  /** サイドチャットで最後に送信した、または選択した会話。 */
  conversationId?: string;
};

export type ColumnTree<T> = {
  /** 同じタブ内で閉じた順（新しいものが先）。 */
  closed?: readonly ColumnNode<T>[];
  /** 開いた順。 */
  nodes: readonly ColumnNode<T>[];
  /** カラム（とメイン）ごとの、表示している子。 */
  active: Readonly<Record<string, string>>;
  /** shownAt に使う、増え続ける番号。 */
  clock: number;
};

const withoutDom = <T>(node: ColumnNode<T>): ColumnNode<T> => ({
  ...node,
  origin: node.origin?.kind === "sideQuote" ? node.origin : undefined,
  ...("returnFocus" in node ? { returnFocus: null } : {}),
});

/** 操作前後の差から、明示的な閉鎖、一時表示の解除、上限超過をまとめて扱う。 */
export const recentColumns = <T>(
  before: ColumnTree<T>,
  after: ColumnTree<T>,
  main: readonly string[] = [],
) => {
  const open = new Set(after.nodes.map((node) => node.key));
  const seen = new Set([
    ...main,
    ...after.nodes.flatMap((node) => node.identities),
  ]);
  const closed: ColumnNode<T>[] = [];
  const removed = before.nodes.filter((node) => !open.has(node.key));
  for (const node of [...removed.reverse(), ...(before.closed ?? [])]) {
    if (open.has(node.key) || node.identities.some((id) => seen.has(id)))
      continue;
    closed.push(withoutDom(node));
    for (const id of node.identities) seen.add(id);
    if (closed.length === 5) break;
  }
  return closed;
};

export const emptyTree = <T>(): ColumnTree<T> => ({
  nodes: [],
  active: {},
  clock: 0,
});

/** 表示している経路（メインの右から順に）。 */
export const pathOf = <T>(tree: ColumnTree<T>): ColumnNode<T>[] => {
  const path: ColumnNode<T>[] = [];
  let current = MAIN_COLUMN;
  for (;;) {
    const next = tree.active[current];
    const node = tree.nodes.find((item) => item.key === next);
    if (node === undefined) return path;
    path.push(node);
    current = node.key;
  }
};

/** key のカラムと、そこから開いたカラム（隠した経路を含む）のキー。 */
const subtreeOf = <T>(
  nodes: readonly ColumnNode<T>[],
  key: string,
): Set<string> => {
  const keys = new Set([key]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const node of nodes) {
      if (!keys.has(node.key) && keys.has(node.parent)) {
        keys.add(node.key);
        grew = true;
      }
    }
  }
  return keys;
};

/** カラムとその子孫を取り除く。表示していたなら、同じ元から開いた別の経路（最後に表示したもの）に切り替える。 */
const removeSubtree = <T>(tree: ColumnTree<T>, key: string): ColumnTree<T> => {
  const target = tree.nodes.find((node) => node.key === key);
  if (target === undefined) return tree;
  const removed = subtreeOf(tree.nodes, key);
  const nodes = tree.nodes.filter((node) => !removed.has(node.key));
  const active = Object.fromEntries(
    Object.entries(tree.active).filter(
      ([parent, child]) => !removed.has(parent) && !removed.has(child),
    ),
  );
  if (tree.active[target.parent] === key) {
    const fallback = nodes
      .filter((node) => node.parent === target.parent)
      .sort((a, b) => b.shownAt - a.shownAt)[0];
    if (fallback !== undefined) active[target.parent] = fallback.key;
  }
  return { ...tree, nodes, active };
};

/** 表示した時刻を付け、切り替え前の一時的な葉を取り除く。 */
const stamp = <T>(tree: ColumnTree<T>): ColumnTree<T> => {
  const parents = new Set(tree.nodes.map((node) => node.parent));
  let current = tree;
  for (const node of tree.nodes) {
    if (
      node.transient &&
      !parents.has(node.key) &&
      current.active[node.parent] !== node.key
    ) {
      current = removeSubtree(current, node.key);
    }
  }
  const clock = current.clock + 1;
  const shown = new Set(pathOf(current).map((node) => node.key));
  return {
    ...current,
    clock,
    nodes: current.nodes.map((node) =>
      shown.has(node.key) ? { ...node, shownAt: clock } : node,
    ),
  };
};

/** 隠した経路を、最後に表示したのが古いものから捨てて、カラムの数を上限に収める。 */
const evict = <T>(tree: ColumnTree<T>, max: number): ColumnTree<T> => {
  let current = tree;
  while (current.nodes.length > max) {
    const shown = new Set([
      MAIN_COLUMN,
      ...pathOf(current).map((node) => node.key),
    ]);
    // 隠した経路の根（表示しているカラムから開いた、表示していないカラム）
    const oldest = current.nodes
      .filter((node) => !shown.has(node.key) && shown.has(node.parent))
      .sort((a, b) => a.shownAt - b.shownAt)[0];
    if (oldest === undefined) return current;
    current = removeSubtree(current, oldest.key);
  }
  return current;
};

/**
 * すでに開いているカラムを探す。メインに出ているものなら MAIN_COLUMN。
 * 探すのは表示している経路だけ（隠した経路にあっても、今の経路に新しく開く）。
 */
export const findColumn = <T>(
  columns: readonly Column<T>[],
  identities: readonly string[],
  mainIdentities: readonly string[] = [],
): string | undefined => {
  if (identities.some((id) => mainIdentities.includes(id))) return MAIN_COLUMN;
  return columns.find((column) =>
    column.identities.some((id) => identities.includes(id)),
  )?.key;
};

export type OpenResult<T> =
  | { kind: "existing"; key: string; tree: ColumnTree<T> }
  | { kind: "opened"; key: string; tree: ColumnTree<T> };

/**
 * from のカラムから開く（#254）。from のすぐ右に開き、それより右にあった経路は別の経路として隠す。
 * 表示している経路（メインを含む）にすでにあれば、開かずにそのカラムを返す。
 * そのときは起点を今の起点に移す（最後に選んだ箇所を強調する。#267）。
 */
export const openColumn = <T>(
  tree: ColumnTree<T>,
  input: {
    key: string;
    identities: readonly string[];
    value: T;
    from: string;
    /** セッション詳細からは、同じノートが別の親の下にあってもメイン直下に開く。 */
    direct?: boolean | undefined;
    mainIdentities?: readonly string[];
    max?: number;
    transient?: boolean | undefined;
    origin?: ColumnOrigin | undefined;
  },
): OpenResult<T> => {
  const path = pathOf(tree);
  const existing = findColumn(
    input.direct ? path.filter((node) => node.parent === input.from) : path,
    input.identities,
    input.mainIdentities,
  );
  if (existing !== undefined) {
    if (existing === MAIN_COLUMN || input.origin === undefined) {
      return { kind: "existing", key: existing, tree };
    }
    return {
      kind: "existing",
      key: existing,
      tree: {
        ...tree,
        nodes: tree.nodes.map((node) =>
          node.key === existing ? { ...node, origin: input.origin } : node,
        ),
      },
    };
  }
  const parent =
    input.from === MAIN_COLUMN || path.some((node) => node.key === input.from)
      ? input.from
      : (path.at(-1)?.key ?? MAIN_COLUMN);
  const node = {
    ...input.value,
    key: input.key,
    identities: input.identities,
    parent,
    shownAt: tree.clock,
    transient: input.transient,
    origin: input.origin,
  } as ColumnNode<T>;
  const opened = stamp({
    ...tree,
    nodes: [...tree.nodes, node],
    active: { ...tree.active, [parent]: input.key },
  });
  return {
    kind: "opened",
    key: input.key,
    tree: evict(opened, input.max ?? MAX_COLUMNS),
  };
};

/** カラムを閉じる。そこから開いたカラム（右のカラムと、隠した経路）も閉じる。 */
export const closeColumn = <T>(
  tree: ColumnTree<T>,
  key: string,
): ColumnTree<T> => stamp(removeSubtree(tree, key));

/** 同じ元から開いた別の経路（key のカラム）に切り替える。 */
export const switchColumn = <T>(
  tree: ColumnTree<T>,
  key: string,
): ColumnTree<T> => {
  const node = tree.nodes.find((item) => item.key === key);
  if (node === undefined) return tree;
  return stamp({ ...tree, active: { ...tree.active, [node.parent]: key } });
};

/**
 * key のカラムまでの経路に切り替える（#351）。メインから key までの各カラムで、表示する子を
 * その経路のものにする。key より先は、以前表示していた子（active）をそのままたどるので、続きも戻る。
 */
export const switchToPath = <T>(
  tree: ColumnTree<T>,
  key: string,
): ColumnTree<T> => {
  const byKey = new Map(tree.nodes.map((node) => [node.key, node]));
  if (!byKey.has(key)) return tree;
  const active = { ...tree.active };
  for (
    let node = byKey.get(key);
    node !== undefined;
    node = byKey.get(node.parent)
  ) {
    active[node.parent] = node.key;
  }
  return stamp({ ...tree, active });
};

/** 元の親が残っていればその経路を復元し、なければ起点の会話から開く。 */
export const reopenColumn = <T>(
  tree: ColumnTree<T>,
  key: string,
): ColumnTree<T> => {
  const node = tree.closed?.find((item) => item.key === key);
  if (!node) return tree;
  const parent = tree.nodes.some((item) => item.key === node.parent)
    ? node.parent
    : MAIN_COLUMN;
  const restored = switchToPath(
    {
      ...tree,
      nodes: [
        ...tree.nodes,
        {
          ...node,
          parent,
          origin: parent === node.parent ? node.origin : undefined,
        },
      ],
      closed: tree.closed?.filter((item) => item.key !== key) ?? [],
    },
    key,
  );
  return evict(restored, MAX_COLUMNS);
};

/** 経路のグラフの 1 つのノード（#351）。上から順（メインから深さ優先、開いた順）に並べる。 */
export type PathGraphNode<T> = {
  node: ColumnNode<T>;
  /** メインからの深さ（メインのすぐ右が 1）。 */
  depth: number;
  /** 表示している経路にあるか。 */
  onPath: boolean;
};

/**
 * 経路のグラフ（#351）。表示している経路と、隠している別の経路のカラムを、メインを根とする木として返す。
 * 経路に登録しない一時表示の末端のノート（#342）は含めない。
 */
export const pathGraph = <T>(
  tree: ColumnTree<T>,
  options?: { includeVisibleTransient?: boolean },
): PathGraphNode<T>[] => {
  const onPath = new Set(pathOf(tree).map((node) => node.key));
  const parents = new Set(tree.nodes.map((node) => node.parent));
  const includeVisibleTransient = options?.includeVisibleTransient === true;
  const included = tree.nodes.filter(
    (node) =>
      !(
        node.transient === true &&
        !parents.has(node.key) &&
        !(includeVisibleTransient && onPath.has(node.key))
      ),
  );
  const result: PathGraphNode<T>[] = [];
  const visit = (parent: string, depth: number) => {
    for (const node of included) {
      if (node.parent !== parent) continue;
      result.push({ node, depth, onPath: onPath.has(node.key) });
      visit(node.key, depth + 1);
    }
  };
  visit(MAIN_COLUMN, 1);
  return result;
};

/** 同じ元から開いたカラム（key を含む。開いた順）。 */
export const siblingsOf = <T>(
  tree: ColumnTree<T>,
  key: string,
): ColumnNode<T>[] => {
  const node = tree.nodes.find((item) => item.key === key);
  return node === undefined
    ? []
    : tree.nodes.filter((item) => item.parent === node.parent);
};

/** 見出しを強調しておく時間。 */
const HIGHLIGHT_MS = 1600;

/**
 * メインの右に開くカラムの状態（#248、#254）。
 * - 開くと、開いた元のカラムのすぐ右に出してそこまでスクロールする。それより右にあった経路は隠す
 * - 表示している経路（メインを含む）にすでにあるものなら、そのカラムまでスクロールして見出しを強調する
 * - 閉じると、そのカラムとそこから開いたカラムを閉じる
 */
export const useColumns = <T>(
  workspace: string,
  mainIdentities: readonly string[] = [],
  rememberClosed = false,
) => {
  const key = `${workspace}:tree`;
  const [live, setLive] = useState<{ key: string; tree: ColumnTree<T> }>();
  const tree =
    live?.key === key
      ? live.tree
      : (readColumnMemory<ColumnTree<T>>(key) ?? emptyTree<T>());
  const current = useMemo(
    () => ({ current: readColumnMemory<ColumnTree<T>>(key) ?? emptyTree<T>() }),
    [key],
  );
  current.current = tree;
  const activeKey = useRef(key);
  activeKey.current = key;
  const mainRef = useRef(mainIdentities);
  mainRef.current = mainIdentities;
  /** スクロールして見せるカラム（nonce は同じカラムを続けて見せるため）。 */
  type ColumnFocus = { key: string; nonce: number; workspace: string };
  const [reveal, setReveal] = useState<ColumnFocus>();
  const [highlight, setHighlight] = useState<ColumnFocus>();

  const persist = useCallback(
    (next: ColumnTree<T>) => {
      current.current = next;
      writeColumnMemory(key, {
        ...next,
        // 開き直した画面には前の DOM がない。会話の引用元 ID は引き続き使える。
        nodes: next.nodes.map(withoutDom),
      });
      if (activeKey.current === key) setLive({ key, tree: next });
    },
    [current, key],
  );

  const update = useCallback(
    (next: ColumnTree<T>) => {
      if (next === current.current) return;
      persist(
        rememberClosed
          ? {
              ...next,
              closed: recentColumns(current.current, next, mainRef.current),
            }
          : next,
      );
    },
    [current, persist, rememberClosed],
  );

  // 履歴だけの変更なので、直前の履歴を再び取り込む recentColumns は通さない。
  const dismissClosed = useCallback(
    (columnKey: string) => {
      const tree = current.current;
      if (!tree.closed?.some((node) => node.key === columnKey)) return;
      persist({
        ...tree,
        closed: tree.closed.filter((node) => node.key !== columnKey),
      });
    },
    [current, persist],
  );

  const show = useCallback(
    (key: string, emphasize: boolean) => {
      const target = { key, nonce: Math.random(), workspace };
      setReveal(target);
      if (emphasize) setHighlight(target);
    },
    [workspace],
  );

  useEffect(() => {
    if (highlight === undefined) return;
    const timer = setTimeout(() => setHighlight(undefined), HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [highlight]);

  useEffect(trackPointer, []);

  /**
   * from のカラムから開く。開いたカラム（すでにあればそのカラム）のキーを返す。
   * origin は開いた起点（#267）。省くと、今の選択範囲・フォーカス・押した要素から決める。null なら付けない。
   */
  const open = useCallback(
    (
      identities: readonly string[],
      value: T,
      from: string,
      options?: {
        origin?: ColumnOrigin | null;
        transient?: boolean;
        direct?: boolean;
      },
    ): string => {
      const result = openColumn(current.current, {
        key: crypto.randomUUID(),
        identities,
        value,
        from,
        mainIdentities: mainRef.current,
        transient: options?.transient,
        direct: options?.direct,
        origin:
          options?.origin === null
            ? undefined
            : (options?.origin ?? captureOrigin()),
      });
      update(result.tree);
      show(result.key, result.kind === "existing");
      return result.key;
    },
    [current, show, update],
  );

  const close = useCallback(
    (key: string) => update(closeColumn(current.current, key)),
    [current, update],
  );

  const switchTo = useCallback(
    (key: string) => {
      update(switchColumn(current.current, key));
      show(key, false);
    },
    [current, show, update],
  );

  /** key のカラムまでの経路に切り替えて、そのカラムまでスクロールする（#351）。 */
  const switchToPathOf = useCallback(
    (key: string) => {
      const tree = current.current;
      const restored = reopenColumn(tree, key);
      update(restored === tree ? switchToPath(tree, key) : restored);
      show(key, false);
    },
    [current, show, update],
  );

  const closeWhere = useCallback(
    (predicate: (column: ColumnNode<T>) => boolean) => {
      let next = current.current;
      for (const node of current.current.nodes) {
        if (predicate(node)) next = closeColumn(next, node.key);
      }
      update(next);
    },
    [current, update],
  );

  /** カラムが表しているものが分かった・変わったとき（サイドチャットの会話 ID など）。 */
  const addIdentity = useCallback(
    (key: string, identity: string) => {
      const tree = current.current;
      if (
        tree.nodes.some(
          (node) => node.key === key && node.identities.includes(identity),
        )
      ) {
        return;
      }
      update({
        ...tree,
        nodes: tree.nodes.map((node) =>
          node.key === key
            ? { ...node, identities: [...node.identities, identity] }
            : node,
        ),
      });
    },
    [current, update],
  );

  const rememberConversation = useCallback(
    (key: string, conversationId: string) => {
      const tree = current.current;
      const node = tree.nodes.find((item) => item.key === key);
      if (node === undefined || node.conversationId === conversationId) return;
      const identity = `chat:${conversationId}`;
      const identities = node.identities.filter(
        (value) => !value.startsWith("wiki-draft:"),
      );
      update({
        ...tree,
        nodes: tree.nodes.map((item) =>
          item.key === key
            ? {
                ...item,
                conversationId,
                identities: identities.includes(identity)
                  ? identities
                  : [...identities, identity],
              }
            : item,
        ),
      });
    },
    [current, update],
  );

  const path = pathOf(tree);
  const shown = new Set(path.map((node) => node.key));
  return {
    /** 表示している経路のカラム（メインの右から順に）。 */
    columns: path,
    /** すべてのカラム（隠した経路を含む。開いた順）。 */
    all: tree.nodes,
    closed: tree.closed ?? [],
    dismissClosed,
    /** 隠している経路のカラム。消さずに描画しておく。 */
    hidden: tree.nodes.filter((node) => !shown.has(node.key)),
    /** 同じ元から開いたカラム（経路の切り替えの候補）。 */
    siblingsOf: (key: string) => siblingsOf(tree, key),
    open,
    close,
    switchTo,
    switchToPath: switchToPathOf,
    /** 経路のグラフ（#351）。 */
    graph: pathGraph(tree),
    /** 表示中の一時表示ノートも含めた経路のグラフ（#644）。 */
    fullGraph: pathGraph(tree, { includeVisibleTransient: true }),
    closeWhere,
    addIdentity,
    rememberConversation,
    /** メイン（1 列目）に戻る。emphasize なら見出しを強調する。 */
    backToMain: (emphasize = false) => show(MAIN_COLUMN, emphasize),
    show,
    reveal: reveal?.workspace === workspace ? reveal : undefined,
    highlight: highlight?.workspace === workspace ? highlight.key : undefined,
  };
};
