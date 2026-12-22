import { expect, test } from "bun:test";
import type { ChatDto } from "../../src/router.ts";
import {
  readColumnMemory,
  writeColumnMemory,
} from "../../src/web/lib/column-memory.ts";
import {
  type ColumnTree,
  closeColumn,
  emptyTree,
  MAIN_COLUMN,
  openColumn,
  recentColumns,
} from "../../src/web/lib/columns.ts";
import type { ChatGroup } from "../../src/web/lib/groups.ts";
import { buildNotePathGraph } from "../../src/web/lib/note-path-graph.ts";
import {
  dismissRememberedThreadColumn,
  readThreadPathColumns,
  rememberedThreadGraph,
  requestThreadPath,
  threadWorkspace,
  type WorkspaceColumn,
} from "../../src/web/lib/thread-path-columns.ts";

const group = (id: string, taskId: string): ChatGroup => {
  const chat = {
    id,
    groupId: id,
    parentId: null,
    title: id,
    taskId,
    archivedAt: null,
    branchArchivedAt: null,
    createdAt: new Date(),
    status: "idle",
  } as ChatDto;
  return { groupId: id, primary: chat, branches: [chat], status: "idle" };
};

test("同じスレッドに保存された親子・下書き・閉じたノートの情報だけを読み取る", () => {
  const a = group("test-1063-a", "one");
  const b = group("test-1063-b", "one");
  const other = group("test-1063-other", "two");
  const workspace = threadWorkspace(a.groupId);
  const open = (
    tree: ColumnTree<WorkspaceColumn>,
    key: string,
    parent: string,
  ) =>
    openColumn(tree, {
      key,
      identities: [`page:${key}`],
      from: parent,
      value: {
        kind: "page",
        taskId: "one",
        pageId: key,
        returnFocus: null,
        openedFromChatId: a.groupId,
      },
    }).tree;
  let tree = open(emptyTree<WorkspaceColumn>(), "note1", MAIN_COLUMN);
  tree = open(tree, "note2", "note1");
  const closed = closeColumn(tree, "note2");
  tree = { ...closed, closed: recentColumns(tree, closed) };
  tree = openColumn(tree, {
    key: "draft",
    identities: ["chat:draft"],
    from: "note1",
    value: {
      kind: "branch",
      openedFromChatId: a.groupId,
      request: {
        kind: "branch",
        id: "draft",
        draft: {
          parentId: a.groupId,
          messageId: "message",
          quote: {
            text: "引用",
            sourceChatId: a.groupId,
            sourceMessageId: "message",
          } as import("../../src/chat/quote.ts").AnswerQuote,
          settings: {},
        },
      },
    },
  }).tree;
  writeColumnMemory(`${workspace}:tree`, tree);
  writeColumnMemory(`${workspace}:pageTitles`, {
    note1: "ノート1",
    note2: "ノート2",
  });
  const entries = readThreadPathColumns(a);
  expect(entries.map((entry) => entry.column.key)).toEqual([
    "note1",
    "draft",
    "note2",
  ]);
  expect(
    entries.find((entry) => entry.node.key === "draft")?.preview,
  ).toMatchObject({
    kind: "side-chat",
    draftQuote: { text: "引用" },
    chatId: undefined,
  });
  const graph = rememberedThreadGraph(a, entries, []);
  expect(graph.items.find((item) => item.key === "note1")).toMatchObject({
    onPath: false,
    rememberedPath: true,
    parentKey: `conversation:${a.groupId}`,
  });
  expect(graph.items.find((item) => item.key === "draft")).toMatchObject({
    onPath: false,
    rememberedPath: true,
    parentKey: "note1",
  });
  expect(graph.items.find((item) => item.key === "note2")).toMatchObject({
    closed: true,
    onPath: false,
    parentKey: "note1",
  });
  expect(graph.targets.get("draft")).toEqual({
    kind: "column",
    chatId: a.groupId,
    columnKey: "draft",
  });
  const noteGraph = buildNotePathGraph({
    page: { id: "root-note", title: "起点" },
    groups: [a, b],
    points: [],
    columns: [],
    rememberedColumns: new Map([[a.groupId, entries]]),
  });
  expect(noteGraph.items.find((item) => item.key === "draft")).toMatchObject({
    parentKey: "note1",
    onPath: false,
    rememberedPath: true,
  });
  expect(noteGraph.items.find((item) => item.key === "note2")).toMatchObject({
    closed: true,
    onPath: false,
  });
  expect(noteGraph.targets.get("draft")).toEqual({
    kind: "column",
    chatId: a.groupId,
    columnKey: "draft",
  });
  expect(noteGraph.root.onPath).toBe(true);
  expect(readThreadPathColumns(b)).toEqual([]);
  expect(readThreadPathColumns(other)).toEqual([]);
  requestThreadPath(a.groupId, a.groupId, "note2");
  expect(readColumnMemory(`${workspace}:graphNavigation`)).toMatchObject({
    target: { chatId: a.groupId, columnKey: "note2" },
  });
  expect(readColumnMemory(`${workspace}:tree`)).toBe(tree);
  dismissRememberedThreadColumn(a.groupId, "note2");
  expect(readThreadPathColumns(a).map((entry) => entry.column.key)).toEqual([
    "note1",
    "draft",
  ]);
  expect(readThreadPathColumns(b)).toEqual([]);
});
