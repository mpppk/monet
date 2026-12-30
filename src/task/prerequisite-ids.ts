/**
 * 前提タスクの一覧の読み書き。前提が 1 件だけだった頃の値（文字列か null）も一覧として読む。
 * サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** 前提に指定できるタスクの数。 */
export const MAX_PREREQUISITES = 100;

export type SavedIds = string | null | undefined | readonly string[];

/** 保存した値を、重複の無い一覧にする。 */
export const toIds = (value: SavedIds): string[] => [
  ...new Set(value == null ? [] : typeof value === "string" ? [value] : value),
];

/** 提案に付いた前提タスク。 */
export const prerequisitesOf = (proposal: {
  after_task_id?: string | undefined;
  after_task_ids?: readonly string[] | undefined;
}): string[] => toIds(proposal.after_task_ids ?? proposal.after_task_id);

/** 並びだけの違いは、同じ前提とみなす。 */
export const sameIds = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((id) => b.includes(id));
