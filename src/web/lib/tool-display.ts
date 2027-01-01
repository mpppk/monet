import { TASK_TOOL_NAMES, taskToolLabel } from "../../task/tool-names.ts";
import {
  LEGACY_RELATION_GRAPH_TOOL_NAMES,
  WIKI_TOOL_NAMES,
  wikiToolLabel,
} from "../../wiki/tool-names.ts";
import { formatSuggestedTime } from "./date-time.ts";
import { TASK_STATUS_LABELS } from "./task-status.ts";

/** 画面に出すツールの名前（Wiki とタスクのツールは日本語の名前にする）。 */
export const toolLabel = (toolName: string): string =>
  wikiToolLabel(toolName) ?? taskToolLabel(toolName) ?? toolName;

/** ツールの入力から、カードの見出しに出す短い説明を作る。 */
export const summarizeToolInput = (
  toolName: string,
  input: unknown,
): string => {
  if (toolName === TASK_TOOL_NAMES.deleteTask) {
    return "この会話が属するタスクを削除（取り消せません）";
  }
  if (typeof input !== "object" || input === null) {
    return toolName === TASK_TOOL_NAMES.archiveTask ? "アーカイブ" : "";
  }
  const record = input as Record<string, unknown>;
  if (toolName === TASK_TOOL_NAMES.archiveTask) {
    return record.archived === false ? "アーカイブから復元" : "アーカイブ";
  }
  if (toolName === TASK_TOOL_NAMES.snoozeTask) {
    return snoozeSummary(record);
  }
  if (toolName === TASK_TOOL_NAMES.addChecklistItems) {
    return Array.isArray(record.items)
      ? record.items.filter((item) => typeof item === "string").join("、")
      : "";
  }
  if (toolName === TASK_TOOL_NAMES.updateChecklistItem) {
    return checklistItemSummary(record);
  }
  const pick = (...keys: string[]) => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value !== "") {
        return value;
      }
    }
    return "";
  };
  const nestedTitle = () =>
    typeof record.data === "object" &&
    record.data !== null &&
    "title" in record.data &&
    typeof record.data.title === "string"
      ? record.data.title
      : "";
  switch (toolName) {
    case "Bash":
      return pick("command");
    case "Read":
    case "Write":
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return pick("file_path", "notebook_path");
    case "Grep":
    case "Glob":
      return pick("pattern");
    case "WebFetch":
      return pick("url");
    case "WebSearch":
      return pick("query");
    case "Task":
    case "Agent":
      return pick("description", "prompt");
    case WIKI_TOOL_NAMES.listPages:
      return "";
    case WIKI_TOOL_NAMES.readPage:
    case WIKI_TOOL_NAMES.editPage:
      return pick("id");
    case WIKI_TOOL_NAMES.createPage: {
      // 作成先が分かるように添える（#456、#550）
      const title = pick("title");
      if (record.scope === "task") return `${title}（タスク限定ノート）`;
      if (record.scope === "task_wiki") return `${title}（タスク限定 Wiki）`;
      if (record.scope === "environment_wiki") return `${title}（環境の Wiki）`;
      return title;
    }
    case WIKI_TOOL_NAMES.updatePage:
      return pick("title", "id");
    case WIKI_TOOL_NAMES.listVisualizations:
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.listGraphs:
      return pick("noteId");
    case WIKI_TOOL_NAMES.readVisualization:
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.readGraph:
      return pick("id");
    case WIKI_TOOL_NAMES.createVisualization:
    case WIKI_TOOL_NAMES.updateVisualization:
    case WIKI_TOOL_NAMES.deleteVisualization:
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.createGraph:
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.editGraph:
    case LEGACY_RELATION_GRAPH_TOOL_NAMES.deleteGraph:
      return pick("title") || nestedTitle() || pick("id");
    default:
      return pick("description", "file_path", "command", "url", "query");
  }
};

export type DiffLine = { kind: "removed" | "added" | "context"; text: string };

/**
 * Edit ツールの old_string / new_string を簡易的な差分にする。
 * 共通の先頭・末尾の行は context、間を removed / added として並べる。
 */
export const simpleDiff = (before: string, after: string): DiffLine[] => {
  const a = before.split("\n");
  const b = after.split("\n");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) {
    start += 1;
  }
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  return [
    ...a.slice(0, start).map((text) => ({ kind: "context" as const, text })),
    ...a.slice(start, endA).map((text) => ({ kind: "removed" as const, text })),
    ...b.slice(start, endB).map((text) => ({ kind: "added" as const, text })),
    ...a.slice(endA).map((text) => ({ kind: "context" as const, text })),
  ];
};

/** 長い出力を省略する。省略したかどうかも返す。 */
export const truncate = (
  text: string,
  max: number,
): { text: string; truncated: boolean } =>
  text.length > max
    ? { text: text.slice(0, max), truncated: true }
    : { text, truncated: false };

/** ツールの出力（JSON 値）を表示用の文字列にする。 */
export const outputToText = (output: unknown): string =>
  typeof output === "string" ? output : JSON.stringify(output, null, 2);

const RELATION_GRAPH_URL_RE =
  /^\/t\/[^/\s]+\/(?:wiki|environment-wiki)\/[^?\s]+\?graph=[^&\s#]+$/;

const RELATION_GRAPH_LINK_TOOLS = new Set<string>([
  WIKI_TOOL_NAMES.createVisualization,
  WIKI_TOOL_NAMES.updateVisualization,
  WIKI_TOOL_NAMES.readVisualization,
  LEGACY_RELATION_GRAPH_TOOL_NAMES.createGraph,
  LEGACY_RELATION_GRAPH_TOOL_NAMES.editGraph,
  LEGACY_RELATION_GRAPH_TOOL_NAMES.readGraph,
]);

const RELATION_GRAPH_EDITED_TOOLS = new Set<string>([
  WIKI_TOOL_NAMES.createVisualization,
  WIKI_TOOL_NAMES.updateVisualization,
  LEGACY_RELATION_GRAPH_TOOL_NAMES.createGraph,
  LEGACY_RELATION_GRAPH_TOOL_NAMES.editGraph,
]);

/** 図ツールの出力 JSON から、対象の関係図を開く内部リンクを取り出す。 */
export const extractRelationGraphLink = (
  toolName: string,
  output: unknown,
): { url: string; title?: string } | undefined => {
  if (!RELATION_GRAPH_LINK_TOOLS.has(toolName)) return undefined;
  const parseObject = (value: unknown): Record<string, unknown> | undefined => {
    if (typeof value === "string") {
      try {
        const parsed: unknown = JSON.parse(value);
        return typeof parsed === "object" && parsed !== null
          ? (parsed as Record<string, unknown>)
          : undefined;
      } catch {
        return undefined;
      }
    }
    if (Array.isArray(value)) {
      for (const entry of value) {
        if (
          typeof entry === "object" &&
          entry !== null &&
          "text" in entry &&
          typeof entry.text === "string"
        ) {
          const parsed = parseObject(entry.text);
          if (parsed !== undefined) return parsed;
        }
      }
      return undefined;
    }
    if (typeof value === "object" && value !== null) {
      const record = value as Record<string, unknown>;
      if ("url" in record) return record;
      if ("content" in record) return parseObject(record.content);
    }
    return undefined;
  };
  const record = parseObject(output);
  if (record === undefined) return undefined;
  const url = typeof record.url === "string" ? record.url : undefined;
  if (url === undefined || !RELATION_GRAPH_URL_RE.test(url)) return undefined;
  const title =
    typeof record.title === "string" && record.title.trim() !== ""
      ? record.title.trim()
      : undefined;
  return title === undefined ? { url } : { url, title };
};

/** 回答内の作成・編集ツール結果から、重複を除いた関係図リンクを取り出す。 */
export const collectEditedRelationGraphLinks = (
  parts: readonly {
    type: string;
    toolName?: string;
    state?: string;
    output?: unknown;
  }[],
): { url: string; title?: string }[] => {
  const byUrl = new Map<string, { url: string; title?: string }>();
  for (const part of parts) {
    if (
      part.type !== "dynamic-tool" ||
      part.state !== "output-available" ||
      part.toolName === undefined ||
      !RELATION_GRAPH_EDITED_TOOLS.has(part.toolName)
    ) {
      continue;
    }
    const link = extractRelationGraphLink(part.toolName, part.output);
    if (link !== undefined) byUrl.set(link.url, link);
  }
  return [...byUrl.values()];
};

/** スヌーズのツール（#458）の見出し。例: 「12/11（金）12:00 までスヌーズ（終了後: 進行中）」。 */
const snoozeSummary = (record: Record<string, unknown>): string => {
  if (record.cancel === true) return "スヌーズを解除";
  const until =
    typeof record.until === "string" ? new Date(record.until) : undefined;
  if (until === undefined || !Number.isFinite(until.getTime())) {
    return "スヌーズ";
  }
  const status = record.resume_status;
  const after =
    typeof status === "string" && status in TASK_STATUS_LABELS
      ? TASK_STATUS_LABELS[status as keyof typeof TASK_STATUS_LABELS]
      : "スヌーズ前の状態";
  return `${formatSuggestedTime(until)} までスヌーズ（終了後: ${after}）`;
};

/** チェック項目の更新（#501）の見出し。例: 「チェックを付ける」「本文を「…」に変える」。 */
const checklistItemSummary = (record: Record<string, unknown>): string =>
  [
    record.done === true
      ? "チェックを付ける"
      : record.done === false
        ? "チェックを外す"
        : undefined,
    typeof record.text === "string" && record.text.trim() !== ""
      ? `本文を「${record.text.trim()}」に変える`
      : undefined,
  ]
    .filter((part) => part !== undefined)
    .join("・");
