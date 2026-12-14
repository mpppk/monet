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
  /** 短縮したときの元のタイトル（ホバー用。#783）。短縮していなければ undefined。 */
  fullTitle?: string | undefined;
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
  if (chrome) return chrome;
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

const CHROME_TITLE_MAX_WIDTH = 30;
const CHROME_TITLE_MIN_HEAD_WIDTH = 6;
const CHROME_SITE_SEPARATORS = [" | ", " - ", " – ", " — "] as const;

/** 全角を 1、ASCII を 0.5 として表示幅を見積もる（#783）。 */
const displayWidth = (text: string): number => {
  let width = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    width += code <= 0x7f ? 0.5 : 1;
  }
  return width;
};

/** 表示幅が上限を超えるときは末尾を「…」で切る（#783）。 */
const truncateByWidth = (text: string, maxWidth: number): string => {
  if (displayWidth(text) <= maxWidth) return text;
  const limit = Math.max(0, maxWidth - 1);
  let width = 0;
  let result = "";
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const step = code <= 0x7f ? 0.5 : 1;
    if (width + step > limit) break;
    result += ch;
    width += step;
  }
  return `${result.trimEnd()}…`;
};

/** 長いページタイトルから末尾のサイト名を落とし、それでも長ければ「…」で切る（#783）。 */
export const formatChromeTitle = (
  rawTitle: string,
  maxWidth = CHROME_TITLE_MAX_WIDTH,
): { title: string; fullTitle?: string } => {
  const original = rawTitle.trim();
  if (displayWidth(original) <= maxWidth) return { title: original };
  let candidate = original;
  while (displayWidth(candidate) > maxWidth) {
    let splitAt = -1;
    for (const sep of CHROME_SITE_SEPARATORS) {
      const idx = candidate.lastIndexOf(sep);
      if (idx > splitAt) splitAt = idx;
    }
    if (splitAt <= 0) break;
    const head = candidate.slice(0, splitAt).trimEnd();
    if (displayWidth(head) < CHROME_TITLE_MIN_HEAD_WIDTH) break;
    candidate = head;
  }
  const shortened = truncateByWidth(candidate, maxWidth);
  return shortened === original
    ? { title: original }
    : { title: shortened, fullTitle: original };
};

/** タイトルが分からないときに URL のホストとパス（? と # 以降を除く）を作る（#783）。 */
export const formatChromeFallbackTitle = (
  urlText: string,
  maxWidth = CHROME_TITLE_MAX_WIDTH,
): { title: string; fullTitle?: string } => {
  const parsed = URL.parse(urlText);
  const hostPath = parsed
    ? `${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`
    : urlText;
  const shortened = truncateByWidth(hostPath, maxWidth);
  return shortened === hostPath
    ? { title: hostPath }
    : { title: shortened, fullTitle: hostPath };
};

/** navigate 直後などの URL そのまま・URL 形のタイトルを除外する（#783）。 */
const isUrlLikeTitle = (title: string, urlText: string): boolean => {
  const trimmed = title.trim();
  if (trimmed === "") return true;
  if (/^(?:https?|about|chrome|edge|file):/i.test(trimmed)) return true;
  if (trimmed === urlText) return true;
  const parsed = URL.parse(urlText);
  if (parsed && !/\s/.test(trimmed)) {
    const withoutScheme = urlText.replace(/^https?:\/\//i, "");
    if (
      trimmed === parsed.host ||
      trimmed === `${parsed.host}/` ||
      trimmed.startsWith(`${parsed.host}/`) ||
      trimmed === withoutScheme ||
      trimmed === withoutScheme.replace(/\/$/, "")
    ) {
      return true;
    }
  }
  return false;
};

/** ツール出力（文字列・配列・MCP content）からテキスト断片を集める。 */
const outputTexts = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(outputTexts);
  const rec = recordOf(value);
  if (!rec) return [];
  const texts: string[] = [];
  if (typeof rec.text === "string") texts.push(rec.text);
  if (Array.isArray(rec.content))
    texts.push(...rec.content.flatMap(outputTexts));
  return texts;
};

const TAB_CONTEXT_LINE_RE =
  /^[•*-]\s*tabId\s+(\d+):\s+"(.*)"\s+\("([^"]+)"\)\s*$/;

/** Claude in Chrome ツールの結果に付く `Tab Context:` からタブ一覧を読む（#783）。 */
const tabContextEntries = (
  value: unknown,
): { tabId: number; title: string; url: string }[] => {
  const entries: { tabId: number; title: string; url: string }[] = [];
  for (const text of outputTexts(value)) {
    for (const rawLine of text.split(/\r?\n/)) {
      const match = TAB_CONTEXT_LINE_RE.exec(rawLine.trim());
      if (!match) continue;
      const tabId = Number(match[1]);
      const title = match[2] ?? "";
      const url = match[3] ?? "";
      if (Number.isSafeInteger(tabId) && tabId > 0 && url !== "") {
        entries.push({ tabId, title, url });
      }
    }
  }
  return entries;
};

/** `get_page_text` の結果先頭にある `Title:` / `URL:` の行を読む（#783）。 */
const pageTextHeader = (
  value: unknown,
): { title?: string; url?: string } | undefined => {
  let title: string | undefined;
  let url: string | undefined;
  for (const text of outputTexts(value)) {
    for (const rawLine of text.split(/\r?\n/).slice(0, 12)) {
      const trimmed = rawLine.trim();
      if (trimmed === "" || trimmed.startsWith("Tab Context:")) break;
      const titleMatch = /^Title:\s*(.+)$/.exec(trimmed);
      if (titleMatch?.[1] && title === undefined) {
        title = titleMatch[1].trim();
        continue;
      }
      const urlMatch = /^URL:\s*(https?:\/\/\S+)$/.exec(trimmed);
      if (urlMatch?.[1] && url === undefined) {
        url = urlMatch[1].trim();
      }
    }
  }
  return title === undefined && url === undefined ? undefined : { title, url };
};

// 最後の navigate（ページ操作で開いた場合は初出）の位置にタブごとに 1 行置く。
function chromeChanges(parts: readonly ToolPart[]) {
  const sources = new Map<number, ToolPart>();
  const tabs = new Map<number, { url: string; rawTitle?: string }>();
  const initialTabs = new Set<number>();
  let firstResult = true;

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
    if (part) {
      sources.set(id, part);
      if (data.url === "back" || data.url === "forward") return;
    }
    if (!sources.has(id)) return;
    const previous = tabs.get(id);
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
    const candidateTitle =
      typeof data.title === "string" ? data.title.trim() : "";
    const validTitle = !isUrlLikeTitle(candidateTitle, data.url)
      ? candidateTitle
      : undefined;
    const preservedTitle =
      previous !== undefined &&
      (previous.url === data.url || part === undefined)
        ? previous.rawTitle
        : undefined;
    const rawTitle = validTitle ?? preservedTitle;
    tabs.set(id, {
      url: data.url,
      ...(rawTitle === undefined ? {} : { rawTitle }),
    });
  };
  for (const part of parts) {
    if (part.type !== "dynamic-tool" || part.state !== "output-available")
      continue;
    const toolName = part.toolName ?? "";
    if (!toolName.startsWith("mcp__claude-in-chrome__")) continue;
    if (toolName === "mcp__claude-in-chrome__navigate") {
      update(part.input, part);
    } else if (toolName === "mcp__claude-in-chrome__browser_batch") {
      const actions = recordOf(part.input)?.actions;
      if (Array.isArray(actions)) {
        for (const action of actions) {
          const item = recordOf(action);
          if (
            item?.name === "navigate" ||
            item?.name === "mcp__claude-in-chrome__navigate"
          )
            update(item.input, part);
        }
      }
    }

    const entries = tabContextEntries(part.output);
    for (const { tabId } of entries) {
      if (firstResult) initialTabs.add(tabId);
      else if (!initialTabs.has(tabId) && !sources.has(tabId))
        sources.set(tabId, part);
    }
    const updatedFromJson = new Set<number>();
    if (toolName === "mcp__claude-in-chrome__tabs_context_mcp") {
      for (const tab of availableTabs(part.output)) {
        const id = recordOf(tab)?.tabId;
        if (typeof id === "number") {
          updatedFromJson.add(id);
          if (firstResult) initialTabs.add(id);
        }
        update(tab);
      }
    }
    for (const entry of entries) {
      if (!updatedFromJson.has(entry.tabId)) update(entry);
    }
    firstResult = false;
    if (toolName === "mcp__claude-in-chrome__get_page_text") {
      const inputTabId = recordOf(part.input)?.tabId;
      const header = pageTextHeader(part.output);
      if (typeof inputTabId === "number" && header !== undefined) {
        const existing = tabs.get(inputTabId);
        const url = header.url ?? existing?.url;
        if (url !== undefined) {
          update({ tabId: inputTabId, url, title: header.title ?? "" });
        }
      }
    }
  }
  const changes = new Map<ToolPart, ChromeChange[]>();
  for (const [tabId, part] of sources) {
    const tab = tabs.get(tabId);
    if (!tab) continue;
    const { url, rawTitle } = tab;
    const formatted =
      rawTitle !== undefined
        ? formatChromeTitle(rawTitle)
        : formatChromeFallbackTitle(url);
    const change: ChromeChange = {
      kind: "chrome",
      tabId,
      url,
      title: formatted.title,
      ...(formatted.fullTitle === undefined
        ? {}
        : { fullTitle: formatted.fullTitle }),
    };
    const rows = changes.get(part);
    if (rows) rows.push(change);
    else changes.set(part, [change]);
  }
  return changes;
}
