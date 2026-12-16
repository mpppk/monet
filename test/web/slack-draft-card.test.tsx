import { describe, expect, test } from "bun:test";
import type { DynamicToolUIPart } from "ai";
import { renderToString } from "react-dom/server";
import {
  SlackDraftCard,
  slackDraftSentNotice,
} from "../../src/web/components/slack-draft-card.tsx";
import type { SlackDraft } from "../../src/web/lib/slack-draft.ts";

const draft: SlackDraft = {
  channelName: "dev-team",
  threadReply: true,
  message: "**了解です**。確認します。",
  url: "https://example.slack.com/archives/C0123/p1700000000000200",
};

const part: DynamicToolUIPart = {
  type: "dynamic-tool",
  toolName: "mcp__slack__slack_send_message_draft",
  toolCallId: "call-1",
  state: "output-available",
  input: {
    channel_id: "C0123",
    thread_ts: "1700000000.000200",
    message: draft.message,
  },
  output: {
    content: [
      {
        type: "text",
        text: JSON.stringify({
          channel_link: "https://example.slack.com/archives/C0123",
          channel_info: { id: "C0123", name: "dev-team" },
          draft_id: "Dr0123",
          widget_id: "W0123",
        }),
      },
    ],
    structuredContent: null,
    _meta: null,
  },
};

describe("SlackDraftCard（#849）", () => {
  test("送信依頼後の案内文は会話の AI に合わせる", () => {
    expect(slackDraftSentNotice("codex")).toBe(
      "「送って」を送りました。Codex が同じ本文を Slack に送ります。",
    );
    expect(slackDraftSentNotice("claude-code")).toBe(
      "「送って」を送りました。Claude が同じ本文を Slack に送ります。",
    );
    expect(slackDraftSentNotice("copilot")).toBe(
      "「送って」を送りました。GitHub Copilot が同じ本文を Slack に送ります。",
    );
    expect(slackDraftSentNotice(undefined)).toBe(
      "「送って」を送りました。AI が同じ本文を Slack に送ります。",
    );
  });

  test("送信できる会話では「送る」と「Slackで開く」を出し、読み取り専用では「送る」を出さない", () => {
    const writable = renderToString(
      <SlackDraftCard
        part={part}
        draft={draft}
        agent="codex"
        onSend={async () => {}}
      />,
    );
    expect(writable).toContain("Slack の下書き");
    expect(writable).toContain("#dev-team");
    expect(writable).toContain("スレッドへの返信");
    expect(writable).toContain(
      "https://example.slack.com/archives/C0123/p1700000000000200",
    );
    expect(writable).toContain("Slackで開く");
    expect(writable).toContain("送る");

    const readonly = renderToString(
      <SlackDraftCard part={part} draft={draft} agent="codex" />,
    );
    expect(readonly).toContain("Slack の下書き");
    expect(readonly).toContain("Slackで開く");
    expect(readonly).not.toContain("送る");
  });
});
