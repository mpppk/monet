/**
 * Slack の下書きツール（#477, #849）の結果を、下書きのカードに出す形にする。
 *
 * エージェントが Slack の MCP ツール `slack_send_message_draft` で下書きを作ると、
 * 入力に宛先（`channel_id`・`thread_ts`）と本文（`message`）、出力にチャンネルの情報（`channel_info.name`）と
 * リンク（`channel_link`）が入る。
 */

/** Claude Code の Slack コネクタの下書きツール名。 */
export const SLACK_DRAFT_TOOL =
  "mcp__claude_ai_Slack__slack_send_message_draft";

const SLACK_DRAFT_TOOL_NAME = "slack_send_message_draft";
const SLACK_DRAFT_TOOL_PATTERN = /^mcp__.+__slack_send_message_draft$/;

/** Claude Code・Codex などの MCP 経由の Slack 下書きツールか判定する（#849）。 */
export const isSlackDraftTool = (toolName: string): boolean =>
  toolName === SLACK_DRAFT_TOOL ||
  toolName === SLACK_DRAFT_TOOL_NAME ||
  SLACK_DRAFT_TOOL_PATTERN.test(toolName);

/** 「送る」で、このスレッドに送るメッセージ（送るのは利用者が「送って」と言った時だけ、というルールに合わせる）。 */
export const SLACK_SEND_REQUEST = "送って";

export type SlackDraft = {
  /** チャンネル名（出力の `channel_info.name`）。分からなければ undefined。 */
  channelName: string | undefined;
  /** スレッドへの返信か（入力に `thread_ts` がある）。 */
  threadReply: boolean;
  /** 本文（入力の `message`）。 */
  message: string;
  /**
   * 「Slackで開く」の URL。スレッドへの返信ならそのスレッド（`channel_link` に `/p<thread_ts から . を除いたもの>`）、
   * そうでなければチャンネル。`channel_link` が無ければ undefined。
   */
  url: string | undefined;
};

export const recordOf = (
  value: unknown,
): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const parseJsonObject = (text: string): Record<string, unknown> | undefined => {
  const candidates = [text.trim()];
  // 前後に説明の文が付いていても、JSON の部分を読む
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start !== -1 && end > start) {
    candidates.push(text.slice(start, end + 1));
  }
  for (const candidate of candidates) {
    if (candidate === "") continue;
    try {
      const parsed = recordOf(JSON.parse(candidate));
      if (parsed !== undefined) return parsed;
    } catch {
      // 次の候補を読む
    }
  }
  return undefined;
};

const parseContentArray = (
  items: readonly unknown[],
): Record<string, unknown> | undefined => {
  const texts: string[] = [];
  for (const item of items) {
    const rec = recordOf(item);
    if (rec === undefined || typeof rec.text !== "string") continue;
    texts.push(rec.text);
    const parsed = parseJsonObject(rec.text);
    if (parsed !== undefined) return parsed;
  }
  if (texts.length > 1) {
    return parseJsonObject(texts.join("\n"));
  }
  return undefined;
};

/**
 * ツールの出力（文字列・JSON 値・Codex の McpToolCallResult など）を、オブジェクトとして読む。
 * 読めなければ（または MCP の isError: true のときは）undefined。
 */
export const parseOutput = (
  output: unknown,
): Record<string, unknown> | undefined => {
  if (typeof output === "string") return parseJsonObject(output);
  if (Array.isArray(output)) return parseContentArray(output);
  const direct = recordOf(output);
  if (direct === undefined) return undefined;
  if (direct.isError === true) return undefined;
  // Codex の mcpToolCall は { content, structuredContent, _meta } の形で返す（#849）
  if ("content" in direct || "structuredContent" in direct) {
    const structured = recordOf(direct.structuredContent);
    const fromContent = Array.isArray(direct.content)
      ? parseContentArray(direct.content)
      : undefined;
    if (structured !== undefined && Object.keys(structured).length > 0) {
      return structured;
    }
    return fromContent ?? structured;
  }
  return direct;
};

const hasOutputError = (output: Record<string, unknown>): boolean =>
  output.ok === false ||
  (output.error !== undefined &&
    output.error !== null &&
    output.error !== "" &&
    output.error !== false);

/** Slack のスレッドの URL（`<channel_link>/p<thread_ts から . を除いたもの>`）。 */
export const slackThreadUrl = (channelLink: string, threadTs: string): string =>
  `${channelLink.replace(/\/+$/, "")}/p${threadTs.replace(".", "")}`;

/**
 * Slack の下書きツールの結果を、下書きのカードに出す形にする。下書きのツールでない・まだ結果が無い・
 * エラーを返した（`ok: false` や `error` を含む結果を含む）・本文が読めないときは undefined
 * （今までどおりのツールのカードにする）。
 */
export const slackDraftOf = (part: {
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
}): SlackDraft | undefined => {
  if (!isSlackDraftTool(part.toolName)) return undefined;
  if (part.state !== "output-available") return undefined;
  const input = recordOf(part.input);
  const message = input?.message;
  if (typeof message !== "string" || message.trim() === "") return undefined;
  const output = parseOutput(part.output);
  if (output === undefined) return undefined;
  if (hasOutputError(output)) return undefined;
  const rawChannelName = recordOf(output.channel_info)?.name;
  const channelName =
    typeof rawChannelName === "string" && rawChannelName.trim() !== ""
      ? rawChannelName.trim().replace(/^#/, "")
      : undefined;
  const channelLink = output.channel_link;
  const threadTs =
    typeof input?.thread_ts === "string" && input.thread_ts !== ""
      ? input.thread_ts
      : undefined;
  return {
    channelName,
    threadReply: threadTs !== undefined,
    message,
    url:
      typeof channelLink === "string" && channelLink !== ""
        ? threadTs === undefined
          ? channelLink
          : slackThreadUrl(channelLink, threadTs)
        : undefined,
  };
};
