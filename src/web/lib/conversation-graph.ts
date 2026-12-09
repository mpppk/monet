import type { ChatDto } from "../../router.ts";
import type { PathGraphItem } from "../components/path-graph.tsx";
import { branchLabel } from "./groups.ts";

export type BranchGraphPoint = {
  branchId: string;
  messageId: string | null;
  question: string;
};

export type ConversationGraphColumn = {
  key: string;
  parentKey: string | undefined;
  openedFromChatId: string;
  kind: "side-chat" | "wiki";
  label: string;
  onPath: boolean;
};

type Destination =
  | { chatId: string; messageId?: string }
  | { chatId: string; columnKey: string };

export const conversationNode = (chatId: string) => `conversation:${chatId}`;

export const conversationGraph = ({
  chats,
  currentChat,
  columns,
  points,
}: {
  chats: readonly ChatDto[];
  currentChat: ChatDto;
  columns: readonly ConversationGraphColumn[];
  points: readonly BranchGraphPoint[];
}) => {
  const byId = new Map(chats.map((chat) => [chat.id, chat]));
  byId.set(currentChat.id, currentChat);
  const root =
    byId.get(currentChat.groupId) ??
    [...byId.values()].find((chat) => chat.parentId === null) ??
    currentChat;
  const targets = new Map<string, Destination>();
  const items: PathGraphItem[] = [];
  const visibleChats = new Set<string>();
  const columnsByParent = Map.groupBy(
    columns,
    (column) => column.parentKey ?? conversationNode(column.openedFromChatId),
  );
  const pointsByBranch = new Map(
    points.map((point) => [point.branchId, point]),
  );

  for (const chat of byId.values()) {
    if (
      chat.branchArchivedAt !== null &&
      chat.id !== currentChat.id &&
      !columnsByParent.has(conversationNode(chat.id))
    )
      continue;
    // アーカイブした分岐の子が表示されるなら、つながりをたどれるように親も残す。
    for (
      let node: ChatDto | undefined = chat;
      node !== undefined && !visibleChats.has(node.id);
    ) {
      visibleChats.add(node.id);
      node = node.parentId === null ? undefined : byId.get(node.parentId);
    }
  }

  const sorted = [...byId.values()]
    .filter((chat) => visibleChats.has(chat.id))
    .sort(
      (a, b) =>
        new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );
  const children = Map.groupBy(sorted, (chat) => chat.parentId);
  const visitColumns = (parentKey: string, depth: number, chatId: string) => {
    for (const column of columnsByParent.get(parentKey) ?? []) {
      items.push({
        key: column.key,
        parentKey,
        depth,
        kind: column.kind,
        label: column.label,
        onPath: column.onPath,
      });
      targets.set(column.key, { chatId, columnKey: column.key });
      visitColumns(column.key, depth + 1, chatId);
    }
  };

  const seen = new Set<string>();
  const visit = (
    chat: ChatDto,
    parentKey: string | undefined,
    depth: number,
  ): PathGraphItem => {
    const key = conversationNode(chat.id);
    const item: PathGraphItem = {
      key,
      parentKey,
      depth,
      label: branchLabel(chat),
      kind: parentKey === undefined ? "root" : "branch",
      onPath: chat.id === currentChat.id,
      branchEdge: parentKey !== undefined,
      archived: chat.branchArchivedAt !== null,
    };
    targets.set(key, { chatId: chat.id });
    seen.add(chat.id);
    if (parentKey !== undefined) items.push(item);
    visitColumns(key, depth + 1, chat.id);

    const forks = Map.groupBy(
      children.get(chat.id) ?? [],
      (branch) => branch.forkMessageId ?? branch.id,
    );
    for (const [forkId, branches] of forks) {
      const pending = branches.filter((branch) => !seen.has(branch.id));
      if (pending.length === 0) continue;
      const first = pending[0];
      const point =
        first === undefined ? undefined : pointsByBranch.get(first.id);
      const forkKey = `fork:${chat.id}:${forkId}`;
      const messageId =
        point === undefined ? first?.forkMessageId : point.messageId;
      const question = point?.question;
      items.push({
        key: forkKey,
        parentKey: key,
        depth: depth + 1,
        kind: "fork",
        label: question ? `「${question}」` : "分岐元の回答",
        onPath: false,
        branchEdge: true,
        disabled: messageId == null,
      });
      if (messageId != null)
        targets.set(forkKey, { chatId: chat.id, messageId });
      for (const branch of pending) visit(branch, forkKey, depth + 2);
    }
    return item;
  };
  return { root: visit(root, undefined, 0), items, targets };
};
