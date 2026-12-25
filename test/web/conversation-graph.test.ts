import { describe, expect, test } from "bun:test";
import type { GroupForkPoint } from "../../src/db/chat-repository.ts";
import type { ChatDto } from "../../src/router.ts";
import { MAIN_COLUMN } from "../../src/web/lib/columns.ts";
import {
  buildConversationGraph,
  type ConversationGraphColumn,
  conversationNode,
} from "../../src/web/lib/conversation-graph.ts";
import { groupChats } from "../../src/web/lib/groups.ts";
import { buildNotePathGraph } from "../../src/web/lib/note-path-graph.ts";

const makeChat = (id: string, overrides: Partial<ChatDto> = {}): ChatDto => ({
  id,
  groupId: "root",
  parentId: null,
  forkMessageId: null,
  inheritedCount: 0,
  branchTitle: "",
  lastSelectedAt: null,
  branchArchivedAt: null,
  archivedAt: null,
  taskId: null,
  environmentId: null,
  wikiPageId: null,
  title: "認証の設計",
  agent: "claude-code",
  model: "default",
  effort: null,
  fastMode: false,
  cwd: "/tmp",
  status: "idle",
  createdAt: new Date("2026-01-01T00:00:00Z"),
  updatedAt: new Date("2026-01-01T00:00:00Z"),
  managesTaskId: null,
  additionalDirectories: [],
  autoCompact: false,
  lastCompactedMessageId: null,
  hasSession: true,
  ...overrides,
});

describe("buildConversationGraph（#644）", () => {
  test("元の会話・分岐点・入れ子の分岐・各会話のサイドカラムを 1 つの木にまとめる", () => {
    const root = makeChat("root", {
      createdAt: new Date("2026-01-01T00:00:00Z"),
    });
    const branchA = makeChat("branch-a", {
      parentId: "root",
      forkMessageId: "a1",
      branchTitle: "分岐A",
      createdAt: new Date("2026-01-01T00:01:00Z"),
    });
    const branchAChild = makeChat("branch-a-child", {
      parentId: "branch-a",
      forkMessageId: "a2",
      branchTitle: "分岐Aの子",
      createdAt: new Date("2026-01-01T00:02:00Z"),
    });
    const branchB = makeChat("branch-b", {
      parentId: "root",
      forkMessageId: "a0",
      branchTitle: "早いターンの分岐B",
      createdAt: new Date("2026-01-01T00:03:00Z"),
    });

    const columns: ConversationGraphColumn[] = [
      {
        key: "col-side-1",
        chatId: "outside",
        parentKey: undefined,
        openedFromChatId: "root",
        kind: "side-chat",
        label: "会話「補足質問」",
        onPath: false,
      },
      {
        key: "col-wiki-1",
        parentKey: "col-side-1",
        openedFromChatId: "root",
        kind: "wiki",
        label: "ノート「認可」",
        onPath: false,
      },
      {
        key: "col-wiki-2",
        parentKey: undefined,
        openedFromChatId: "branch-a",
        kind: "wiki",
        label: "ノート「ロール」",
        onPath: true,
      },
    ];

    const points: GroupForkPoint[] = [
      {
        branchId: "branch-a",
        parentId: "root",
        messageId: "a1",
        seq: 3,
        question: "2つ目の質問",
        answer: "",
        turnNumber: 2,
      },
      {
        branchId: "branch-a-child",
        parentId: "branch-a",
        messageId: "a2",
        seq: 5,
        question: "分岐Aでの質問",
      },
      {
        branchId: "branch-b",
        parentId: "root",
        messageId: "a0",
        seq: 1,
        question: "1つ目の質問",
      },
    ];

    const graph = buildConversationGraph({
      chats: [root, branchA, branchAChild, branchB],
      currentChat: branchA,
      columns,
      points,
    });

    expect(graph.root).toMatchObject({
      key: conversationNode("root"),
      kind: "root",
      label: "認証の設計",
      depth: 0,
      onPath: false,
      branchEdge: false,
    });

    // 分岐点は分岐元と同じ列に seq 順で並び、分岐先は 1 列右に置く。
    expect(
      graph.items.map((item) => ({
        key: item.key,
        parentKey: item.parentKey,
        depth: item.depth,
        kind: item.kind,
        label: item.label,
        onPath: item.onPath,
        branchEdge: item.branchEdge,
      })),
    ).toEqual([
      {
        key: "col-side-1",
        parentKey: "conversation:root",
        depth: 1,
        kind: "side-chat",
        label: "会話「補足質問」",
        onPath: false,
        branchEdge: false,
      },
      {
        key: "col-wiki-1",
        parentKey: "col-side-1",
        depth: 2,
        kind: "wiki",
        label: "ノート「認可」",
        onPath: false,
        branchEdge: false,
      },
      {
        key: "fork:root:a0",
        parentKey: "conversation:root",
        depth: 0,
        kind: "fork",
        label: "「1つ目の質問」",
        onPath: false,
        branchEdge: true,
      },
      {
        key: "conversation:branch-b",
        parentKey: "fork:root:a0",
        depth: 1,
        kind: "branch",
        label: "早いターンの分岐B",
        onPath: false,
        branchEdge: true,
      },
      {
        key: "fork:root:a1",
        parentKey: "conversation:root",
        depth: 0,
        kind: "fork",
        label: "「2つ目の質問」",
        onPath: false,
        branchEdge: true,
      },
      {
        key: "conversation:branch-a",
        parentKey: "fork:root:a1",
        depth: 1,
        kind: "branch",
        label: "分岐A",
        onPath: true,
        branchEdge: true,
      },
      {
        key: "col-wiki-2",
        parentKey: "conversation:branch-a",
        depth: 2,
        kind: "wiki",
        label: "ノート「ロール」",
        onPath: true,
        branchEdge: false,
      },
      {
        key: "fork:branch-a:a2",
        parentKey: "conversation:branch-a",
        depth: 1,
        kind: "fork",
        label: "「分岐Aでの質問」",
        onPath: false,
        branchEdge: true,
      },
      {
        key: "conversation:branch-a-child",
        parentKey: "fork:branch-a:a2",
        depth: 2,
        kind: "branch",
        label: "分岐Aの子",
        onPath: false,
        branchEdge: true,
      },
    ]);

    // 移動先の解決
    expect(graph.targets.get("conversation:root")).toEqual({
      kind: "conversation",
      chatId: "root",
    });
    expect(graph.targets.get("fork:root:a1")).toEqual({
      kind: "fork",
      chatId: "root",
      messageId: "a1",
    });
    expect(graph.targets.get("col-wiki-1")).toEqual({
      kind: "column",
      chatId: "root",
      columnKey: "col-wiki-1",
    });

    const sibling = makeChat("sibling", {
      parentId: root.id,
      forkMessageId: branchA.forkMessageId,
      createdAt: new Date("2026-01-01T00:04:00Z"),
    });
    const compactGraph = buildConversationGraph({
      chats: [root, branchA, branchAChild, branchB, sibling],
      currentChat: branchA,
      columns,
      points,
      showForkPoints: false,
    });
    expect(compactGraph.root).toEqual(graph.root);
    expect(
      compactGraph.items.map(({ key, parentKey }) => [key, parentKey]),
    ).toEqual([
      ["col-side-1", "conversation:root"],
      ["col-wiki-1", "col-side-1"],
      ["conversation:branch-b", "conversation:root"],
      ["conversation:branch-a", "conversation:root"],
      ["col-wiki-2", "conversation:branch-a"],
      ["conversation:branch-a-child", "conversation:branch-a"],
      ["conversation:sibling", "conversation:root"],
    ]);
    expect(compactGraph.targets.has("fork:root:a1")).toBe(false);
    expect(compactGraph.targets.get("conversation:sibling")).toEqual({
      kind: "conversation",
      chatId: sibling.id,
    });
  });

  test("アーカイブ済み分岐は通常省略し、子や現在地があるときだけ経路をつなぐため残す", () => {
    const root = makeChat("root");
    const archivedLeaf = makeChat("archived-leaf", {
      parentId: "root",
      forkMessageId: "a1",
      branchTitle: "古い分岐",
      branchArchivedAt: new Date("2026-01-02T00:00:00Z"),
    });
    const archivedParent = makeChat("archived-parent", {
      parentId: "root",
      forkMessageId: "a2",
      branchTitle: "アーカイブ親",
      branchArchivedAt: new Date("2026-01-02T00:00:00Z"),
    });
    const activeChild = makeChat("active-child", {
      parentId: "archived-parent",
      forkMessageId: "a3",
      branchTitle: "生きている子",
    });

    const graph = buildConversationGraph({
      chats: [root, archivedLeaf, archivedParent, activeChild],
      currentChat: root,
      columns: [],
      points: [
        {
          branchId: "archived-parent",
          parentId: "root",
          messageId: null,
          seq: null,
          question: "消えた回答の質問",
        },
      ],
    });

    const keys = graph.items.map((item) => item.key);
    expect(keys).not.toContain("conversation:archived-leaf");
    expect(keys).toContain("conversation:archived-parent");
    expect(keys).toContain("conversation:active-child");
    const parentNode = graph.items.find(
      (item) => item.key === "conversation:archived-parent",
    );
    expect(parentNode?.archived).toBe(true);
    // 分岐元の回答が消えていれば分岐点ノードは disabled で移動先なし
    const missingFork = graph.items.find((item) => item.key === "fork:root:a2");
    expect(missingFork?.disabled).toBe(true);
    expect(missingFork?.label).toBe("分岐元の回答");
    expect(graph.targets.has("fork:root:a2")).toBe(false);

    // showArchived が true なら末端のアーカイブ済み分岐も表示する
    const withArchived = buildConversationGraph({
      chats: [root, archivedLeaf, archivedParent, activeChild],
      currentChat: root,
      columns: [],
      points: [],
      showArchived: true,
    });
    const archivedLeafNode = withArchived.items.find(
      (item) => item.key === "conversation:archived-leaf",
    );
    expect(archivedLeafNode).toBeDefined();
    expect(archivedLeafNode?.archived).toBe(true);
  });

  test("アーカイブ済みスレッドはルートノードにアーカイブ済みを付け、分岐は分岐単位のアーカイブだけ示す", () => {
    const archivedAt = new Date("2026-01-03T00:00:00Z");
    const root = makeChat("root", { archivedAt });
    const branch = makeChat("branch", {
      parentId: "root",
      forkMessageId: "a1",
      branchTitle: "通常の分岐",
      archivedAt,
    });
    const archivedBranch = makeChat("archived-branch", {
      parentId: "root",
      forkMessageId: "a2",
      branchTitle: "アーカイブ済みの分岐",
      archivedAt,
      branchArchivedAt: new Date("2026-01-04T00:00:00Z"),
    });

    const graph = buildConversationGraph({
      chats: [root, branch, archivedBranch],
      currentChat: root,
      columns: [],
      points: [],
      showArchived: true,
    });

    expect(graph.root.archived).toBe(true);
    expect(
      graph.items.find((item) => item.key === "conversation:branch")?.archived,
    ).toBe(false);
    expect(
      graph.items.find((item) => item.key === "conversation:archived-branch")
        ?.archived,
    ).toBe(true);
  });
});

test("サイドチャットを分岐先にまとめ、現在地と子ノートの移動先を引き継ぐ", () => {
  const root = makeChat("root");
  const side = makeChat("side", {
    parentId: root.id,
    branchTitle: "補足",
    forkMessageId: "answer",
  });
  for (const showForkPoints of [true, false]) {
    const graph = buildConversationGraph({
      chats: [root, side],
      currentChat: root,
      showForkPoints,
      points: [
        {
          branchId: "side",
          parentId: "root",
          seq: 1,
          question: "認証の設計",
          answer: "認証には",
          turnNumber: 1,
          messageId: "answer",
        },
      ],
      columns: [
        {
          key: "column",
          kind: "side-chat",
          label: "会話「補足」",
          chatId: "side",
          parentKey: undefined,
          openedFromChatId: "root",
          onPath: true,
        },
        {
          key: "note",
          kind: "wiki",
          label: "ノート",
          openedFromChatId: "root",
          parentKey: "column",
          onPath: true,
        },
      ],
    });
    expect(graph.columnNodes.get("column")).toBe(conversationNode("side"));
    expect(graph.items.map((item) => item.key)).toEqual([
      ...(showForkPoints ? ["fork:root:answer"] : []),
      conversationNode("side"),
      "note",
    ]);
    expect(graph.items.every((item) => item.onPath)).toBe(true);
    expect(graph.items.at(-2)?.kind).toBe("side-chat");
    expect(graph.items.at(-1)?.parentKey).toBe(conversationNode("side"));
    expect(graph.targets.get("note")).toEqual({
      kind: "column",
      chatId: "root",
      columnKey: "note",
    });
    expect(graph.targets.get(conversationNode("side"))).toEqual({
      kind: "column",
      chatId: "root",
      columnKey: "column",
    });
    if (showForkPoints)
      expect(graph.items[0]?.label).toBe("1 番目の回答「認証には」");
  }
});

test("閉じた分岐は会話ノードに統合し、親が閉じたノートは起点の会話につなぐ（#806）", () => {
  const root = makeChat("root");
  const branch = makeChat("a", { parentId: "root", forkMessageId: "m" });
  const graph = buildConversationGraph({
    chats: [root, branch],
    currentChat: root,
    points: [],
    columns: [
      {
        key: "side",
        kind: "side-chat",
        chatId: "a",
        openedFromChatId: "root",
        parentKey: undefined,
        label: "質問",
        closed: true,
        onPath: false,
      },
      {
        key: "page",
        kind: "wiki",
        openedFromChatId: "a",
        parentKey: "removed",
        label: "資料",
        closed: true,
        onPath: false,
      },
    ],
  });
  expect(
    graph.items.filter((item) => item.closed).map((item) => item.key),
  ).toEqual([conversationNode("a"), "page"]);
  expect(graph.targets.get(conversationNode("a"))).toEqual({
    kind: "column",
    chatId: "root",
    columnKey: "side",
  });
  expect(graph.items.find((item) => item.key === "page")?.parentKey).toBe(
    conversationNode("a"),
  );
});

test("同じ分岐点の会話は選択や取得順が変わっても同じ順に並ぶ（#975）", () => {
  const root = makeChat("root");
  const branches = ["A", "B", "C"].map((id) =>
    makeChat(id, { parentId: "root", branchTitle: id, forkMessageId: "m" }),
  );
  for (const currentChat of [...branches].reverse()) {
    const graph = buildConversationGraph({
      currentChat,
      chats: [root, currentChat, ...branches.filter((c) => c !== currentChat)],
      points: [],
      columns: [],
    });
    expect(
      graph.items
        .filter((item) => item.kind === "branch")
        .map((item) => item.label),
    ).toEqual(["A", "B", "C"]);
  }
});

test("ノート起点の開いた経路・閉じたノート・会話分岐を重複なく構成する（#1061）", () => {
  const side = makeChat("side", { groupId: "side" });
  const branch = makeChat("branch", {
    groupId: "side",
    parentId: "side",
    forkMessageId: "m1",
  });
  const other = makeChat("other", { groupId: "other" });
  const graph = buildNotePathGraph({
    page: { id: "a", title: "A" },
    groups: groupChats([side, branch, other]),
    points: [],
    columns: [
      {
        key: "b",
        parent: MAIN_COLUMN,
        kind: "wiki",
        label: "B",
        pageId: "b",
        onPath: true,
      },
      {
        key: "c",
        parent: "b",
        kind: "wiki",
        label: "C",
        pageId: "c",
        onPath: false,
        closed: true,
      },
      {
        key: "s",
        parent: "b",
        kind: "side-chat",
        label: "Side",
        pageId: "b",
        chatId: "side",
        rootChatId: "side",
        onPath: true,
      },
      {
        key: "d",
        parent: "s",
        kind: "wiki",
        label: "D",
        pageId: "d",
        onPath: true,
        detached: true,
      },
      {
        key: "e",
        parent: "missing",
        kind: "wiki",
        label: "E",
        pageId: "e",
        onPath: false,
        closed: true,
      },
    ],
  });
  const item = (key: string) => graph.items.find((row) => row.key === key);
  expect(graph.root.key).toBe("note:a");
  expect(item("b")).toMatchObject({
    parentKey: graph.root.key,
    depth: 1,
    onPath: true,
  });
  expect(item("c")).toMatchObject({
    parentKey: "b",
    depth: 2,
    closed: true,
    onPath: false,
  });
  expect(item("s")).toMatchObject({
    parentKey: "b",
    depth: 2,
    kind: "side-chat",
  });
  expect(item("d")).toMatchObject({ parentKey: "s", depth: 3, detached: true });
  expect(item("e")).toMatchObject({
    parentKey: graph.root.key,
    depth: 1,
    closed: true,
  });
  expect(item(conversationNode("side"))).toBeUndefined();
  expect(item(conversationNode("branch"))).toBeDefined();
  expect(graph.targets.get(conversationNode("branch"))).toMatchObject({
    chatId: "branch",
  });
  expect(item(conversationNode("other"))).toMatchObject({
    parentKey: undefined,
    depth: 0,
  });
});

test("同じ担当への委任をまとめ、分岐や別の委任元と混ぜない（#1142）", () => {
  const root = makeChat("root");
  const job = {
    sourceId: "root",
    chatId: "worker",
    state: "回答終了",
    task: "認証",
    worker: "調査",
  };
  const { items, targets } = buildConversationGraph({
    chats: [root],
    currentChat: root,
    columns: [],
    points: [],
    delegations: [
      job,
      { ...job, state: "生成中" },
      { ...job, sourceId: "other" },
    ],
  });
  expect(items).toEqual([
    {
      key: "delegation:worker",
      kind: "delegation",
      depth: 1,
      parentKey: conversationNode("root"),
      onPath: false,
      label: "回答終了・2件　認証 / 調査",
    },
  ]);
  expect(targets.get("delegation:worker")).toEqual({
    kind: "conversation",
    chatId: "worker",
  });
  expect(targets.has(conversationNode("worker"))).toBe(false);
});
