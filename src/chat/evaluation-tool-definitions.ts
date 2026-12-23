import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isEvaluationControlTool } from "../task/tool-names.ts";
import type { EvaluationJson } from "./evaluation-redaction.ts";

export type EvaluationToolDefinition = {
  name: string;
  description?: string;
  inputSchema?: Record<string, EvaluationJson>;
};

export type ResolvedEvaluationToolDefinition = {
  name: string;
  description: string;
  inputSchema: Record<string, EvaluationJson>;
};

const DEFAULT_DESCRIPTION = "元の会話で記録されたツール。";

const obj = (
  properties: Record<string, EvaluationJson>,
  required?: string[],
): Record<string, EvaluationJson> => ({
  type: "object",
  properties,
  ...(required?.length ? { required } : {}),
  additionalProperties: true,
});

/**
 * 組み込みツールの既定定義（#960）。
 * Claude Agent SDK の PreToolUse / canUseTool では実行前に記録結果へ差し替えられないため、
 * 組み込みツールは monet 側で定義を持ち、評価用のツールとして渡す。
 */
export const BUILTIN_TOOL_DEFINITIONS: Readonly<
  Record<string, Omit<ResolvedEvaluationToolDefinition, "name">>
> = {
  Read: {
    description: "ファイルの内容を読み取る。",
    inputSchema: obj({
      file_path: { type: "string", description: "読み取るファイルのパス" },
      offset: { type: "number", description: "開始行番号" },
      limit: { type: "number", description: "読み取る行数" },
      pages: { type: "string", description: "PDF のページ範囲" },
    }),
  },
  Edit: {
    description: "ファイル内の文字列を置換する。",
    inputSchema: obj(
      {
        file_path: { type: "string", description: "編集するファイルのパス" },
        old_string: { type: "string", description: "置換前の文字列" },
        new_string: { type: "string", description: "置換後の文字列" },
        replace_all: {
          type: "boolean",
          description: "一致する箇所をすべて置換するか",
        },
      },
      ["file_path", "old_string", "new_string"],
    ),
  },
  Write: {
    description: "ファイルに内容を書き込む。",
    inputSchema: obj(
      {
        file_path: { type: "string", description: "書き込むファイルのパス" },
        content: { type: "string", description: "書き込む内容" },
      },
      ["file_path", "content"],
    ),
  },
  Bash: {
    description: "シェルコマンドを実行する。",
    inputSchema: obj(
      {
        command: { type: "string", description: "実行するコマンド" },
        description: { type: "string", description: "コマンドの説明" },
        timeout: { type: "number", description: "タイムアウト（ミリ秒）" },
        run_in_background: {
          type: "boolean",
          description: "バックグラウンドで実行するか",
        },
      },
      ["command"],
    ),
  },
  PowerShell: {
    description: "PowerShell コマンドを実行する。",
    inputSchema: obj(
      {
        command: { type: "string", description: "実行するコマンド" },
        description: { type: "string", description: "コマンドの説明" },
        timeout: { type: "number", description: "タイムアウト（ミリ秒）" },
      },
      ["command"],
    ),
  },
  Glob: {
    description: "glob パターンに一致するファイルを探す。",
    inputSchema: obj(
      {
        pattern: { type: "string", description: "一致させる glob パターン" },
        path: { type: "string", description: "検索するディレクトリ" },
      },
      ["pattern"],
    ),
  },
  Grep: {
    description: "ファイル内容から正規表現に一致する箇所を検索する。",
    inputSchema: obj(
      {
        pattern: { type: "string", description: "検索する正規表現" },
        path: {
          type: "string",
          description: "検索対象のファイルまたはディレクトリ",
        },
        glob: { type: "string", description: "絞り込み用の glob パターン" },
        output_mode: {
          type: "string",
          enum: ["content", "files_with_matches", "count"],
          description: "出力形式",
        },
        type: { type: "string", description: "ファイル種別" },
        "-i": { type: "boolean", description: "大文字・小文字を区別しない" },
        "-n": { type: "boolean", description: "行番号を表示する" },
        "-A": { type: "number", description: "一致後に表示する行数" },
        "-B": { type: "number", description: "一致前に表示する行数" },
        "-C": { type: "number", description: "一致前後に表示する行数" },
        head_limit: { type: "number", description: "出力の上限件数" },
      },
      ["pattern"],
    ),
  },
  WebSearch: {
    description: "Web を検索して結果を取得する。",
    inputSchema: obj(
      {
        query: { type: "string", description: "検索クエリ" },
        allowed_domains: {
          type: "array",
          items: { type: "string" },
          description: "検索対象に含めるドメイン",
        },
        blocked_domains: {
          type: "array",
          items: { type: "string" },
          description: "検索対象から除外するドメイン",
        },
      },
      ["query"],
    ),
  },
  WebFetch: {
    description: "URL の内容を取得して処理する。",
    inputSchema: obj(
      {
        url: { type: "string", description: "取得する URL" },
        prompt: { type: "string", description: "取得した内容への指示" },
        offset: { type: "number", description: "読み始める文字位置" },
      },
      ["url", "prompt"],
    ),
  },
  NotebookEdit: {
    description: "Jupyter ノートブックのセルを編集する。",
    inputSchema: obj(
      {
        notebook_path: { type: "string", description: "ノートブックのパス" },
        new_source: { type: "string", description: "新しいセルの内容" },
        cell_id: { type: "string", description: "対象セルの ID" },
        cell_type: { type: "string", enum: ["code", "markdown"] },
        edit_mode: { type: "string", enum: ["replace", "insert", "delete"] },
      },
      ["notebook_path", "new_source"],
    ),
  },
  Agent: {
    description: "サブエージェントを起動して作業を委譲する。",
    inputSchema: obj(
      {
        description: { type: "string", description: "作業の短い説明" },
        prompt: { type: "string", description: "サブエージェントへの指示" },
        subagent_type: {
          type: "string",
          description: "サブエージェントの種類",
        },
        model: { type: "string", description: "使用するモデル" },
      },
      ["description", "prompt"],
    ),
  },
  TodoWrite: {
    description: "タスクリストを更新する。",
    inputSchema: obj(
      {
        todos: {
          type: "array",
          items: {
            type: "object",
            properties: {
              content: { type: "string" },
              status: {
                type: "string",
                enum: ["pending", "in_progress", "completed"],
              },
              activeForm: { type: "string" },
            },
          },
        },
      },
      ["todos"],
    ),
  },
  AskUserQuestion: {
    description: "利用者に質問して確認を求める。",
    inputSchema: obj(
      {
        questions: { type: "array", items: { type: "object" } },
      },
      ["questions"],
    ),
  },
  Skill: {
    description: "スキルを実行する。",
    inputSchema: obj(
      {
        skill: { type: "string", description: "スキル名" },
        args: { type: "string", description: "スキルへの引数" },
      },
      ["skill"],
    ),
  },
  TaskCreate: {
    description: "作業タスクを作成する。",
    inputSchema: obj(
      {
        subject: { type: "string" },
        description: { type: "string" },
        activeForm: { type: "string" },
      },
      ["subject", "description"],
    ),
  },
  TaskGet: {
    description: "作業タスクの詳細を取得する。",
    inputSchema: obj({ taskId: { type: "string" } }, ["taskId"]),
  },
  TaskUpdate: {
    description: "作業タスクを更新する。",
    inputSchema: obj(
      {
        taskId: { type: "string" },
        status: { type: "string" },
        subject: { type: "string" },
        description: { type: "string" },
      },
      ["taskId"],
    ),
  },
  TaskList: {
    description: "作業タスクの一覧を取得する。",
    inputSchema: obj({}),
  },
  TaskStop: {
    description: "実行中のバックグラウンドタスクを停止する。",
    inputSchema: obj({ task_id: { type: "string" } }),
  },
  LSP: {
    description: "Language Server Protocol の操作を実行する。",
    inputSchema: obj(
      {
        operation: { type: "string" },
        filePath: { type: "string" },
        line: { type: "number" },
        character: { type: "number" },
      },
      ["operation", "filePath", "line", "character"],
    ),
  },
};

const inferValueSchema = (value: EvaluationJson): EvaluationJson => {
  if (value === null) return {};
  if (Array.isArray(value)) return { type: "array" };
  switch (typeof value) {
    case "string":
      return { type: "string" };
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "object": {
      const properties: Record<string, EvaluationJson> = {};
      for (const [key, child] of Object.entries(value))
        properties[key] = inferValueSchema(child);
      return { type: "object", properties, additionalProperties: true };
    }
    default:
      return {};
  }
};

/** 記録済みの入力例から緩やかな JSON Schema を組み立てる（未記録・既存ケースのフォールバック用）。 */
export const inferToolInputSchema = (
  inputs: readonly EvaluationJson[],
): Record<string, EvaluationJson> => {
  const properties: Record<string, EvaluationJson> = {};
  for (const input of inputs) {
    if (input === null || typeof input !== "object" || Array.isArray(input))
      continue;
    for (const [key, value] of Object.entries(input)) {
      if (!(key in properties)) properties[key] = inferValueSchema(value);
    }
  }
  return {
    type: "object",
    properties,
    additionalProperties: true,
  };
};

const normalizeSchema = (
  schema: Record<string, EvaluationJson> | undefined,
  inputs: readonly EvaluationJson[],
): Record<string, EvaluationJson> => {
  if (schema && schema.type === "object") return schema;
  return inferToolInputSchema(inputs);
};

/**
 * 評価ケースから再実行時に渡す元のツールの定義一覧を解決する。
 * 優先順: ケースに記録された定義 > 組み込みツールの既定定義 > 記録された入力からの推定。
 */
export const resolveEvaluationToolDefinitions = (snapshot: {
  history: readonly {
    tools: readonly { toolName: string; input?: EvaluationJson }[];
  }[];
  originalAnswer: readonly {
    tools: readonly { toolName: string; input?: EvaluationJson }[];
  }[];
  context: {
    tools: readonly string[];
    toolDefinitions?: readonly EvaluationToolDefinition[];
  };
}): ResolvedEvaluationToolDefinition[] => {
  const inputsByTool = new Map<string, EvaluationJson[]>();
  const names: string[] = [];
  const seen = new Set<string>();
  const addName = (name: string) => {
    if (!name || seen.has(name) || isEvaluationControlTool(name)) return;
    seen.add(name);
    names.push(name);
  };
  for (const name of snapshot.context.tools) addName(name);
  for (const message of [...snapshot.originalAnswer, ...snapshot.history]) {
    for (const { toolName, input } of message.tools) {
      addName(toolName);
      if (input !== undefined) {
        const list = inputsByTool.get(toolName) ?? [];
        list.push(input);
        inputsByTool.set(toolName, list);
      }
    }
  }
  const stored = new Map(
    (snapshot.context.toolDefinitions ?? []).map((def) => [def.name, def]),
  );
  return names.map((name) => {
    const saved = stored.get(name);
    const builtin = BUILTIN_TOOL_DEFINITIONS[name];
    const inputs = inputsByTool.get(name) ?? [];
    const description =
      saved?.description ?? builtin?.description ?? DEFAULT_DESCRIPTION;
    const inputSchema = normalizeSchema(
      saved?.inputSchema ?? builtin?.inputSchema,
      inputs,
    );
    return { name, description, inputSchema };
  });
};

const asEvaluationJsonRecord = (
  value: unknown,
): Record<string, EvaluationJson> | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  try {
    return JSON.parse(JSON.stringify(value)) as Record<string, EvaluationJson>;
  } catch {
    return undefined;
  }
};

/** in-process の SDK MCP サーバ群から `mcp__<server>__<tool>` の定義一覧を取得する。 */
export const extractSdkMcpToolDefinitions = async (
  servers: Record<string, McpServerConfig>,
): Promise<EvaluationToolDefinition[]> => {
  const definitions: EvaluationToolDefinition[] = [];
  for (const [serverName, config] of Object.entries(servers)) {
    if (config.type !== "sdk" || !("instance" in config)) continue;
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({
      name: "monet-evaluation-inspect",
      version: "1.0.0",
    });
    try {
      await config.instance.connect(serverTransport);
      await client.connect(clientTransport);
      const { tools } = await client.listTools();
      for (const item of tools) {
        const inputSchema = asEvaluationJsonRecord(item.inputSchema);
        definitions.push({
          name: `mcp__${serverName}__${item.name}`,
          ...(item.description ? { description: item.description } : {}),
          ...(inputSchema ? { inputSchema } : {}),
        });
      }
    } catch {
      // 定義の取得に失敗してもケース保存自体は止めない
    } finally {
      await client.close().catch(() => {});
      await config.instance.close().catch(() => {});
    }
  }
  return definitions;
};
