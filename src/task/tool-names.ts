export const EVALUATION_FILE_APPROVAL = "mcp__task__read_evaluation_input_file";
export const hasEvaluationFiles = (input: Record<string, unknown>) =>
  typeof input.question_file === "string" ||
  typeof input.expected_file === "string";
/**
 * Claude がタスクの進捗と関連リンクを読み書きするツールの名前（#187）。
 * サーバと Web UI の両方で使うので、ほかに依存しない。
 */

/** MCP サーバの名前。ツール名は `mcp__task__<ツール>` になる。 */
export const TASK_MCP_SERVER_NAME = "task";

const toolName = (name: string) => `mcp__${TASK_MCP_SERVER_NAME}__${name}`;

/** Claude が使うタスクのツールの名前（canUseTool・ツールの表示に届く名前）。 */
export const TASK_TOOL_NAMES = {
  listEvaluationCases: toolName("list_evaluation_cases"),
  getEvaluationCase: toolName("get_evaluation_case"),
  previewEvaluationCase: toolName("preview_evaluation_case"),
  deleteEvaluationCase: toolName("delete_evaluation_case"),
  saveEvaluationCase: toolName("save_evaluation_case"),
  listEvaluationSets: toolName("list_evaluation_sets"),
  getEvaluationSet: toolName("get_evaluation_set"),
  createEvaluationSet: toolName("create_evaluation_set"),
  updateEvaluationSet: toolName("update_evaluation_set"),
  addEvaluationSetCases: toolName("add_evaluation_set_cases"),
  removeEvaluationSetCases: toolName("remove_evaluation_set_cases"),
  deleteEvaluationSet: toolName("delete_evaluation_set"),
  previewEvaluationSetRun: toolName("preview_evaluation_set_run"),
  runEvaluationSet: toolName("run_evaluation_set"),
  listEvaluationRuns: toolName("list_evaluation_runs"),
  getEvaluationRun: toolName("get_evaluation_run"),
  cosTasks: toolName("cos_tasks"),
  proposeWork: toolName("propose_work"),
  startThread: toolName("start_thread"),
  sendToThread: toolName("send_to_thread"),
  listSideChats: toolName("list_side_chats"),
  readThread: toolName("read_thread"),
  waitThread: toolName("wait_thread"),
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
  TASK_TOOL_NAMES.listEvaluationCases,
  TASK_TOOL_NAMES.getEvaluationCase,
  TASK_TOOL_NAMES.listEvaluationSets,
  TASK_TOOL_NAMES.getEvaluationSet,
  TASK_TOOL_NAMES.previewEvaluationSetRun,
  TASK_TOOL_NAMES.listEvaluationRuns,
  TASK_TOOL_NAMES.getEvaluationRun,
  TASK_TOOL_NAMES.cosTasks,
  TASK_TOOL_NAMES.listSideChats,
  TASK_TOOL_NAMES.readThread,
  TASK_TOOL_NAMES.waitThread,
  TASK_TOOL_NAMES.getTask,
  TASK_TOOL_NAMES.listTasks,
  TASK_TOOL_NAMES.listEnvironments,
  TASK_TOOL_NAMES.readTask,
  TASK_TOOL_NAMES.readTasks,
  TASK_TOOL_NAMES.listRoutines,
  TASK_TOOL_NAMES.listTaskThreads,
  TASK_TOOL_NAMES.listThreads,
];

/** 評価の制御ツールは評価の再実行時に記録スタブとしても公開しない。 */
const evaluationControlNames = [
  EVALUATION_FILE_APPROVAL,
  TASK_TOOL_NAMES.listEvaluationCases,
  TASK_TOOL_NAMES.getEvaluationCase,
  TASK_TOOL_NAMES.previewEvaluationCase,
  TASK_TOOL_NAMES.deleteEvaluationCase,
  TASK_TOOL_NAMES.saveEvaluationCase,
  TASK_TOOL_NAMES.listEvaluationSets,
  TASK_TOOL_NAMES.getEvaluationSet,
  TASK_TOOL_NAMES.createEvaluationSet,
  TASK_TOOL_NAMES.updateEvaluationSet,
  TASK_TOOL_NAMES.addEvaluationSetCases,
  TASK_TOOL_NAMES.removeEvaluationSetCases,
  TASK_TOOL_NAMES.deleteEvaluationSet,
  TASK_TOOL_NAMES.previewEvaluationSetRun,
  TASK_TOOL_NAMES.runEvaluationSet,
  TASK_TOOL_NAMES.listEvaluationRuns,
  TASK_TOOL_NAMES.getEvaluationRun,
];
const evaluationControlTools = new Set(
  evaluationControlNames.flatMap((name) => [
    name,
    name.replace(`mcp__${TASK_MCP_SERVER_NAME}__`, ""),
  ]),
);
export const isEvaluationControlTool = (name: string) =>
  evaluationControlTools.has(name);

/** 画面に出す、タスクのツールの名前。タスクのツールでなければ undefined。 */
export const taskToolLabel = (name: string): string | undefined => {
  switch (name) {
    case EVALUATION_FILE_APPROVAL:
      return "評価ケースの入力ファイルを読む";
    case TASK_TOOL_NAMES.listEvaluationCases:
      return "評価ケースを一覧する";
    case TASK_TOOL_NAMES.getEvaluationCase:
      return "評価ケースを読む";
    case TASK_TOOL_NAMES.previewEvaluationCase:
      return "評価ケースの保存内容を確認する";
    case TASK_TOOL_NAMES.deleteEvaluationCase:
      return "評価ケースと実行記録を削除する";
    case TASK_TOOL_NAMES.saveEvaluationCase:
      return "評価ケースを保存する";
    case TASK_TOOL_NAMES.listEvaluationSets:
      return "評価セットを一覧する";
    case TASK_TOOL_NAMES.getEvaluationSet:
      return "評価セットの設定とケースを読む";
    case TASK_TOOL_NAMES.createEvaluationSet:
      return "評価セットを作成する";
    case TASK_TOOL_NAMES.updateEvaluationSet:
      return "評価セットの設定を更新する";
    case TASK_TOOL_NAMES.addEvaluationSetCases:
      return "評価セットにケースを追加する";
    case TASK_TOOL_NAMES.removeEvaluationSetCases:
      return "評価セットからケースを外す";
    case TASK_TOOL_NAMES.deleteEvaluationSet:
      return "評価セットを削除する";
    case TASK_TOOL_NAMES.previewEvaluationSetRun:
      return "評価の呼び出し回数を確認する";
    case TASK_TOOL_NAMES.runEvaluationSet:
      return "評価セットを実行する";
    case TASK_TOOL_NAMES.listEvaluationRuns:
      return "評価の実行を一覧する";
    case TASK_TOOL_NAMES.getEvaluationRun:
      return "評価の実行結果を読む";
    case TASK_TOOL_NAMES.cosTasks:
      return "環境内のタスクと進捗を確認する";
    case TASK_TOOL_NAMES.proposeWork:
      return "CoSの推奨アクションを作る";
    case TASK_TOOL_NAMES.startThread:
      return "スレッドを作って質問する";
    case TASK_TOOL_NAMES.sendToThread:
      return "スレッドに質問する";
    case TASK_TOOL_NAMES.listSideChats:
      return "サイドチャットを探す";
    case TASK_TOOL_NAMES.readThread:
      return "スレッドを読む";
    case TASK_TOOL_NAMES.waitThread:
      return "スレッドの回答を待つ";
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
 * タスク管理スレッドだけに渡す、任意のタスクの進捗を読み書きするツールのサーバの名前（#372）。
 * ツール名は `mcp__task_manager__<ツール>` になる。
 */
export const TASK_MANAGER_MCP_SERVER_NAME = "task_manager";

const managerToolName = (name: string) =>
  `mcp__${TASK_MANAGER_MCP_SERVER_NAME}__${name}`;

/** タスク管理スレッドのツールの名前（#372）。 */
export const TASK_MANAGER_TOOL_NAMES = {
  getTask: managerToolName("get_task"),
  updateTask: managerToolName("update_task"),
} as const;

/** タスク管理スレッドのツールのうち、承認なしで使える読むだけのツール。 */
export const TASK_MANAGER_READ_TOOL_NAMES: readonly string[] = [
  TASK_MANAGER_TOOL_NAMES.getTask,
];
