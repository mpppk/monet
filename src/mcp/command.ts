/**
 * Claude Code 以外の AI（Codex・GitHub Copilot）に、monet のタスクのツールを渡すための
 * `monet mcp`（#212）の起動方法（#554）。in-process の MCP サーバは Claude Code にしか渡せないので、
 * 別のプロセスとして起動してもらう。
 */

/** 標準入出力でつなぐ MCP サーバの起動方法。 */
export type StdioMcpServer = {
  command: string;
  args: string[];
  env: Record<string, string>;
};

/**
 * いま動いている monet で `monet mcp` を起動する方法。単一の実行ファイル（bun build --compile）なら
 * そのまま `mcp` を、開発時（`bun src/index.ts`）ならスクリプトのパスを付けて渡す。
 * DB は、サーバと同じファイルを使うよう MONET_DB で渡す。
 */
export const monetMcpServer = (
  dbPath: string,
  options: {
    argv?: readonly string[];
    execPath?: string;
    taskThreads?: {
      chatId: string;
      origin: string;
      /** この回答の質問（CoS の変更系のツールを使えるかを決める。#1237）。 */
      questionId?: string | undefined;
    };
  } = {},
): StdioMcpServer => {
  const argv = options.argv ?? process.argv;
  const execPath = options.execPath ?? process.execPath;
  const script = argv[1];
  const isScript =
    script !== undefined &&
    /\.(?:ts|tsx|js|mjs)$/.test(script) &&
    // 単一の実行ファイルの中のパス（/$bunfs/…、Windows では B:/~BUN/…）
    !script.startsWith("/$bunfs/") &&
    !/^[A-Za-z]:[\\/]~BUN[\\/]/.test(script);
  return {
    command: execPath,
    args: isScript ? [script, "mcp"] : ["mcp"],
    env: {
      MONET_DB: dbPath,
      ...(options.taskThreads === undefined
        ? {}
        : {
            MONET_TASK_THREADS_CHAT_ID: options.taskThreads.chatId,
            MONET_TASK_THREADS_ORIGIN: options.taskThreads.origin,
            ...(options.taskThreads.questionId === undefined
              ? {}
              : {
                  MONET_TASK_THREADS_QUESTION_ID:
                    options.taskThreads.questionId,
                }),
          }),
    },
  };
};
