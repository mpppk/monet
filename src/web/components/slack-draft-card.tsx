import type { DynamicToolUIPart } from "ai";
import { ExternalLink, Send } from "lucide-react";
import { useState } from "react";
import type { AgentId } from "../../db/schema.ts";
import type { SlackDraft } from "../lib/slack-draft.ts";
import { Markdown } from "./markdown.tsx";
import { ServiceIcon } from "./service-icon.tsx";
import { ToolCard } from "./tool-card.tsx";
import { Button } from "./ui/button.tsx";

const SENDER_LABELS: Record<AgentId, string> = {
  "claude-code": "Claude",
  codex: "Codex",
  copilot: "GitHub Copilot",
};

/** 送信依頼後に表示する案内文（#849）。 */
export const slackDraftSentNotice = (agent?: AgentId): string => {
  const sender = agent === undefined ? "AI" : SENDER_LABELS[agent];
  return `「送って」を送りました。${sender} が同じ本文を Slack に送ります。`;
};

/**
 * Slack の下書きツールの結果（#477）。宛先・本文と「Slackで開く」「送る」を出す。
 *
 * Slack に送るのは利用者が「送って」と言った時だけ、というルールに合わせ、「送る」はその場で Slack に送らず、
 * このスレッドに「送って」を送る（生成中なら予約にする）。エージェントが `slack_send_message` で同じ宛先・同じ本文を送り、
 * その許可の確認は今までどおり出る。ツールの入力・出力は、下のツールの行から今までどおり見られる。
 */
export const SlackDraftCard = ({
  part,
  draft,
  agent,
  onSend,
}: {
  part: DynamicToolUIPart;
  draft: SlackDraft;
  /** この会話で送信依頼を処理する AI（#849）。 */
  agent?: AgentId | undefined;
  /** 「送って」をこのスレッドに送る。送れない場所（サイドチャットの読み取りなど）では undefined。 */
  onSend?: (() => Promise<void>) | undefined;
}) => {
  const [sending, setSending] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string>();
  const destination =
    draft.channelName === undefined ? "チャンネル" : `#${draft.channelName}`;
  return (
    <section
      aria-label="Slack の下書き"
      data-slack-draft
      className="my-1 flex flex-col gap-2 rounded-lg border bg-card p-3 text-sm"
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="flex items-center font-medium">
          <ServiceIcon service="slack" />
          Slack の下書き
        </span>
        <span className="text-muted-foreground text-xs" data-slack-destination>
          宛先: {destination}
          {draft.threadReply
            ? "（スレッドへの返信）"
            : "（チャンネルへの投稿）"}
        </span>
      </header>
      <div
        data-slack-draft-message
        className="rounded-md border-l-2 bg-muted/40 px-3 py-2"
      >
        <Markdown text={draft.message} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {draft.url !== undefined && (
          <Button variant="outline" size="sm" asChild>
            <a href={draft.url} target="_blank" rel="noreferrer">
              <ExternalLink />
              Slackで開く
            </a>
          </Button>
        )}
        {onSend !== undefined && (
          <Button
            size="sm"
            disabled={sending !== "idle"}
            onClick={() => {
              setSending("sending");
              setError(undefined);
              onSend()
                .then(() => setSending("sent"))
                .catch(() => {
                  setSending("idle");
                  setError(
                    "「送って」を送れませんでした。もう一度お試しください。",
                  );
                });
            }}
          >
            <Send />
            送る
          </Button>
        )}
        {sending === "sent" && (
          <span role="status" className="text-muted-foreground text-xs">
            {slackDraftSentNotice(agent)}
          </span>
        )}
        {error !== undefined && (
          <span role="alert" className="text-destructive text-xs">
            {error}
          </span>
        )}
      </div>
      <ToolCard part={part} />
    </section>
  );
};
