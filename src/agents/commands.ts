import type {
  Options,
  Query,
  SDKUserMessage,
  SlashCommand,
} from "@anthropic-ai/claude-agent-sdk";
import { query as sdkQuery } from "@anthropic-ai/claude-agent-sdk";
import type { AgentId } from "../db/schema.ts";
import type { CreateCopilotClient } from "../provider/copilot/client.ts";

/** メッセージ入力欄の先頭 `/` で補完するスラッシュコマンドの 1 候補（#404）。 */
export type AgentSlashCommand = {
  /** 先頭の `/` を除いたコマンド名（例: "compact", "goal"）。 */
  name: string;
  /** コマンドの説明。 */
  description: string;
  /** 引数のヒント（例: "<file>"。無ければ省略）。 */
  argumentHint?: string;
};

export type AgentCommandsQuery = {
  agent: AgentId;
  cwd: string;
  additionalDirectories?: readonly string[] | undefined;
};

export type AgentCommandsLoader = (
  params: AgentCommandsQuery,
) => Promise<AgentSlashCommand[]>;

type CommandsQueryFn = (params: {
  prompt: AsyncIterable<SDKUserMessage>;
  options?: Options;
}) => Pick<Query, "supportedCommands" | "return">;

const normalizeCommands = (
  items: readonly {
    name: string;
    description?: string | undefined;
    argumentHint?: string | undefined;
  }[],
): AgentSlashCommand[] => {
  const byName = new Map<string, AgentSlashCommand>();
  for (const item of items) {
    const name = item.name.trim().replace(/^\/+/, "");
    if (name === "" || byName.has(name)) continue;
    const description = item.description?.trim() ?? "";
    const argumentHint = item.argumentHint?.trim();
    byName.set(name, {
      name,
      description,
      ...(argumentHint === undefined || argumentHint === ""
        ? {}
        : { argumentHint }),
    });
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
};

/**
 * Claude Agent SDK の `supportedCommands()` で、指定ディレクトリと環境で使える
 * スラッシュコマンド・スキル一覧を取得する（#404）。
 */
export const probeClaudeCommands = async (params: {
  claudePath: string;
  cwd: string;
  additionalDirectories?: readonly string[] | undefined;
  query?: CommandsQueryFn;
  timeoutMs?: number;
}): Promise<AgentSlashCommand[]> => {
  const query: CommandsQueryFn = params.query ?? sdkQuery;
  let release: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    release = resolve;
  });
  const idleInput: AsyncIterable<SDKUserMessage> = {
    [Symbol.asyncIterator]: () => ({
      next: async (): Promise<IteratorResult<SDKUserMessage>> => {
        await closed;
        return { done: true, value: undefined };
      },
    }),
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  const q = query({
    prompt: idleInput,
    options: {
      pathToClaudeCodeExecutable: params.claudePath,
      cwd: params.cwd,
      ...(params.additionalDirectories !== undefined &&
      params.additionalDirectories.length > 0
        ? { additionalDirectories: [...params.additionalDirectories] }
        : {}),
      // 作業環境のプロジェクトスキル・ユーザースキルも含めて取得する
      settingSources: ["user", "project", "local"],
      tools: [],
      persistSession: false,
    },
  });
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("timed out")),
        params.timeoutMs ?? 15_000,
      );
    });
    const commands: SlashCommand[] = await Promise.race([
      q.supportedCommands(),
      timeout,
    ]);
    return normalizeCommands(commands);
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    release();
    await q.return(undefined).catch(() => {});
  }
};

type CopilotCommandsRpc = {
  rpc?: {
    commands?: {
      list?: (params?: {
        includeBuiltins?: boolean;
        includeSkills?: boolean;
      }) => Promise<{
        commands?: {
          name?: string;
          description?: string;
          argumentHint?: string;
        }[];
      }>;
    };
  };
  disconnect?: () => Promise<void>;
};

/**
 * GitHub Copilot SDK の `session.rpc.commands.list` から、接続方式（sendAndWait）で
 * 呼び出せるユーザースキル一覧を取得する（取得できない場合は空配列）。
 */
export const probeCopilotCommands = async (params: {
  createClient: CreateCopilotClient;
  cwd: string;
  timeoutMs?: number;
}): Promise<AgentSlashCommand[]> => {
  const client = params.createClient();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let session: CopilotCommandsRpc | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error("timed out")),
        params.timeoutMs ?? 15_000,
      );
    });
    const commands = await Promise.race([
      (async () => {
        await client.start();
        const created = (await client.createSession({
          clientName: "monet",
          // ユーザースキル・プロジェクトスキルを検出する（#580）
          enableConfigDiscovery: true,
          workingDirectory: params.cwd,
          permissions: {
            mode: "manual",
            onRequest: async () => ({
              kind: "denied-no-approval-rule-and-could-not-request-from-user",
            }),
          },
        })) as unknown as CopilotCommandsRpc;
        session = created;
        const listFn = created.rpc?.commands?.list;
        if (typeof listFn !== "function") return [];
        const response = await listFn({
          includeBuiltins: false,
          includeSkills: true,
        });
        return normalizeCommands(
          (response.commands ?? []).flatMap((item) =>
            typeof item.name === "string"
              ? [
                  {
                    name: item.name,
                    description: item.description,
                    argumentHint: item.argumentHint,
                  },
                ]
              : [],
          ),
        );
      })(),
      timeout,
    ]);
    return commands;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
    await session?.disconnect?.().catch(() => {});
    await client.stop().catch(() => client.forceStop().catch(() => {}));
  }
};

const cacheKeyOf = (params: AgentCommandsQuery): string =>
  JSON.stringify([
    params.agent,
    params.cwd,
    ...(params.additionalDirectories ?? []),
  ]);

/**
 * AI エージェントと作業環境ごとのスラッシュコマンド一覧をキャッシュ付きで返すローダー（#404）。
 * - Claude Code: Agent SDK の `supportedCommands()`（スキルを含む）
 * - GitHub Copilot: Copilot SDK の `session.rpc.commands.list`（ユーザースキル）
 * - Codex: monet が使う `app-server` の `turn/start` では TUI スラッシュコマンドを解釈しないため空配列
 */
export const createAgentCommandsLoader = (deps: {
  claudePath?: () => string | undefined;
  queryClaude?: CommandsQueryFn;
  createCopilot?: () => CreateCopilotClient | undefined;
  ttlMs?: number;
  now?: () => number;
}): AgentCommandsLoader => {
  const ttlMs = deps.ttlMs ?? 60_000;
  const now = deps.now ?? Date.now;
  const cache = new Map<
    string,
    { commands: AgentSlashCommand[]; expiresAt: number }
  >();
  const inflight = new Map<string, Promise<AgentSlashCommand[]>>();

  const loadUncached = async (
    params: AgentCommandsQuery,
  ): Promise<AgentSlashCommand[]> => {
    if (params.agent === "claude-code") {
      const claudePath = deps.claudePath?.();
      if (claudePath === undefined) return [];
      return probeClaudeCommands({
        claudePath,
        cwd: params.cwd,
        additionalDirectories: params.additionalDirectories,
        ...(deps.queryClaude === undefined ? {} : { query: deps.queryClaude }),
      });
    }
    if (params.agent === "copilot") {
      const createClient = deps.createCopilot?.();
      if (createClient === undefined) return [];
      return probeCopilotCommands({
        createClient,
        cwd: params.cwd,
      });
    }
    // Codex（app-server の turn/start）は TUI スラッシュコマンドを実行しない
    return [];
  };

  return async (params) => {
    const key = cacheKeyOf(params);
    const cached = cache.get(key);
    if (cached !== undefined && cached.expiresAt > now()) {
      return cached.commands;
    }
    const pending = inflight.get(key);
    if (pending !== undefined) return pending;

    const promise = loadUncached(params)
      .then((commands) => {
        cache.set(key, { commands, expiresAt: now() + ttlMs });
        return commands;
      })
      .catch(() => [] as AgentSlashCommand[])
      .finally(() => {
        inflight.delete(key);
      });
    inflight.set(key, promise);
    return promise;
  };
};
