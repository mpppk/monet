/**
 * Claude がタスクの進捗と関連リンクを読み書きするツールの名前（#187）。
 * サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** MCP サーバの名前。ツール名は `mcp__task__<ツール>` になる。 */
export const TASK_MCP_SERVER_NAME = "task";

const toolName = (name: string) => `mcp__${TASK_MCP_SERVER_NAME}__${name}`;

/** Claude が使うタスクのツールの名前（canUseTool・ツールの表示に届く名前）。 */
export const TASK_TOOL_NAMES = {
  cosTasks: toolName("cos_tasks"),
  proposeWork: toolName("propose_work"),
  /** CoS から依頼を受けた担当の、前提待ちの登録。 */
  waitForPrerequisites: toolName("wait_for_prerequisites"),
  startThread: toolName("start_thread"),
  sendToThread: toolName("send_to_thread"),
  /** 担当の一時停止中の予約の再開（CoS だけ）。 */
  resumeQueues: toolName("resume_queues"),
  listSideChats: toolName("list_side_chats"),
  readThread: toolName("read_thread"),
  waitThread: toolName("wait_thread"),
  searchLinks: toolName("search_links"),
  getTask: toolName("get_task"),
  updateTask: toolName("update_task"),
  updateTasks: toolName("update_tasks"),
  addLink: toolName("add_link"),
  updateLink: toolName("update_link"),
  /** 関連リンクの削除（#540）。 */
  removeLink: toolName("remove_link"),
  /** チェック項目の追加（#501）。 */
  addChecklistItems: toolName("add_checklist_items"),
  /** チェック項目のチェック・本文の変更（#501）。 */
  updateChecklistItem: toolName("update_checklist_item"),
  /** チェック項目の削除（CoS だけ。#1237）。 */
  removeChecklistItem: toolName("remove_checklist_item"),
  archiveTask: toolName("archive_task"),
  createRoutine: toolName("create_routine"),
  updateRoutine: toolName("update_routine"),
  runRoutineNow: toolName("run_routine_now"),
  retryRoutine: toolName("retry_routine"),
  listRoutines: toolName("list_routines"),
  deleteRoutine: toolName("delete_routine"),
  deleteTask: toolName("delete_task"),
  /** 所属タスクのスヌーズの設定・解除（#458）。 */
  snoozeTask: toolName("snooze_task"),
  /** monet 全体のタスクの一覧（#436。タスクに属さない会話にも渡す）。 */
  listTasks: toolName("list_tasks"),
  /** monet の環境の一覧（#436）。 */
  listEnvironments: toolName("list_environments"),
  /** タスクの作成（#436）。 */
  createTask: toolName("create_task"),
  createTasks: toolName("create_tasks"),
  /** task_id を指定して、ほかのタスクの詳細を読む（#497。読むだけ）。 */
  readTasks: toolName("read_tasks"),
  readTask: toolName("read_task"),
  listTaskThreads: toolName("list_task_threads"),
  listThreads: toolName("list_threads"),
  /** 今のスレッドを既存のタスクに移す（#494。タスクに属さない会話だけ）。 */
  moveThreadToTask: toolName("move_thread_to_task"),
} as const;

/** 承認なしで使える、読むだけのツール。 */
export const TASK_READ_TOOL_NAMES: readonly string[] = [
  TASK_TOOL_NAMES.cosTasks,
  TASK_TOOL_NAMES.listSideChats,
  TASK_TOOL_NAMES.readThread,
  TASK_TOOL_NAMES.waitThread,
  TASK_TOOL_NAMES.getTask,
  TASK_TOOL_NAMES.searchLinks,
  TASK_TOOL_NAMES.listTasks,
  TASK_TOOL_NAMES.listEnvironments,
  TASK_TOOL_NAMES.readTask,
  TASK_TOOL_NAMES.readTasks,
  TASK_TOOL_NAMES.listRoutines,
  TASK_TOOL_NAMES.listTaskThreads,
  TASK_TOOL_NAMES.listThreads,
];

/**
 * 達成済みの提案を一覧から外すだけの呼び出しか（#1347）。自動の知らせへの回答では承認を待てないので、
 * これだけは承認なしで通す。根拠はサーバで確かめ（cos-achieved.ts）、利用者が元に戻せる。
 */
export const isTidyCall = (name: string, input: Record<string, unknown>) =>
  name === TASK_TOOL_NAMES.proposeWork &&
  input.achieved != null &&
  Object.keys(input).every((key) =>
    ["proposal_id", "withdraw_reason", "achieved"].includes(key),
  );

/** 画面に出す、タスクのツールの名前。タスクのツールでなければ undefined。 */
export const taskToolLabel = (name: string): string | undefined => {
  switch (name) {
    case TASK_TOOL_NAMES.cosTasks:
      return "環境内のタスクと提案を確認する";
    case TASK_TOOL_NAMES.proposeWork:
      return "CoSの推奨アクションを作る・変更する";
    case TASK_TOOL_NAMES.waitForPrerequisites:
      return "前提タスクの完了を待つ";
    case TASK_TOOL_NAMES.startThread:
      return "スレッドを作って質問する";
    case TASK_TOOL_NAMES.sendToThread:
      return "スレッドに質問する";
    case TASK_TOOL_NAMES.resumeQueues:
      return "会話の予約を再開する";
    case TASK_TOOL_NAMES.listSideChats:
      return "サイドチャットを探す";
    case TASK_TOOL_NAMES.readThread:
      return "スレッドを読む";
    case TASK_TOOL_NAMES.waitThread:
      return "スレッドの回答を待つ";
    case TASK_TOOL_NAMES.searchLinks:
      return "タスク: 関連リンクを検索する";
    case TASK_TOOL_NAMES.getTask:
      return "タスク: 情報を読む";
    case TASK_TOOL_NAMES.updateTask:
    case TASK_TOOL_NAMES.updateTasks:
      return "タスク: 進捗を更新";
    case TASK_TOOL_NAMES.addLink:
      return "タスク: 関連リンクを追加";
    case TASK_TOOL_NAMES.updateLink:
      return "タスク: 関連リンクを編集";
    case TASK_TOOL_NAMES.removeLink:
      return "タスク: 関連リンクを削除";
    case TASK_TOOL_NAMES.addChecklistItems:
      return "タスク: チェック項目を追加";
    case TASK_TOOL_NAMES.updateChecklistItem:
      return "タスク: チェック項目を更新";
    case TASK_TOOL_NAMES.removeChecklistItem:
      return "タスク: チェック項目を削除";
    case TASK_TOOL_NAMES.archiveTask:
      return "タスク: アーカイブ";
    case TASK_TOOL_NAMES.createRoutine:
      return "ルーティン: 作成";
    case TASK_TOOL_NAMES.updateRoutine:
      return "ルーティン: 更新";
    case TASK_TOOL_NAMES.runRoutineNow:
      return "ルーティン: 今すぐ実行";
    case TASK_TOOL_NAMES.retryRoutine:
      return "ルーティン: 再実行";
    case TASK_TOOL_NAMES.listRoutines:
      return "ルーティン: 一覧を読む";
    case TASK_TOOL_NAMES.deleteRoutine:
      return "ルーティン: 削除";
    case TASK_TOOL_NAMES.deleteTask:
      return "タスク: 削除";
    case TASK_TOOL_NAMES.snoozeTask:
      return "タスク: スヌーズ";
    case TASK_TOOL_NAMES.listTasks:
      return "タスク: 一覧を読む";
    case TASK_TOOL_NAMES.listEnvironments:
      return "タスク: 環境の一覧を読む";
    case TASK_TOOL_NAMES.createTask:
      return "タスク: 作成";
    case TASK_TOOL_NAMES.createTasks:
      return "タスク: 一括作成";
    case TASK_TOOL_NAMES.readTasks:
    case TASK_TOOL_NAMES.readTask:
      return "タスク: ほかのタスクを読む";
    case TASK_TOOL_NAMES.listTaskThreads:
      return "タスク: スレッドの作業サマリを読む";
    case TASK_TOOL_NAMES.listThreads:
      return "タスク: スレッドを探す";
    case TASK_TOOL_NAMES.moveThreadToTask:
      return "タスク: スレッドを移す";
    case TASK_MANAGER_TOOL_NAMES.getTask:
      return "タスク管理: 情報を読む";
    case TASK_MANAGER_TOOL_NAMES.updateTask:
      return "タスク管理: 進捗を更新";
    default:
      return undefined;
  }
};

/**
 * 廃止したタスク管理スレッドだけに渡していたツール（#372。#1243 で廃止）。
 * これまでの履歴に残る呼び出しを、名前で表示するためだけに残す。
 */
const TASK_MANAGER_TOOL_NAMES = {
  getTask: "mcp__task_manager__get_task",
  updateTask: "mcp__task_manager__update_task",
} as const;
