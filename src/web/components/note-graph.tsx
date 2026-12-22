import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { WikiPageQuote } from "../../chat/quote.ts";
import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { WikiPageDto } from "../../router.ts";
import type { ChatGroup } from "../lib/groups.ts";
import {
  buildNotePathGraph,
  type NoteGraphColumn,
} from "../lib/note-path-graph.ts";
import { useNoteQuestionOrigins } from "../lib/note-question-roots.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  dismissRememberedThreadColumn,
  readThreadPathColumns,
  requestThreadPath,
  useThreadPathVersions,
} from "../lib/thread-path-columns.ts";
import {
  GraphPreviewOverlay,
  type GraphPreviewTarget,
} from "./graph-preview.tsx";
import { PathGraph } from "./path-graph.tsx";

/** ノートを表示したまま、現在のカラム経路と所属タスクの会話を左ペインでたどる。 */
export const NoteGraph = ({
  page,
  groups,
  api,
  onOpen,
  onOpenNote,
  refreshSignal,
  columns,
  current,
  detachedMain,
  quotes,
  previewSlot,
  onSelectColumn,
  onSelectMain,
  onDismissNote,
}: {
  page: WikiPageDto;
  groups: readonly ChatGroup[];
  api: ApiClient;
  onOpen: (chatId: string, messageId?: string) => void;
  onOpenNote: (id: string, environmentWiki: boolean) => void;
  refreshSignal: unknown;
  columns: readonly NoteGraphColumn[];
  current: string;
  detachedMain?: boolean | undefined;
  quotes: Readonly<Record<string, WikiPageQuote | undefined>>;
  previewSlot: HTMLElement | null;
  onSelectColumn: (key: string) => void;
  onSelectMain: () => void;
  onDismissNote: (key: string) => void;
}) => {
  const [points, setPoints] = useState<GroupForkPoint[]>([]);
  useEffect(() => {
    let active = true;
    void Promise.all(
      groups
        .filter((group) => group.branches.length > 1)
        .map((group) =>
          api.chats.groupForkPoints({ id: group.primary.id }).catch(() => []),
        ),
    ).then((results) => {
      if (active) setPoints(results.flat());
    });
    return () => {
      active = false;
    };
  }, [groups, api]);
  useThreadPathVersions(groups);
  const rememberedColumns = new Map(
    groups.map((group) => [group.groupId, readThreadPathColumns(group)]),
  );
  const rememberedByKey = new Map(
    [...rememberedColumns.values()]
      .flat()
      .map((entry) => [entry.node.key, entry]),
  );
  const questionOrigins = useNoteQuestionOrigins(
    api,
    groups,
    true,
    refreshSignal,
  );
  const graph = buildNotePathGraph({
    page,
    groups,
    columns,
    points,
    rememberedColumns,
    detachedMain,
    questionOrigins,
  });
  const columnByKey = new Map(columns.map((column) => [column.key, column]));
  const [hovered, setHovered] = useState<string>();
  const pointer = useRef<string | undefined>(undefined);
  const dismissed = useRef<string | undefined>(undefined);
  const leaveTimer = useRef<number | undefined>(undefined);
  const keepPreview = useCallback(() => {
    window.clearTimeout(leaveTimer.current);
    leaveTimer.current = undefined;
  }, []);
  useEffect(() => keepPreview, [keepPreview]);
  const closePreview = () => {
    keepPreview();
    dismissed.current = pointer.current;
    setHovered(undefined);
  };
  const leavePreview = () => {
    keepPreview();
    leaveTimer.current = window.setTimeout(() => {
      leaveTimer.current = undefined;
      setHovered(undefined);
    }, 300);
  };
  const hoverNode = (key?: string) => {
    pointer.current = key;
    if (key === undefined) {
      dismissed.current = undefined;
      leavePreview();
    } else {
      keepPreview();
      if (dismissed.current === key) return;
      dismissed.current = undefined;
      setHovered(key);
    }
  };
  const select = (key: string) => {
    closePreview();
    if (key === graph.root.key) {
      onSelectMain();
      return;
    }
    if (columnByKey.has(key)) {
      onSelectColumn(key);
      return;
    }
    const destination = graph.targets.get(key);
    if (destination === undefined) return;
    if (destination.kind === "note") {
      onOpenNote(destination.pageId, destination.environmentWiki);
      return;
    }
    if (destination.kind === "column") {
      const entry = rememberedByKey.get(destination.columnKey);
      if (entry === undefined) return;
      requestThreadPath(
        entry.groupId,
        destination.chatId,
        destination.columnKey,
      );
    }
    onOpen(
      destination.chatId,
      destination.kind === "fork" ? destination.messageId : undefined,
    );
  };
  const preview: GraphPreviewTarget | undefined = (() => {
    if (hovered === undefined) return undefined;
    const item =
      hovered === graph.root.key
        ? graph.root
        : graph.items.find((node) => node.key === hovered);
    if (item === undefined || item.disabled) return undefined;
    const key = hovered;
    const label = item.label;
    if (key === graph.root.key) {
      return columns.some((column) => column.onPath)
        ? { kind: "wiki", key, label, pageId: page.id }
        : undefined;
    }
    const column = columnByKey.get(key);
    if (column !== undefined) {
      return column.kind === "wiki"
        ? { kind: "wiki", key, label, pageId: column.pageId }
        : {
            kind: "side-chat",
            key,
            label,
            chatId: column.chatId,
            draftQuote: quotes[key],
            draftNoteTitle: label,
          };
    }
    const target = graph.targets.get(key);
    if (target?.kind === "note")
      return { kind: "wiki", key, label, pageId: target.pageId };
    if (target?.kind === "column") {
      const entry = rememberedByKey.get(target.columnKey);
      return entry === undefined ? undefined : { ...entry.preview, key, label };
    }
    if (target?.kind === "fork")
      return {
        kind: "fork",
        key,
        label,
        chatId: target.chatId,
        messageId: target.messageId,
      };
    if (target?.kind === "conversation")
      return {
        kind:
          item.kind === "question"
            ? "question"
            : item.kind === "root"
              ? "root"
              : "branch",
        key,
        label,
        chatId: target.chatId,
      };
    return undefined;
  })();
  return (
    <section
      aria-label="分岐・経路グラフ"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex items-center gap-2 border-b p-2">
        <h2 className="truncate font-medium text-sm">分岐・経路グラフ</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        <PathGraph
          root={graph.root}
          items={graph.items}
          current={current}
          onSelect={select}
          onDismissNote={(key) => {
            closePreview();
            if (columnByKey.has(key)) onDismissNote(key);
            else {
              const target = graph.targets.get(key);
              if (target?.kind !== "column") return;
              const entry = rememberedByKey.get(target.columnKey);
              if (entry !== undefined)
                dismissRememberedThreadColumn(entry.groupId, target.columnKey);
            }
          }}
          onHoverNode={hoverNode}
          onLeaveGraph={() => hoverNode()}
        />
      </div>
      {preview !== undefined &&
        previewSlot !== null &&
        createPortal(
          <GraphPreviewOverlay
            api={api}
            target={preview}
            onEnter={keepPreview}
            onLeave={leavePreview}
            onSelect={select}
            onClose={closePreview}
          />,
          previewSlot,
        )}
    </section>
  );
};
