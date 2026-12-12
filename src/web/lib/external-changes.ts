/**
 * 回答の中で、monet の外のサービスに加えた変更（Cosense のページ・Slack のメッセージ）を、
 * ツールの呼び出しと結果から読み取る。
 *
 * monet のタスクの変更（`data-task-change`）はツールの処理で記録するが、外部のサービスは
 * monet が処理しないので、回答に残ったツールの入力と出力から求める。確定したものだけを出す。
 *
 * - Cosense: `cosense submitEdit`（Bash）の出力（`commitId:` に続く `title:`・`url:`・`deleted:` など）。
 *   作成か更新かは、同じ回答の `cosense previewEdit` の出力（`previewId:`・`status:`）から決める
 * - Slack: claude.ai の Slack コネクタの下書き（`slack_send_message_draft`）と送信（`slack_send_message`）
 */
import {
  parseOutput,
  recordOf,
  SLACK_DRAFT_TOOL,
  slackDraftOf,
} from "./slack-draft.ts";

type ChromeChange = {
  kind: "chrome";
  tabId: number;
  url: string;
  title: string;
};
export type ExternalChange =
  | ChromeChange
  | {
      kind: "cosense";
      /** edit は、作成か更新か分からない（preview が別の回答にある）もの。 */
      action: "create" | "update" | "edit" | "delete";
      /** プロジェクト名（URL の 1 つ目のパス）。分からなければ undefined。 */
      project: string | undefined;
      title: string;
      /** ページの URL（日本語を残した readableLink を優先）。削除では undefined。 */
      url: string | undefined;
      /** タイトルを変えた編集の、変更前のタイトル。 */
      previousTitle?: string | undefined;
    }
  | {
      kind: "slack";
      action: "draft" | "send";
      /** チャンネル名。DM なら null、分からなければ undefined。 */
      channel: string | null | undefined;
      threadReply: boolean;
      /** 下書きはチャンネル（スレッド）の URL、送信はメッセージの URL。 */
      url: string | undefined;
    };

type ToolPart = {
  type: string;
  toolName?: string;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
};

const SLACK_SEND_PATTERN = /^mcp__.+__slack_send_message$/;
const SLACK_DRAFT_PATTERN = /^mcp__.+__slack_send_message_draft$/;

/** Bash のツールの入力のコマンド。Bash でなければ undefined。 */
const commandOf = (part: ToolPart): string | undefined => {
  if (part.toolName !== "Bash") return undefined;
  const command = recordOf(part.input)?.command;
  return typeof command === "string" ? command : undefined;
};

/** ツールの出力を文字列にする。失敗したツールでも、途中まで確定した出力（errorText）を読む。 */
const textOf = (part: ToolPart): string => {
  const value = part.state === "output-error" ? part.errorText : part.output;
  if (typeof value === "string") return value;
  return value === undefined ? "" : JSON.stringify(value);
};

const finished = (part: ToolPart) =>
  part.state === "output-available" || part.state === "output-error";

/** `key: value` の行を読む（`title:    Foo` のように値の前の空白はいくつでもよい）。 */
const fieldOf = (line: string): [string, string] | undefined => {
  const match = /^([A-Za-z]+):\s*(.*)$/.exec(line.trim());
  return match?.[1] === undefined ? undefined : [match[1], match[2] ?? ""];
};

/** Cosense の URL のプロジェクト名。 */
const projectOf = (url: string | undefined): string | undefined => {
  if (url === undefined) return undefined;
  try {
    const segment = new URL(url).pathname.split("/")[1];
    return segment === undefined || segment === ""
      ? undefined
      : decodeURIComponent(segment);
  } catch {
    return undefined;
  }
};

/** `"..."`（JSON の文字列）を読む。読めなければそのまま返す。 */
const jsonString = (text: string): string => {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "string" ? value : text;
  } catch {
    return text;
  }
};

/** previewEdit の出力にある previewId と、作成か更新か（status）。 */
const previewsOf = (text: string): { id: string; status: string }[] => {
  const previews: { id: string; status: string }[] = [];
  let id: string | undefined;
  for (const line of text.split("\n")) {
    const field = fieldOf(line);
    if (field?.[0] === "previewId") id = field[1].trim();
    if (field?.[0] === "status" && id !== undefined) {
      previews.push({ id, status: field[1].trim() });
      id = undefined;
    }
  }
  return previews;
};

const SUBMIT_FIELDS = new Set([
  "title",
  "url",
  "readableLink",
  "titleChanged",
  "deleted",
]);

/** submitEdit の出力の 1 回分（`commitId:` から始まるまとまり）。 */
type Commit = {
  title?: string;
  url?: string;
  readableLink?: string;
  titleChanged?: string;
  deleted?: string;
};

const commitsOf = (text: string): Commit[] => {
  const commits: Commit[] = [];
  let current: Commit | undefined;
  for (const line of text.split("\n")) {
    const field = fieldOf(line);
    if (field?.[0] === "commitId") {
      current = {};
      commits.push(current);
      continue;
    }
    if (current !== undefined && field !== undefined) {
      if (SUBMIT_FIELDS.has(field[0])) {
        current[field[0] as keyof Commit] = field[1].trim();
        continue;
      }
    }
    current = undefined;
  }
  // previewEdit の見出しにも commitId があるので、URL か削除の印があるものだけを確定した編集とみなす
  return commits.filter(
    (commit) =>
      commit.title !== undefined &&
      (commit.url !== undefined || commit.deleted === "true"),
  );
};

const cosenseChangesOf = (
  part: ToolPart,
  statuses: ReadonlyMap<string, string>,
): ExternalChange[] => {
  const command = commandOf(part);
  if (command === undefined || !command.includes("submitEdit")) return [];
  if (!finished(part)) return [];
  const text = textOf(part);
  const commits = commitsOf(text);
  if (commits.length === 0) return [];
  // コマンドに書いた previewId（変数で渡したものは読めない）と、同じ出力にある preview
  const submitted = [
    ...command.matchAll(/submitEdit\s+['"]?(\S+?)['"]?\s+['"]?([\w-]+)['"]?/g),
  ];
  const ownPreviews = previewsOf(text);
  return commits.map((commit, index): ExternalChange => {
    const submit = submitted[index];
    const status =
      (submit?.[2] === undefined ? undefined : statuses.get(submit[2])) ??
      (ownPreviews.length === commits.length
        ? ownPreviews[index]?.status
        : undefined);
    const deleted = commit.deleted === "true";
    const url = deleted ? undefined : (commit.readableLink ?? commit.url);
    const previousTitle =
      commit.titleChanged === undefined
        ? undefined
        : /^(".*")\s*->/.exec(commit.titleChanged)?.[1];
    return {
      kind: "cosense",
      action: deleted
        ? "delete"
        : status === "create"
          ? "create"
          : status === "update"
            ? "update"
            : "edit",
      project: projectOf(commit.url ?? submit?.[1]),
      title: commit.title ?? "",
      url,
      ...(previousTitle === undefined
        ? {}
        : { previousTitle: jsonString(previousTitle) }),
    };
  });
};

/** Slack の出力にあるチャンネルの情報（チャンネル ID → 名前。DM なら null）。 */
const slackChannelOf = (
  part: ToolPart,
): [string, string | null] | undefined => {
  const info = recordOf(parseOutput(part.output)?.channel_info);
  const id = info?.channel_id;
  if (typeof id !== "string") return undefined;
  if (info?.is_dm === true) return [id, null];
  return typeof info?.name === "string" ? [id, info.name] : undefined;
};

const slackChangeOf = (
  part: ToolPart,
  channels: ReadonlyMap<string, string | null>,
): ExternalChange | undefined => {
  const toolName = part.toolName ?? "";
  if (part.state !== "output-available") return undefined;
  const input = recordOf(part.input);
  const threadReply =
    typeof input?.thread_ts === "string" && input.thread_ts !== "";
  const channelId = input?.channel_id;
  const channel =
    typeof channelId === "string" ? channels.get(channelId) : undefined;
  if (SLACK_DRAFT_PATTERN.test(toolName)) {
    // 下書きのカードと同じ判定にする（コネクタの名前が違っても読めるように、ツール名だけそろえる）
    const draft = slackDraftOf({
      toolName: SLACK_DRAFT_TOOL,
      state: part.state,
      input: part.input,
      output: part.output,
    });
    if (draft === undefined) return undefined;
    return {
      kind: "slack",
      action: "draft",
      channel: channel ?? draft.channelName,
      threadReply: draft.threadReply,
      url: draft.url,
    };
  }
  if (SLACK_SEND_PATTERN.test(toolName)) {
    const output = parseOutput(part.output);
    if (output === undefined) return undefined;
    if (output.ok === false || output.error !== undefined) return undefined;
    const link = output.message_link;
    return {
      kind: "slack",
      action: "send",
      channel,
      threadReply,
      url: typeof link === "string" && link !== "" ? link : undefined,
    };
  }
  return undefined;
};

/** 回答のパーツから、外部のサービスへの変更を読む文脈（previewId の状態・チャンネル名）を作る。 */
export const externalChangeContext = (parts: readonly ToolPart[]) => {
  const statuses = new Map<string, string>();
  const channels = new Map<string, string | null>();
  for (const part of parts) {
    if (part.type !== "dynamic-tool") continue;
    const command = commandOf(part);
    if (command?.includes("previewEdit") === true) {
      for (const preview of previewsOf(textOf(part))) {
        statuses.set(preview.id, preview.status);
      }
    }
    if (part.state === "output-available") {
      const channel = slackChannelOf(part);
      if (channel !== undefined) channels.set(...channel);
    }
  }
  return { statuses, channels, chrome: chromeChanges(parts) };
};

/** 1 つのツールの呼び出しで確定した、外部のサービスへの変更。 */
export const externalChangesOfPart = (
  part: ToolPart,
  context: ReturnType<typeof externalChangeContext>,
): ExternalChange[] => {
  if (part.type !== "dynamic-tool") return [];
  const chrome = context.chrome.get(part);
  if (chrome) return [chrome];
  const slack = slackChangeOf(part, context.channels);
  if (slack !== undefined) return [slack];
  return cosenseChangesOf(part, context.statuses);
};

// Claude のテキスト結果と Codex の MCP content の両方を読む。
function availableTabs(value: unknown): unknown[] {
  const data = parseOutput(value);
  if (Array.isArray(data?.availableTabs)) return data.availableTabs;
  // 実機の Claude in Chrome は JSON の後ろに Tab Context と案内文を連結して返す。
  // タイトル等に "}" があると全体の切り出しが崩れるため、行単位でも JSON を試す。
  if (typeof value === "string") {
    for (const line of value.split("\n")) {
      const parsed = parseOutput(line);
      if (Array.isArray(parsed?.availableTabs)) return parsed.availableTabs;
    }
  }
  const content = Array.isArray(value) ? value : data?.content;
  if (Array.isArray(content))
    return content.flatMap((item) =>
      availableTabs(recordOf(item)?.text ?? item),
    );
  return [];
}

// 最後の navigate の位置に 1 行だけ置く。後続のタブ一覧ではページ情報だけを更新する。
function chromeChanges(parts: readonly ToolPart[]) {
  const tabs = new Map<number, { part: ToolPart; change: ChromeChange }>();
  const update = (value: unknown, part?: ToolPart) => {
    const data = recordOf(value);
    const id = data?.tabId;
    if (
      typeof id !== "number" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      typeof data?.url !== "string"
    )
      return;
    const previous = tabs.get(id);
    const source = part ?? previous?.part;
    if (!source) return;
    const url = URL.parse(data.url);
    if (
      !url ||
      !["http:", "https:"].includes(url.protocol) ||
      (/^\/t\/[^/]+\/?$/.test(url.pathname) &&
        url.searchParams.get("return") === "chrome")
    ) {
      tabs.delete(id);
      return;
    }
    const title = typeof data.title === "string" ? data.title.trim() : "";
    tabs.set(id, {
      part: source,
      change: {
        kind: "chrome",
        tabId: id,
        url: data.url,
        title:
          title ||
          (previous?.change.url === data.url
            ? previous.change.title
            : data.url),
      },
    });
  };
  for (const part of parts) {
    if (part.type !== "dynamic-tool" || part.state !== "output-available")
      continue;
    if (part.toolName === "mcp__claude-in-chrome__navigate")
      update(part.input, part);
    if (part.toolName === "mcp__claude-in-chrome__tabs_context_mcp")
      for (const tab of availableTabs(part.output)) update(tab);
  }
  return new Map(
    Array.from(tabs.values(), ({ part, change }) => [part, change]),
  );
}
