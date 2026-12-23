import type { AnswerQuote, WikiPageQuote } from "../../chat/quote.ts";
import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { ChatDto } from "../../router.ts";
import type { GraphPreviewTarget } from "../components/graph-preview.tsx";
import type { SendSettings } from "./chat-transport.ts";
import {
  readColumnMemory,
  useColumnMemoryVersions,
  writeColumnMemory,
} from "./column-memory.ts";
import {
  type ColumnNode,
  type ColumnTree,
  MAIN_COLUMN,
  type PathGraphNode,
  pathGraph,
} from "./columns.ts";
import {
  buildConversationGraph,
  type ConversationGraphColumn,
} from "./conversation-graph.ts";
import { branchLabel, type ChatGroup } from "./groups.ts";

type SideDraft = {
  parentId: string;
  messageId: string;
  quote: AnswerQuote | WikiPageQuote;
  settings: SendSettings;
  quoteBatch?: true;
};
export type BranchRequest = { kind: "branch"; id: string; draft?: SideDraft };
export type WikiRequest = {
  kind: "wiki";
  taskId: string;
  environmentWiki?: boolean | undefined;
  originChatId?: string | undefined;
  pageId: string;
  chatId?: string | undefined;
  title?: string | undefined;
  quote?: WikiPageQuote | undefined;
};
export type WorkspaceColumn =
  | { kind: "branch"; request: BranchRequest; openedFromChatId: string }
  | { kind: "wiki"; request: WikiRequest; openedFromChatId: string }
  | {
      kind: "page";
      taskId: string | null;
      pageId: string;
      returnFocus: HTMLElement | null;
      openedFromChatId: string;
    };

export const threadWorkspace = (groupId: string) => `thread:${groupId}`;
type Titles = Readonly<Record<string, string | undefined>>;
type Quotes = Readonly<Record<string, WikiPageQuote | undefined>>;
type Labels = {
  chats: readonly ChatDto[];
  pageTitles: Titles;
  questions: Titles;
  sideChats?: Titles;
};

export const columnLabel = (
  node: ColumnNode<WorkspaceColumn>,
  labels: Labels,
): string => {
  const { chats, pageTitles, questions, sideChats } = labels;
  switch (node.kind) {
    case "page":
      return `ノート「${pageTitles[node.pageId] ?? "…"}」`;
    case "wiki": {
      const id =
        sideChats?.[node.key] ?? node.conversationId ?? node.request.chatId;
      const question = id && questions[id];
      return question
        ? `会話「${question}」`
        : `ノート「${node.request.title ?? "…"}」についての質問`;
    }
    case "branch": {
      const chatId =
        sideChats?.[node.key] ?? node.conversationId ?? node.request.id;
      const chat = chats.find((branch) => branch.id === chatId);
      return chat !== undefined
        ? `会話「${branchLabel(chat)}」`
        : node.request.draft === undefined
          ? "サイドチャット"
          : `「${node.request.draft.quote.text.slice(0, 20)}」についての質問`;
    }
  }
};

export type ThreadColumnEntry = {
  node: ColumnNode<WorkspaceColumn>;
  groupId: string;
  column: ConversationGraphColumn;
  preview: GraphPreviewTarget;
};

/** 描画中の木と同じタブに保存した木を、同じラベル/会話ID/プレビューの規則で変換する。 */
export const threadPathColumns = ({
  groupId,
  fullGraph,
  closed,
  labels,
  wikiQuotes,
  detached,
}: {
  groupId: string;
  fullGraph: readonly PathGraphNode<WorkspaceColumn>[];
  closed: readonly ColumnNode<WorkspaceColumn>[];
  labels: Labels;
  wikiQuotes: Quotes;
  detached?: ReadonlySet<string> | undefined;
}): ThreadColumnEntry[] =>
  [
    ...fullGraph.map((item) => ({ ...item, closed: false })),
    ...closed.map((node) => ({ node, onPath: false, closed: true })),
  ].map(({ node, onPath, closed }) => {
    const label = columnLabel(node, labels);
    const persistedId =
      labels.sideChats?.[node.key] ??
      node.conversationId ??
      (node.kind === "wiki"
        ? node.request.chatId
        : node.kind === "branch" && node.request.draft === undefined
          ? node.request.id
          : undefined);
    const preview: GraphPreviewTarget =
      node.kind === "page"
        ? { kind: "wiki", key: node.key, label, pageId: node.pageId }
        : {
            kind: "side-chat",
            key: node.key,
            label,
            chatId: persistedId,
            draftQuote:
              node.kind === "branch"
                ? node.request.draft?.quote
                : (wikiQuotes[node.key] ?? node.request.quote),
            ...(node.kind === "wiki"
              ? { draftNoteTitle: node.request.title }
              : {}),
          };
    return {
      node,
      groupId,
      preview,
      column: {
        key: node.key,
        parentKey: node.parent === MAIN_COLUMN ? undefined : node.parent,
        openedFromChatId: node.openedFromChatId,
        chatId:
          node.kind === "branch" ? (persistedId ?? node.request.id) : undefined,
        kind: node.kind === "page" ? "wiki" : "side-chat",
        closed,
        label,
        detached: detached?.has(node.key),
        onPath,
      },
    };
  });

/** グループを限定して、そのタブに既に保持されている木を読み取るだけ。 */
export const readThreadPathColumns = (
  group: ChatGroup,
): ThreadColumnEntry[] => {
  const workspace = threadWorkspace(group.groupId);
  const tree = readColumnMemory<ColumnTree<WorkspaceColumn>>(
    `${workspace}:tree`,
  );
  if (!tree) return [];
  return threadPathColumns({
    groupId: group.groupId,
    fullGraph: pathGraph(tree, { includeVisibleTransient: true }),
    closed: tree.closed ?? [],
    labels: {
      chats: group.branches,
      pageTitles: readColumnMemory<Titles>(`${workspace}:pageTitles`) ?? {},
      questions: readColumnMemory<Titles>(`${workspace}:wikiQuestions`) ?? {},
    },
    wikiQuotes: readColumnMemory<Quotes>(`${workspace}:wikiQuotes`) ?? {},
    detached: new Set(
      readColumnMemory<string[]>(`${workspace}:graphDetached`) ?? [],
    ),
  });
};

/** グラフ表示中に別ウィンドウ側で開いた経路にも追随する。 */
export const useThreadPathVersions = (groups: readonly ChatGroup[]) =>
  useColumnMemoryVersions(
    groups.flatMap((group) => {
      const workspace = threadWorkspace(group.groupId);
      return [
        "tree",
        "pageTitles",
        "wikiQuestions",
        "wikiQuotes",
        "graphDetached",
      ].map((field) => `${workspace}:${field}`);
    }),
  );

/** 他のスレッドに保存されている表示経路は、現在の表示経路と区別する。 */
export const rememberedThreadGraph = (
  group: ChatGroup,
  entries: readonly ThreadColumnEntry[],
  points: readonly GroupForkPoint[],
  options: { showForkPoints?: boolean; showArchived?: boolean } = {},
) => {
  const tree = buildConversationGraph({
    chats: group.branches,
    currentChat: group.primary,
    columns: entries.map((entry) => entry.column),
    points,
    ...options,
  });
  const remembered = (item: typeof tree.root) => ({
    ...item,
    rememberedPath: item.onPath,
    onPath: false,
  });
  return {
    ...tree,
    root: remembered(tree.root),
    items: tree.items.map(remembered),
  };
};

/** 移動先が表示されたあと、その木にだけ検索したカラムの復元/切替を行う。 */
export type ThreadPathRequest = {
  chatId: string;
  columnKey: string;
  nonce: string;
};
export const requestThreadPath = (
  groupId: string,
  chatId: string,
  columnKey: string,
) =>
  writeColumnMemory(`${threadWorkspace(groupId)}:graphNavigation`, {
    target: {
      chatId,
      columnKey,
      nonce: crypto.randomUUID(),
    } satisfies ThreadPathRequest,
  });

/** 非表示グループの閉じたノートだけを削除。残存するポップアウト側の状態にも通知する。 */
export const dismissRememberedThreadColumn = (
  groupId: string,
  columnKey: string,
) => {
  const workspace = threadWorkspace(groupId);
  const treeKey = `${workspace}:tree`;
  const tree = readColumnMemory<ColumnTree<WorkspaceColumn>>(treeKey);
  if (!tree?.closed?.some((node) => node.key === columnKey)) return;
  writeColumnMemory(treeKey, {
    ...tree,
    closed: tree.closed.filter((node) => node.key !== columnKey),
  });
  const key = `${workspace}:graphDismissed`;
  const pending = readColumnMemory<Record<string, boolean>>(key) ?? {};
  writeColumnMemory(key, { ...pending, [columnKey]: true });
};
