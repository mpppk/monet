import { useEffect, useState } from "react";
import {
  type ApprovalData,
  type ApprovalResponse,
  ASK_USER_QUESTION_TOOL,
} from "../../chat/approval-broker.ts";
import type { ApiClient } from "../lib/orpc.ts";
import { ApprovalCard } from "./approval-card.tsx";
import { notifyComputerUseAppsChanged } from "./computer-use-apps.tsx";
import { QuestionCard } from "./question-card.tsx";

/** ノートの生成は会話のストリームとは別に進む。生成中だけ承認を取りに行く。 */
export function NoteApprovals({
  api,
  chatId,
}: {
  api: ApiClient;
  chatId: string;
}) {
  const [pending, setPending] = useState<ApprovalData[]>([]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const refresh = async () => {
      try {
        const next = await api.approvals.pendingForNote({ id: chatId });
        if (!cancelled) setPending(next);
      } catch {
        /* 一時的な通信エラーは次回の読み取りで回復する */
      } finally {
        if (!cancelled) timer = setTimeout(refresh, 750);
      }
    };
    void refresh();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [api, chatId]);
  const respond = async (approvalId: string, response: ApprovalResponse) => {
    await api.approvals.respond({
      chatId,
      approvalId,
      note: true,
      ...response,
    });
    if ("grantApp" in response && response.grantApp === true)
      notifyComputerUseAppsChanged(chatId);
    setPending((current) =>
      current.filter((item) => item.approvalId !== approvalId),
    );
  };
  if (!pending.length) return null;
  return (
    <section
      aria-label="ノート作成の承認"
      className="mx-auto mb-2 max-h-[40vh] max-w-3xl space-y-2 overflow-y-auto"
    >
      <p className="text-sm font-medium">ノート作成のためのツール利用</p>
      {pending.map((data) =>
        data.toolName === ASK_USER_QUESTION_TOOL ? (
          <QuestionCard
            key={data.approvalId}
            approval={data}
            onAnswer={(answers) => respond(data.approvalId, { answers })}
            onDismiss={() =>
              respond(data.approvalId, { unanswered: "dismissed" })
            }
          />
        ) : (
          <ApprovalCard
            key={data.approvalId}
            approval={data}
            onForm={(answers, grantApp) =>
              respond(data.approvalId, { answers, grantApp })
            }
            onRespond={(behavior, reason, grantDirectories) =>
              respond(data.approvalId, {
                behavior,
                ...(reason === undefined ? {} : { message: reason }),
                ...(grantDirectories === true ? { grantDirectories } : {}),
              })
            }
          />
        ),
      )}
    </section>
  );
}
