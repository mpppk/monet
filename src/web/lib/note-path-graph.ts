import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { PathGraphItem } from "../components/path-graph.tsx";
import { MAIN_COLUMN } from "./columns.ts";
import {
  type ConversationGraphDestination,
  conversationNode,
} from "./conversation-graph.ts";
import type { ChatGroup } from "./groups.ts";
import {
  attachNoteQuestionRoots,
  type QuestionOrigin,
} from "./note-question-roots.ts";
import {
  rememberedThreadGraph,
  type ThreadColumnEntry,
} from "./thread-path-columns.ts";

/** ノートのカラム経路と、そこに属する会話 ID（表示済みの会話ノードとの重複を防ぐ）。 */
export type NoteGraphColumn = {
  key: string;
  parent: string;
  kind: "wiki" | "side-chat";
  label: string;
  pageId: string;
  chatId?: string | undefined;
  rootChatId?: string | undefined;
  onPath: boolean;
  closed?: boolean | undefined;
  detached?: boolean | undefined;
};

/** ノートを根とするカラムの木、所属タスクの会話の木を同じグラフへまとめる。 */
export const buildNotePathGraph = ({
  page,
  groups,
  columns,
  points,
  rememberedColumns,
  detachedMain,
  questionOrigins = new Map(),
}: {
  page: { id: string; title: string };
  groups: readonly ChatGroup[];
  columns: readonly NoteGraphColumn[];
  points: readonly GroupForkPoint[];
  rememberedColumns?: ReadonlyMap<string, readonly ThreadColumnEntry[]>;
  detachedMain?: boolean | undefined;
  questionOrigins?: ReadonlyMap<string, QuestionOrigin>;
}) => {
  const root: PathGraphItem = {
    key: `note:${page.id}`,
    kind: "wiki",
    parentKey: undefined,
    depth: 0,
    onPath: true,
    label: page.title,
    detached: detachedMain,
  };
  const openKeys = new Set(
    columns.filter((column) => !column.closed).map((column) => column.key),
  );
  const columnByChat = new Map<string, string>();
  const targets = new Map<string, ConversationGraphDestination>();
  const children = new Map<
    string | undefined,
    { item: PathGraphItem; increment: number }[]
  >();
  const add = (item: PathGraphItem, increment: number) => {
    const list = children.get(item.parentKey) ?? [];
    list.push({ item, increment });
    children.set(item.parentKey, list);
  };
  for (const column of columns) {
    const parentKey =
      column.parent === MAIN_COLUMN || !openKeys.has(column.parent)
        ? root.key
        : column.parent;
    add(
      {
        key: column.key,
        parentKey,
        kind: column.kind,
        label: column.label,
        depth: 0,
        onPath: column.onPath,
        closed: column.closed,
        detached: column.detached,
        branchEdge: false,
      },
      1,
    );
    // 同じ会話をカラムとスレッドの木で二重に出さない。表示中の経路を優先する。
    if (column.kind === "side-chat") {
      for (const id of [column.chatId, column.rootChatId]) {
        if (id === undefined) continue;
        const key = conversationNode(id);
        if (column.onPath || !columnByChat.has(key))
          columnByChat.set(key, column.key);
      }
    }
  }
  for (const group of groups) {
    if (group.primary.archivedAt !== null) continue;
    const tree = rememberedThreadGraph(
      group,
      rememberedColumns?.get(group.groupId) ?? [],
      points,
    );
    const rows = [tree.root, ...tree.items];
    const byKey = new Map(rows.map((item) => [item.key, item]));
    // すべての子がカラムに移った分岐点は不要。ほかの分岐は引き続き表示する。
    const emptyForks = new Set(
      rows
        .filter(
          (item) =>
            item.kind === "fork" &&
            !rows.some(
              (child) =>
                child.parentKey === item.key && !columnByChat.has(child.key),
            ),
        )
        .map((item) => item.key),
    );
    for (const item of rows) {
      if (columnByChat.has(item.key) || emptyForks.has(item.key)) continue;
      const parent =
        item.parentKey === undefined ? undefined : byKey.get(item.parentKey);
      const parentKey =
        item.parentKey === undefined
          ? undefined
          : (columnByChat.get(item.parentKey) ?? item.parentKey);
      add(
        { ...item, parentKey },
        parent === undefined ? item.depth : item.depth - parent.depth,
      );
      const destination = tree.targets.get(item.key);
      if (destination !== undefined) targets.set(item.key, destination);
    }
  }
  const items: PathGraphItem[] = [];
  const visited = new Set([root.key]);
  const walk = (parent: string | undefined, depth: number) => {
    for (const { item, increment } of children.get(parent) ?? []) {
      if (visited.has(item.key)) continue;
      visited.add(item.key);
      const next = { ...item, depth: depth + increment };
      items.push(next);
      walk(next.key, next.depth);
    }
  };
  walk(root.key, 0);
  walk(undefined, 0);
  return attachNoteQuestionRoots({
    root,
    items,
    targets,
    origins: questionOrigins,
    currentNote: page,
  });
};
