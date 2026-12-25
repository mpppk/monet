import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { ChatDto } from "../../router.ts";
import type { PathGraphItem } from "../components/path-graph.tsx";
import { branchLabel } from "./groups.ts";

export type Delegation = {
  sourceId: string;
  chatId: string;
  task: string;
  worker: string;
  state: string;
};

/** グラフに組み込むサイドカラムの情報（#644）。 */
export type ConversationGraphColumn = {
  key: string;
  /** 親カラムの key（メインの会話から直接開いたカラムなら undefined）。 */
  parentKey: string | undefined;
  /** このカラム経路を開いた起点の会話 ID。 */
  openedFromChatId: string;
  kind: "side-chat" | "wiki";
  chatId?: string | undefined;
  label: string;
  /** 現在表示しているサイドカラムの経路にあるか。 */
  onPath: boolean;
  closed?: boolean;
  detached?: boolean | undefined;
};

/** グラフのノードを選んだときの移動先（#644）。 */
export type ConversationGraphDestination =
  | { kind: "conversation"; chatId: string }
  | { kind: "note"; taskId: string; pageId: string; environmentWiki: boolean }
  | { kind: "fork"; chatId: string; messageId: string }
  | { kind: "column"; chatId: string; columnKey: string };

/** 会話ノードの key。 */
export const conversationNode = (chatId: string) => `conversation:${chatId}`;

const byCreatedAt = (a: ChatDto, b: ChatDto) =>
  new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
  a.id.localeCompare(b.id);

/**
 * スレッド内の会話の分岐（元の会話・分岐点・分岐先の会話）と、
 * 各会話から開いたサイドカラム（サイドチャット・Wikiノート）を 1 つの木にまとめる（#644）。
 */
export const buildConversationGraph = ({
  chats,
  currentChat,
  columns,
  points,
  showForkPoints = true,
  showArchived = false,
  detachedMain = false,
  delegations = [],
}: {
  chats: readonly ChatDto[];
  currentChat: ChatDto;
  columns: readonly ConversationGraphColumn[];
  points: readonly GroupForkPoint[];
  showForkPoints?: boolean;
  showArchived?: boolean;
  detachedMain?: boolean;
  delegations?: readonly Delegation[];
}): {
  root: PathGraphItem;
  items: PathGraphItem[];
  targets: Map<string, ConversationGraphDestination>;
  columnNodes: Map<string, string>;
} => {
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  byId.set(currentChat.id, currentChat);
  const rootChat =
    byId.get(currentChat.groupId) ??
    [...byId.values()].find((chat) => chat.parentId === null) ??
    currentChat;

  const pointsByBranch = new Map(
    points.map((point) => [point.branchId, point]),
  );

  // カラムを親ノード（親カラム key または起点会話の node key）ごとにまとめる
  const columnsByParent = new Map<string, ConversationGraphColumn[]>();
  const chatsWithColumns = new Set<string>();
  const activeOriginChats = new Set<string>();
  // 分岐の木にあるサイドチャットは会話ノードで表す。子カラムの親と現在地も同じキーに変換する。
  const columnNodes = new Map<string, string>();
  const sideByChat = new Map<string, ConversationGraphColumn>();
  const highlighted = new Set<string>();
  for (const column of columns) {
    const id = column.chatId;
    if (column.kind !== "side-chat" || !id || !byId.has(id)) continue;
    columnNodes.set(column.key, conversationNode(id));
    if (
      column.closed &&
      (id === currentChat.id ||
        (!showArchived && byId.get(id)?.branchArchivedAt !== null) ||
        sideByChat.has(id))
    )
      continue;
    chatsWithColumns.add(id);
    if (column.onPath || !sideByChat.has(id)) sideByChat.set(id, column);
    if (!column.onPath) continue;
    let cursor = byId.get(id);
    while (cursor && !highlighted.has(cursor.id)) {
      highlighted.add(cursor.id);
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
    }
  }
  const openKeys = new Set(
    columns.filter((column) => !column.closed).map((column) => column.key),
  );
  for (const column of columns) {
    const ownerId = byId.has(column.openedFromChatId)
      ? column.openedFromChatId
      : currentChat.id;
    chatsWithColumns.add(ownerId);
    if (column.onPath && column.parentKey === undefined) {
      activeOriginChats.add(ownerId);
    }
    if (columnNodes.has(column.key)) continue;
    const parent =
      column.parentKey === undefined || !openKeys.has(column.parentKey)
        ? conversationNode(ownerId)
        : (columnNodes.get(column.parentKey) ?? column.parentKey);
    const list = columnsByParent.get(parent);
    if (list === undefined) columnsByParent.set(parent, [column]);
    else list.push(column);
  }

  // 表示する会話を決める（非アーカイブ・現在表示中・カラム起点、およびそれらの祖先。
  // showArchived が true のときはアーカイブ済みの分岐もすべて表示する）
  const visibleChats = new Set<string>();
  for (const chat of byId.values()) {
    if (
      !showArchived &&
      chat.branchArchivedAt !== null &&
      chat.id !== currentChat.id &&
      !chatsWithColumns.has(chat.id)
    ) {
      continue;
    }
    for (
      let cursor: ChatDto | undefined = chat;
      cursor !== undefined && !visibleChats.has(cursor.id);
    ) {
      visibleChats.add(cursor.id);
      cursor = cursor.parentId === null ? undefined : byId.get(cursor.parentId);
    }
  }
  visibleChats.add(rootChat.id);

  const sortedChats = [...byId.values()]
    .filter((chat) => visibleChats.has(chat.id))
    .sort(byCreatedAt);

  const childrenByParent = new Map<string, ChatDto[]>();
  for (const chat of sortedChats) {
    if (chat.parentId === null || chat.id === rootChat.id) continue;
    const list = childrenByParent.get(chat.parentId);
    if (list === undefined) childrenByParent.set(chat.parentId, [chat]);
    else list.push(chat);
  }

  const items: PathGraphItem[] = [];
  const targets = new Map<string, ConversationGraphDestination>();
  const visitedColumns = new Set<string>();

  const visitColumns = (parentKey: string, depth: number) => {
    for (const column of columnsByParent.get(parentKey) ?? []) {
      if (visitedColumns.has(column.key)) continue;
      visitedColumns.add(column.key);
      items.push({
        key: column.key,
        parentKey,
        depth,
        kind: column.kind,
        label: column.label,
        ...(column.detached ? { detached: true } : {}),
        onPath: column.onPath,
        closed: column.closed,
        branchEdge: false,
      });
      targets.set(column.key, {
        kind: "column",
        chatId: byId.has(column.openedFromChatId)
          ? column.openedFromChatId
          : currentChat.id,
        columnKey: column.key,
      });
      visitColumns(column.key, depth + 1);
    }
  };

  const visitedChats = new Set<string>();
  const visitChat = (
    chat: ChatDto,
    parentKey: string | undefined,
    depth: number,
  ): PathGraphItem => {
    const key = conversationNode(chat.id);
    const isRoot = parentKey === undefined;
    const label = isRoot
      ? chat.title && chat.title !== "新しいスレッド"
        ? chat.title
        : branchLabel(chat)
      : branchLabel(chat);
    const side = sideByChat.get(chat.id);
    const node: PathGraphItem = {
      key,
      parentKey,
      depth,
      kind: side ? "side-chat" : isRoot ? "root" : "branch",
      label: side?.label ?? label,
      onPath: activeOriginChats.has(chat.id) || highlighted.has(chat.id),
      branchEdge: !isRoot && !highlighted.has(chat.id),
      archiveTarget: {
        id: chat.id,
        kind: chat.parentId === null ? "thread" : "branch",
      },
      archived: isRoot
        ? chat.archivedAt !== null || chat.branchArchivedAt !== null
        : chat.branchArchivedAt !== null,
      closed:
        side?.closed &&
        !highlighted.has(chat.id) &&
        !activeOriginChats.has(chat.id),
    };
    visitedChats.add(chat.id);
    targets.set(
      key,
      side
        ? {
            kind: "column",
            chatId: byId.has(side.openedFromChatId)
              ? side.openedFromChatId
              : currentChat.id,
            columnKey: side.key,
          }
        : { kind: "conversation", chatId: chat.id },
    );
    if (!isRoot) items.push(node);

    // この会話から開いたサイドカラムの経路
    visitColumns(key, depth + 1);

    // この会話の分岐点ごとに子会話をまとめる
    const directChildren = (childrenByParent.get(chat.id) ?? []).filter(
      (child) => !visitedChats.has(child.id),
    );
    const forkGroups = new Map<
      string,
      {
        forkKey: string;
        messageId: string | null;
        seq: number | null;
        label: string;
        branches: ChatDto[];
      }
    >();
    for (const branch of directChildren) {
      const point = pointsByBranch.get(branch.id);
      const messageId =
        point !== undefined ? point.messageId : branch.forkMessageId;
      const groupId = messageId ?? branch.forkMessageId ?? branch.id;
      const existing = forkGroups.get(groupId);
      if (existing === undefined) {
        forkGroups.set(groupId, {
          forkKey: `fork:${chat.id}:${groupId}`,
          messageId: messageId ?? null,
          seq: point?.seq ?? null,
          label: !point?.messageId
            ? "分岐元の回答"
            : point.answer && point.turnNumber
              ? `${point.turnNumber} 番目の回答「${point.answer}」`
              : point.question
                ? `「${point.question}」`
                : "分岐元の回答",
          branches: [branch],
        });
      } else {
        existing.branches.push(branch);
        if (existing.messageId === null && messageId != null) {
          existing.messageId = messageId;
        }
        if (existing.seq === null && point?.seq != null) {
          existing.seq = point.seq;
        }
      }
    }

    // 分岐点は親会話内のメッセージ順（seq 昇順）、不明なものは最初の分岐の作成順
    const orderedForks = [...forkGroups.values()].sort((a, b) => {
      if (a.seq !== null && b.seq !== null && a.seq !== b.seq) {
        return a.seq - b.seq;
      }
      if (a.seq !== null && b.seq === null) return -1;
      if (a.seq === null && b.seq !== null) return 1;
      const firstA = a.branches[0];
      const firstB = b.branches[0];
      return firstA !== undefined && firstB !== undefined
        ? byCreatedAt(firstA, firstB)
        : 0;
    });

    for (const fork of orderedForks) {
      const pending = fork.branches.filter(
        (branch) => !visitedChats.has(branch.id),
      );
      if (pending.length === 0) continue;
      if (showForkPoints) {
        const active = pending.some((child) => highlighted.has(child.id));
        // 分岐点は分岐元の会話と同じ列に置き、分岐先の会話を 1 列右に置く。
        items.push({
          key: fork.forkKey,
          parentKey: key,
          depth,
          kind: "fork",
          label: fork.label,
          onPath: active,
          branchEdge: !active,
          disabled: fork.messageId === null,
        });
        if (fork.messageId !== null) {
          targets.set(fork.forkKey, {
            kind: "fork",
            chatId: chat.id,
            messageId: fork.messageId,
          });
        }
      }
      for (const branch of pending) {
        visitChat(branch, showForkPoints ? fork.forkKey : key, depth + 1);
      }
    }
    // 委任先は別のスレッド。分岐の探索や履歴の継承には含めない。
    if (chat.id === currentChat.id) {
      const workers = new Map<string, Delegation[]>();
      for (const job of delegations) {
        if (job.sourceId !== chat.id) continue;
        const group = workers.get(job.chatId) ?? [];
        group.push(job);
        workers.set(job.chatId, group);
      }
      for (const [chatId, group] of workers) {
        const latest = group[0];
        if (!latest) continue;
        const workerKey = `delegation:${chatId}`;
        const count = group.length > 1 ? `・${group.length}件` : "";
        items.push({
          key: workerKey,
          parentKey: key,
          depth: depth + 1,
          kind: "delegation",
          onPath: false,
          label: `${latest.state}${count}　${latest.task} / ${latest.worker}`,
        });
        targets.set(workerKey, { kind: "conversation", chatId });
      }
    }
    return node;
  };

  const root = visitChat(rootChat, undefined, 0);
  if (detachedMain) {
    const item = items.find(
      (item) => item.key === conversationNode(currentChat.id),
    );
    if (item !== undefined) item.detached = true;
    if (root.key === conversationNode(currentChat.id)) root.detached = true;
  }
  return { root, items, targets, columnNodes };
};
