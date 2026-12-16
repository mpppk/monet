import { describe, expect, test } from "bun:test";
import {
  isSlackDraftTool,
  SLACK_DRAFT_TOOL,
  slackDraftOf,
  slackThreadUrl,
} from "../../src/web/lib/slack-draft.ts";

const output = {
  ok: true,
  channel_link: "https://example.slack.com/archives/C0123",
  channel_info: { id: "C0123", name: "dev-team" },
};

const part = (overrides: Record<string, unknown> = {}) => ({
  toolName: SLACK_DRAFT_TOOL,
  state: "output-available",
  input: {
    channel_id: "C0123",
    message: "*了解です*。明日までに直します。",
    thread_ts: "1700000000.000200",
  },
  output: JSON.stringify(output),
  ...overrides,
});

describe("Slack の下書きツールの結果（#477）", () => {
  test("宛先・本文と、スレッドを開く URL を読む", () => {
    expect(slackDraftOf(part())).toEqual({
      channelName: "dev-team",
      threadReply: true,
      message: "*了解です*。明日までに直します。",
      url: "https://example.slack.com/archives/C0123/p1700000000000200",
    });
  });

  test("thread_ts が無ければ、チャンネルへの投稿としてチャンネルを開く", () => {
    const draft = slackDraftOf(
      part({ input: { channel_id: "C0123", message: "お知らせです" } }),
    );
    expect(draft?.threadReply).toBe(false);
    expect(draft?.url).toBe("https://example.slack.com/archives/C0123");
  });

  test("出力が JSON 値でも、前後に文が付いた文字列でも読む", () => {
    expect(slackDraftOf(part({ output }))?.channelName).toBe("dev-team");
    expect(
      slackDraftOf(
        part({ output: `Draft created.\n${JSON.stringify(output)}\n` }),
      )?.channelName,
    ).toBe("dev-team");
  });

  test("チャンネル名やリンクが無くても、本文があればカードにする", () => {
    const draft = slackDraftOf(part({ output: JSON.stringify({ ok: true }) }));
    expect(draft?.channelName).toBeUndefined();
    expect(draft?.url).toBeUndefined();
    expect(draft?.message).toBe("*了解です*。明日までに直します。");
  });

  test("エラー・実行中・ほかのツール・本文が無いときは、今までどおりのカードにする", () => {
    expect(
      slackDraftOf(
        part({
          output: JSON.stringify({ ok: false, error: "attached_draft_exists" }),
        }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(
        part({ output: JSON.stringify({ error: "not_in_channel" }) }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(part({ state: "output-error", output: undefined })),
    ).toBeUndefined();
    expect(slackDraftOf(part({ state: "input-available" }))).toBeUndefined();
    expect(
      slackDraftOf(
        part({ toolName: "mcp__claude_ai_Slack__slack_send_message" }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(part({ input: { channel_id: "C0123" } })),
    ).toBeUndefined();
    expect(slackDraftOf(part({ output: "読めない出力" }))).toBeUndefined();
  });

  test("スレッドの URL は、末尾の / を除いた channel_link に p と . を除いた ts を付ける", () => {
    expect(
      slackThreadUrl(
        "https://example.slack.com/archives/C0123/",
        "1700000000.000200",
      ),
    ).toBe("https://example.slack.com/archives/C0123/p1700000000000200");
  });

  test("Codex の MCP ツール名と McpToolCallResult 形式の出力から下書きを読む（#849）", () => {
    expect(isSlackDraftTool("mcp__slack__slack_send_message_draft")).toBe(true);
    expect(isSlackDraftTool("mcp__codex_apps__slack_send_message_draft")).toBe(
      true,
    );
    expect(isSlackDraftTool("slack_send_message_draft")).toBe(true);
    expect(isSlackDraftTool("mcp__slack__slack_send_message")).toBe(false);

    const codexReply = {
      channel_link: "https://example.slack.com/archives/C0123",
      channel_info: { id: "C0123", name: "dev-team" },
      draft_id: "Dr0123",
      widget_id: "W0123",
    };

    // content 配列の JSON テキスト（スレッド返信）
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__slack__slack_send_message_draft",
          output: {
            content: [{ type: "text", text: JSON.stringify(codexReply) }],
            structuredContent: null,
            _meta: null,
          },
        }),
      ),
    ).toEqual({
      channelName: "dev-team",
      threadReply: true,
      message: "*了解です*。明日までに直します。",
      url: "https://example.slack.com/archives/C0123/p1700000000000200",
    });

    // structuredContent に直接入る形式（チャンネル投稿・error: null を含む）
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__codex_apps__slack_send_message_draft",
          input: { channel_id: "C0123", message: "お知らせです" },
          output: {
            content: [],
            structuredContent: { ...codexReply, error: null },
            _meta: null,
          },
        }),
      ),
    ).toEqual({
      channelName: "dev-team",
      threadReply: false,
      message: "お知らせです",
      url: "https://example.slack.com/archives/C0123",
    });
  });

  test("Codex の MCP 結果が失敗・非 JSON・isError のときは通常のツール表示にする（#849）", () => {
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__slack__slack_send_message_draft",
          output: {
            isError: true,
            content: [{ type: "text", text: JSON.stringify(output) }],
            structuredContent: null,
            _meta: null,
          },
        }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__slack__slack_send_message_draft",
          output: {
            content: [{ type: "text", text: "Error: not_in_channel" }],
            structuredContent: null,
            _meta: null,
          },
        }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__slack__slack_send_message_draft",
          output: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  ok: false,
                  error: "attached_draft_exists",
                }),
              },
            ],
            structuredContent: null,
            _meta: null,
          },
        }),
      ),
    ).toBeUndefined();
    expect(
      slackDraftOf(
        part({
          toolName: "mcp__slack__slack_send_message_draft",
          state: "output-error",
          output: undefined,
        }),
      ),
    ).toBeUndefined();
  });
});
