import type { LanguageModelV4 } from "@ai-sdk/provider";
import {
  type CanUseTool,
  createSdkMcpServer,
  type McpSdkServerConfigWithInstance,
  tool,
} from "@anthropic-ai/claude-agent-sdk";
import type { Tool as CopilotTool } from "@microsoft/copilot-sdk";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { generateText } from "ai";
import * as z from "zod";
import { buildBranchTranscript } from "../chat/branch-merge.ts";
import { pendingContext } from "../chat/branch-summary.ts";
import {
  isReadInWorkspace,
  PATH_READ_TOOLS,
  type Workspace,
} from "../chat/read-scope.ts";
import type {
  AgentId,
  ChatRow,
  MessageRow,
  RoutineRow,
  RoutineRunRow,
} from "../db/schema.ts";
import type { CodexEvaluationTool } from "../provider/codex/codex-language-model.ts";
import { PROVIDER_NAME } from "../provider/index.ts";
import {
  TASK_MCP_SERVER_NAME,
  TASK_READ_TOOL_NAMES,
  TASK_TOOL_NAMES,
} from "../task/tool-names.ts";
import {
  WIKI_MCP_SERVER_NAME,
  WIKI_READ_TOOL_NAMES,
} from "../wiki/tool-names.ts";

export const WATCH_MCP_SERVER_NAME = "watch";
export const FINISH_WATCH_CHECK_TOOL = `mcp__${WATCH_MCP_SERVER_NAME}__finish_watch_check`;

export class WatchCheckError extends ErrorFactory({
  name: "WatchCheckError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

export const finishWatchCheckInput = z.object({
  met: z
    .boolean()
    .describe("監視条件を満たしたか。満たしたら true、まだなら false。"),
  summary: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe(
      "確認結果の簡潔な要約。条件達成時は元スレッドの記録カードに表示される。",
    ),
  evidence: z
    .string()
    .trim()
    .max(4000)
    .optional()
    .describe("確認した根拠や補足（任意）。"),
});

export type WatchCheckOutcome = z.infer<typeof finishWatchCheckInput>;

export type WatchCheckParams = {
  routine: RoutineRow;
  run: RoutineRunRow;
  targetChat: ChatRow;
  history: readonly MessageRow[];
  cwd: string;
  additionalDirectories: readonly string[];
  prompt: string;
};

export type WatchCheckRunner = (
  params: WatchCheckParams,
) => Promise<Result.Result<WatchCheckOutcome, WatchCheckError>>;

export const WATCH_SYSTEM_PROMPT = [
  "これはスレッドに紐づくバックグラウンドの監視チェックです。元スレッドの会話履歴や未読状態を汚さずに、条件の確認だけを行います。",
  "1. 指示された監視条件を、利用可能な読み取りツールで確認してください。",
  "2. 確認が終わったら、必ず `finish_watch_check` ツールを 1 回だけ呼び出して結果を返してください（`met`: 条件を達成していれば true / 未達成なら false、`summary`: 結果の要約、`evidence`: 根拠や詳細）。",
  "3. 条件未達成（`met: false`）のときは、タスクの状態を変更しないでください。",
  "4. 条件達成（`met: true`）のときに依頼内容へタスク進捗の更新が含まれている場合は、必要に応じてタスク更新ツールで更新したうえで `finish_watch_check` を呼んでください。",
  "5. ファイルの書き換え、シェルコマンド実行、外部への投稿・送信など副作用のある操作は行わないでください。",
].join("\n");

const WATCH_ALLOWED_TASK_WRITE_TOOLS: ReadonlySet<string> = new Set([
  TASK_TOOL_NAMES.updateTask,
  TASK_TOOL_NAMES.updateTasks,
  TASK_TOOL_NAMES.addChecklistItems,
  TASK_TOOL_NAMES.updateChecklistItem,
  TASK_TOOL_NAMES.addLink,
  TASK_TOOL_NAMES.snoozeTask,
]);

const WATCH_ALLOWED_BASE_TOOLS: ReadonlySet<string> = new Set([
  FINISH_WATCH_CHECK_TOOL,
  "WebSearch",
  ...TASK_READ_TOOL_NAMES,
  ...WIKI_READ_TOOL_NAMES,
  ...WATCH_ALLOWED_TASK_WRITE_TOOLS,
]);

const DESTRUCTIVE_MCP_PATTERN =
  /(^|[_-])(post|send|create|write|edit|update|delete|remove|archive|reply|react|publish|merge|close|push|run|exec|trigger|set|add|put|patch|approve|reject|submit|cancel|start|stop)([_-]|$)/i;

const isReadOnlyExternalMcpTool = (toolName: string): boolean => {
  if (!toolName.startsWith("mcp__")) return false;
  const parts = toolName.split("__");
  if (parts.length < 3) return false;
  const server = parts[1];
  if (
    server === TASK_MCP_SERVER_NAME ||
    server === WIKI_MCP_SERVER_NAME ||
    server === WATCH_MCP_SERVER_NAME ||
    server === "task_manager"
  ) {
    return false;
  }
  const action = parts.slice(2).join("__");
  return !DESTRUCTIVE_MCP_PATTERN.test(action);
};

/** 監視チェック用の canUseTool ガード。finish_watch_check・ワークスペース内参照・タスク進捗更新・読み取り専用外部 MCP を許可する。 */
export const createWatchCanUseTool =
  (workspace: Workspace): CanUseTool =>
  async (toolName, input, options) => {
    if (WATCH_ALLOWED_BASE_TOOLS.has(toolName)) {
      return { behavior: "allow", updatedInput: input };
    }
    if (PATH_READ_TOOLS.has(toolName)) {
      if (
        isReadInWorkspace({
          toolName,
          input,
          blockedPath: options.blockedPath,
          workspace,
        })
      ) {
        return { behavior: "allow", updatedInput: input };
      }
      return {
        behavior: "deny",
        message:
          "監視チェックでは作業ディレクトリ外のファイルは参照できません。",
      };
    }
    if (isReadOnlyExternalMcpTool(toolName)) {
      return { behavior: "allow", updatedInput: input };
    }
    return {
      behavior: "deny",
      message:
        "バックグラウンド監視ではファイル変更・コマンド実行・外部送信などの操作はできません。",
    };
  };

/** 監視チェックへ渡すプロンプトを組み立てる。forkSession を使えないときは会話履歴の抜粋を添える。 */
export const buildWatchCheckPrompt = ({
  prompt,
  history,
  useForkSession,
}: {
  prompt: string;
  history: readonly MessageRow[];
  useForkSession: boolean;
}): string => {
  const sections: string[] = [];
  if (useForkSession) {
    const notes = pendingContext(history);
    if (notes.length > 0) {
      sections.push(notes.join("\n\n"));
    }
  } else {
    const transcript = buildBranchTranscript(history, { includeGemini: true });
    if (transcript.trim() !== "") {
      sections.push(
        [
          "以下は監視元スレッドのこれまでの会話履歴です。文脈として踏まえたうえで監視条件を確認してください。",
          "<conversation-history>",
          transcript,
          "</conversation-history>",
        ].join("\n"),
      );
    }
  }
  sections.push(
    [
      "【監視チェックの依頼】",
      prompt,
      "",
      "確認後、必ず `finish_watch_check` ツールで結果（met / summary / evidence）を報告してください。",
    ].join("\n"),
  );
  return sections.join("\n\n");
};

/** ツールが使われなかった場合のフォールバック（末尾の JSON ブロックから met/summary を読む）。 */
export const parseWatchFallbackJson = (
  text: string,
): WatchCheckOutcome | undefined => {
  const trimmed = text.trim();
  if (trimmed === "") return undefined;
  const candidates: string[] = [];
  for (const match of trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)) {
    const body = match[1]?.trim();
    if (body) candidates.push(body);
  }
  const lastClose = trimmed.lastIndexOf("}");
  if (lastClose !== -1) {
    let cursor = lastClose;
    while (cursor >= 0) {
      const open = trimmed.lastIndexOf("{", cursor);
      if (open === -1) break;
      candidates.push(trimmed.slice(open, lastClose + 1));
      cursor = open - 1;
    }
  }
  for (const candidate of candidates) {
    try {
      const parsed = finishWatchCheckInput.safeParse(JSON.parse(candidate));
      if (parsed.success) return parsed.data;
    } catch {
      // ignore non-JSON candidates
    }
  }
  return undefined;
};

export type WatchModelFactory = (params: {
  agent: AgentId;
  model: string;
  cwd: string;
  additionalDirectories: readonly string[];
  appendSystemPrompt: string;
  mcpServers: Record<string, McpSdkServerConfigWithInstance>;
  canUseTool: CanUseTool;
  codexTools: CodexEvaluationTool[];
  copilotTools: CopilotTool[];
  maxTurns: number;
}) => LanguageModelV4;

export const createWatchCheckRunner = ({
  createModel,
  taskServerOf,
  maxTurns = 8,
}: {
  createModel: WatchModelFactory;
  taskServerOf?: (params: {
    taskId: string | null;
    chatId: string;
  }) => Record<string, McpSdkServerConfigWithInstance> | undefined;
  maxTurns?: number;
}): WatchCheckRunner => {
  return async ({
    routine,
    targetChat,
    history,
    cwd,
    additionalDirectories,
    prompt,
  }) => {
    let outcome: WatchCheckOutcome | undefined;

    const recordOutcome = (raw: unknown): string => {
      const parsed = finishWatchCheckInput.safeParse(raw);
      if (!parsed.success) {
        return `入力が不正です: ${parsed.error.issues.map((i) => i.message).join(" / ")}`;
      }
      outcome = parsed.data;
      return parsed.data.met
        ? "条件達成として記録しました。監視を終了します。"
        : "条件未達成として記録しました。次回の監視を継続します。";
    };

    const watchServer = createSdkMcpServer({
      name: WATCH_MCP_SERVER_NAME,
      version: "1.0.0",
      alwaysLoad: true,
      tools: [
        tool(
          "finish_watch_check",
          "監視チェックの結果（条件を達成したかどうかと要約・根拠）を報告する。",
          finishWatchCheckInput.shape,
          async (args) => ({
            content: [{ type: "text", text: recordOutcome(args) }],
          }),
        ),
      ],
    });

    const finishSchema: Record<string, unknown> = {
      type: "object",
      properties: {
        met: {
          type: "boolean",
          description:
            "監視条件を満たしたか。満たしたら true、まだなら false。",
        },
        summary: {
          type: "string",
          description: "確認結果の簡潔な要約。",
        },
        evidence: {
          type: "string",
          description: "確認した根拠や補足（任意）。",
        },
      },
      required: ["met", "summary"],
      additionalProperties: false,
    };

    const codexTools: CodexEvaluationTool[] = [
      {
        name: "finish_watch_check",
        description:
          "監視チェックの結果（条件を達成したかどうかと要約・根拠）を報告する。",
        inputSchema: finishSchema,
        run: async (args) => {
          const parsed = finishWatchCheckInput.safeParse(args);
          return {
            text: recordOutcome(args),
            isError: !parsed.success,
          };
        },
      },
    ];

    const copilotTools: CopilotTool[] = [
      {
        name: "finish_watch_check",
        description:
          "監視チェックの結果（条件を達成したかどうかと要約・根拠）を報告する。",
        parameters: finishSchema,
        handler: async (args) => recordOutcome(args),
      },
    ];

    const extraServers =
      targetChat.taskId === null
        ? undefined
        : taskServerOf?.({ taskId: targetChat.taskId, chatId: targetChat.id });
    const mcpServers: Record<string, McpSdkServerConfigWithInstance> = {
      ...(extraServers ?? {}),
      [WATCH_MCP_SERVER_NAME]: watchServer,
    };

    const useForkSession =
      targetChat.agent === "claude-code" && targetChat.sessionId !== null;
    const modelId =
      routine.model === "default" ? targetChat.model : routine.model;
    const model = createModel({
      agent: targetChat.agent,
      model: modelId,
      cwd,
      additionalDirectories,
      appendSystemPrompt: WATCH_SYSTEM_PROMPT,
      mcpServers,
      canUseTool: createWatchCanUseTool({
        cwd,
        additionalDirectories: [...additionalDirectories],
      }),
      codexTools,
      copilotTools,
      maxTurns,
    });

    const fullPrompt = buildWatchCheckPrompt({
      prompt,
      history,
      useForkSession,
    });

    try {
      const result = await generateText({
        model,
        prompt: fullPrompt,
        providerOptions:
          useForkSession && targetChat.sessionId !== null
            ? {
                [PROVIDER_NAME]: {
                  sessionId: targetChat.sessionId,
                  forkSession: true,
                  cwd,
                  additionalDirectories: [...additionalDirectories],
                },
              }
            : {
                [PROVIDER_NAME]: {
                  cwd,
                  additionalDirectories: [...additionalDirectories],
                },
              },
      });
      if (outcome !== undefined) {
        return Result.succeed(outcome);
      }
      const fallback = parseWatchFallbackJson(result.text);
      if (fallback !== undefined) {
        return Result.succeed(fallback);
      }
      return Result.fail(
        new WatchCheckError({
          detail:
            "監視チェックの結果が finish_watch_check で返されませんでした。",
        }),
      );
    } catch (error) {
      return Result.fail(
        new WatchCheckError({
          detail:
            error instanceof Error
              ? error.message
              : "監視チェックの実行に失敗しました。",
        }),
      );
    }
  };
};
