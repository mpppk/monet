/**
 * monet のスレッドに渡す、タスクのツールの MCP サーバ（`mcp__task__*`）。
 *
 * - タスクに属する会話: 所属タスクを読み書きするツール（#187、tools.ts）と、monet 全体のタスクを
 *   一覧・作成するツール（#436）
 * - タスクに属さない会話: monet 全体のタスクを一覧・作成するツールだけ
 *
 * 一覧・作成の処理は Claude Desktop 向けの MCP サーバ（`monet mcp`、#212）と同じもの
 * （createDesktopToolHandlers）を使い、入力の検証と保存の処理をそろえる。
 */
import {
  createSdkMcpServer,
  type McpServerConfig,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import {
  createTaskFields,
  listTasksFields,
  toCallToolResult,
} from "../mcp/desktop-server.ts";
import {
  createDesktopToolHandlers,
  type DesktopToolDeps,
  type DesktopToolError,
} from "../mcp/desktop-tools.ts";
import { TASK_MCP_SERVER_NAME } from "./tool-names.ts";
import {
  createTaskToolHandlers,
  TASK_GLOBAL_TOOL_INSTRUCTIONS,
  TASK_TOOL_INSTRUCTIONS,
  taskScopedTools,
} from "./tools.ts";

export type ChatTaskToolDeps = Omit<DesktopToolDeps, "wikiToolHint">;

type CreateTaskInput = Parameters<
  ReturnType<typeof createDesktopToolHandlers>["createTask"]
>[0];

/** monet 全体のタスクを一覧・作成するツールの処理（#436）。 */
export const createGlobalTaskToolHandlers = (
  deps: ChatTaskToolDeps,
  /** 会話が属するタスク（無ければ null）。create_task の環境の既定に使う。 */
  taskId: string | null,
) => {
  // monet のスレッドには Wiki を読むツール（list_pages など）が無いので、その案内は出さない
  const handlers = createDesktopToolHandlers({ ...deps, wikiToolHint: false });

  /** 会話が属するタスクの環境。タスクに属さない・見つからない・環境が無いときは undefined。 */
  const environmentOfChatTask = (): string | undefined => {
    if (taskId === null) return undefined;
    const task = deps.tasks.getTask(taskId);
    return Result.isSuccess(task)
      ? (task.value.environmentId ?? undefined)
      : undefined;
  };

  return {
    listTasks: (input: {
      query?: string | undefined;
      status?: Parameters<typeof handlers.listTasks>[0]["status"];
      environment_id?: string | undefined;
    }): Result.Result<string, DesktopToolError> => handlers.listTasks(input),

    listEnvironments: (): Result.Result<string, DesktopToolError> =>
      handlers.listEnvironments(),

    /**
     * タスクを作る。タスクに属する会話で環境（environment_id・directory）を省いたら、その会話のタスクと
     * 同じ環境に作る（同じ名前の環境と Wiki を新しく作らない）。タスクに属さない会話では `monet mcp` と同じ。
     */
    createTask: (
      input: CreateTaskInput,
    ): Result.Result<string, DesktopToolError> => {
      const environmentId =
        input.environment_id === undefined && input.directory === undefined
          ? environmentOfChatTask()
          : undefined;
      return handlers.createTask(
        environmentId === undefined
          ? input
          : { ...input, environment_id: environmentId },
      );
    },
  };
};

export type GlobalTaskToolHandlers = ReturnType<
  typeof createGlobalTaskToolHandlers
>;

/** monet 全体のタスクを一覧・作成するツール（#436）。 */
const globalTaskTools = (handlers: GlobalTaskToolHandlers, inTask: boolean) => [
  tool(
    "list_tasks",
    "monet のタスク（名前・task_id・状態・完了期限・環境）を返す。query（タスク名か環境名の部分一致）・status（状態）・environment_id（環境）で絞り込める。指定した条件をすべて満たすタスクだけを返す。",
    listTasksFields,
    async (args) => toCallToolResult(handlers.listTasks(args)),
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "list_environments",
    "monet の環境（名前・environment_id・参照する Wiki・タスク数・ディレクトリ）を返す。create_task で既存の環境を選ぶときに使う。",
    {},
    async () => toCallToolResult(handlers.listEnvironments()),
    { annotations: { readOnlyHint: true } },
  ),
  tool(
    "create_task",
    [
      "monet にタスクを作る。environment_id を指定するとその環境に入れる。",
      inTask
        ? "environment_id と directory を省くと、この会話のタスクと同じ環境に入れる。directory を指定すると、タスクと同じ名前の環境と Wiki を新しく作る。"
        : "指定しなければ、タスクと同じ名前の環境と Wiki を新しく作る（作業ディレクトリは directory、既定はホームディレクトリ）。",
      "状態・進捗メモ・ゴール・完了期限・関連リンク・タグも一緒に指定できる（省略した項目は初期値）。値のどれかが不正なら、タスクは作らずにエラーを返す。結果に task_id と、追加した関連リンクの id を返す。",
    ].join(""),
    createTaskFields,
    async (args) => toCallToolResult(handlers.createTask(args)),
  ),
];

/** タスクのツールを持つ in-process の MCP サーバ。query() の mcpServers に渡す。 */
export const createChatTaskMcpServer = (
  deps: ChatTaskToolDeps,
  scope: { taskId: string | null; chatId?: string | undefined },
): McpServerConfig => {
  const global = createGlobalTaskToolHandlers(deps, scope.taskId);
  return createSdkMcpServer({
    name: TASK_MCP_SERVER_NAME,
    version: "1.0.0",
    instructions:
      scope.taskId === null
        ? TASK_GLOBAL_TOOL_INSTRUCTIONS
        : TASK_TOOL_INSTRUCTIONS,
    // ツール検索で後回しにせず、いつでも使えるようにする
    alwaysLoad: true,
    tools: [
      ...(scope.taskId === null
        ? []
        : taskScopedTools(
            createTaskToolHandlers(deps, scope.taskId, {
              source: "chat",
              chatId: scope.chatId,
            }),
          )),
      ...globalTaskTools(global, scope.taskId !== null),
    ],
  });
};

/** 会話に渡すタスクのツールの MCP サーバ（生成のたびに作る）。 */
export const createTaskToolServers =
  (deps: ChatTaskToolDeps) =>
  (scope: {
    /** 会話が属するタスク。属さない会話では null（一覧・作成のツールだけを渡す）。 */
    taskId: string | null;
    /** 会話の id（その会話のツールからの更新として、タスクの更新イベントに載せる。#313）。 */
    chatId?: string;
  }): Record<string, McpServerConfig> => ({
    [TASK_MCP_SERVER_NAME]: createChatTaskMcpServer(deps, scope),
  });

export type TaskToolServers = ReturnType<typeof createTaskToolServers>;
