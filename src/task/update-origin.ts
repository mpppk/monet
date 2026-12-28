/** タスクの状態・進捗メモなどの、更新の経路。 */
export const TASK_UPDATE_SOURCES = [
  "task_screen",
  "kanban",
  /** コマンドパレットの「進捗の状態を変更…」（#372）。 */
  "command_palette",
  "mcp",
  "chat",
  "snooze",
  "auto",
] as const;
export type TaskUpdateSource = (typeof TASK_UPDATE_SOURCES)[number];

/**
 * 更新の出どころ。chatId は、会話のツールからの更新ならその会話、
 * CoS からの委任の開始に合わせた自動の更新（#1256）なら依頼元の CoS の会話。
 */
export type TaskUpdateOrigin = {
  source: TaskUpdateSource;
  editedBy?: string | undefined;
  chatId?: string | undefined;
  /** 変更の理由（コマンドパレットやツールで指定したとき。#391）。 */
  reason?: string | undefined;
};

/** 利用者が画面で変えたか。 */
export const isUserUpdate = ({ source }: TaskUpdateOrigin): boolean =>
  source === "task_screen" ||
  source === "kanban" ||
  source === "command_palette";
