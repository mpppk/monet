import { ArrowLeft } from "lucide-react";
import { useEffect, useState } from "react";
import type { GroupForkPoint } from "../../db/chat-repository.ts";
import type { WikiPageDto } from "../../router.ts";
import { buildConversationGraph } from "../lib/conversation-graph.ts";
import type { ChatGroup } from "../lib/groups.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { PathGraph } from "./path-graph.tsx";
import { Button } from "./ui/button.tsx";

/** ノートを表示したまま、所属タスクの会話を左ペインでたどる。 */
export const NoteGraph = ({
  page,
  groups,
  api,
  onClose,
  onOpen,
}: {
  page: WikiPageDto;
  groups: readonly ChatGroup[];
  api: ApiClient;
  onClose: () => void;
  onOpen: (chatId: string, messageId?: string) => void;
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
  const current = `note:${page.id}`;
  const trees = groups
    .filter((group) => group.primary.archivedAt === null)
    .map((group) =>
      buildConversationGraph({
        chats: group.branches,
        currentChat: group.primary,
        columns: [],
        points,
      }),
    );
  return (
    <section
      aria-label="分岐・経路グラフ"
      className="flex min-h-0 flex-1 flex-col"
    >
      <div className="flex items-center gap-2 border-b p-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="スレッド一覧に戻る"
          title="スレッド一覧に戻る"
          onClick={onClose}
        >
          <ArrowLeft aria-hidden />
        </Button>
        <h2 className="truncate font-medium text-sm">分岐・経路グラフ</h2>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-2">
        <PathGraph
          root={{
            key: current,
            kind: "wiki",
            parentKey: undefined,
            depth: 0,
            onPath: true,
            label: page.title,
          }}
          items={trees.flatMap((tree) => [tree.root, ...tree.items])}
          current={current}
          onSelect={(key) => {
            if (key === current) return;
            for (const tree of trees) {
              const destination = tree.targets.get(key);
              if (destination) {
                onOpen(
                  destination.chatId,
                  destination.kind === "fork"
                    ? destination.messageId
                    : undefined,
                );
                return;
              }
            }
          }}
        />
      </div>
    </section>
  );
};
