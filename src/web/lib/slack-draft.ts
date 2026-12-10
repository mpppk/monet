/**
 * Slack の下書きツール（#477）の結果を、下書きのカードに出す形にする。
 *
 * エージェントが claude.ai の Slack コネクタの `slack_send_message_draft` で下書きを作ると、
 * 入力に宛先（`channel_id`・`thread_ts`）と本文（`message`）、出力にチャンネルの情報（`channel_info.name`）と
 * リンク（`channel_link`）が入る。
 */

/** Slack の下書きツールの名前。 */
export const SLACK_DRAFT_TOOL =
  "mcp__claude_ai_Slack__slack_send_message_draft";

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

/** ツールの出力（文字列か JSON 値）を、オブジェクトとして読む。読めなければ undefined。 */
export const parseOutput = (
  output: unknown,
): Record<string, unknown> | undefined => {
  const direct = recordOf(output);
  if (direct !== undefined) return direct;
  if (typeof output !== "string") return undefined;
  const candidates = [output.trim()];
  // 前後に説明の文が付いていても、JSON の部分を読む
  const start = output.indexOf("{");
  const end = output.lastIndexOf("}");
  if (start !== -1 && end > start)
    candidates.push(output.slice(start, end + 1));
  for (const text of candidates) {
    try {
      const parsed = recordOf(JSON.parse(text));
      if (parsed !== undefined) return parsed;
    } catch {
      // 次の候補を読む
    }
  }
  return undefined;
};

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
  if (part.toolName !== SLACK_DRAFT_TOOL) return undefined;
  if (part.state !== "output-available") return undefined;
  const input = recordOf(part.input);
  const message = input?.message;
  if (typeof message !== "string" || message.trim() === "") return undefined;
  const output = parseOutput(part.output);
  if (output === undefined) return undefined;
  if (output.ok === false || output.error !== undefined) return undefined;
  const channelName = recordOf(output.channel_info)?.name;
  const channelLink = output.channel_link;
  const threadTs =
    typeof input?.thread_ts === "string" && input.thread_ts !== ""
      ? input.thread_ts
      : undefined;
  return {
    channelName: typeof channelName === "string" ? channelName : undefined,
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
