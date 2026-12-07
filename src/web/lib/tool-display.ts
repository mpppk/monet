import { TASK_TOOL_NAMES, taskToolLabel } from "../../task/tool-names.ts";
import { WIKI_TOOL_NAMES, wikiToolLabel } from "../../wiki/tool-names.ts";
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
