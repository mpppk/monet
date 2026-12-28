import { parseArgs } from "node:util";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { syncChrome } from "./chrome-install.ts";
import { CliExit } from "./errors/index.ts";
import {
  type UpdateError,
  type UpdateOptions,
  type UpdateOutcome,
  update,
  updateMessage,
} from "./update.ts";
import { name, version } from "./version.ts";

export class UnknownCommandError extends ErrorFactory({
  name: "UnknownCommandError",
  message: (fields) =>
    `Unknown command: ${fields.command}\nRun '${fields.commandName} --help' for usage.`,
  fields: ErrorFactory.fields<{ command: string; commandName: string }>(),
}) {}

export class InvalidArgumentsError extends ErrorFactory({
  name: "InvalidArgumentsError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

/** 1 列目を揃えて、説明を並べる。続きの行（2 行目以降）は説明の位置から始める。 */
const table = (rows: readonly [string, ...string[]][]): string => {
  const width = Math.max(...rows.map(([key]) => key.length)) + 2;
  return rows
    .flatMap(([key, ...lines]) =>
      lines.map(
        (line, index) => `  ${(index === 0 ? key : "").padEnd(width)}${line}`,
      ),
    )
    .join("\n");
};

export const helpText = (commandName: string): string =>
  `${name} ${version}
Claude Code のログインを使って、ブラウザから Claude と会話するローカルチャットアプリ

使い方:
${table([
  [
    commandName,
    "ローカルサーバを起動してブラウザを開く",
    "（macOS の Chrome に PWA をインストール済みなら PWA を開く）",
  ],
  [
    `${commandName} --pwa`,
    "固定ポートで起動して Chrome の PWA を開く（macOS）",
  ],
  [
    `${commandName} chrome install`,
    "個人用 Chrome 拡張を導入し、起動時の自動更新を有効にする",
  ],
  [`${commandName} chrome update`, "個人用 Chrome 拡張を本体の版に更新する"],
  [`${commandName} update`, "CLI とインストール済みの macOS アプリを更新する"],
  [`${commandName} update --cli`, "CLI のみ更新する"],
  [
    `${commandName} update --app`,
    "macOS アプリのみ更新する（--check で更新先のバージョンを表示）",
  ],
  [
    `${commandName} mcp`,
    "Claude Desktop 向けの MCP サーバ（stdio）を起動する",
    "（monet の Wiki とタスクを Claude Desktop から読み書きする）",
  ],
  [`${commandName} --help, -h`, "このヘルプを表示する"],
  [`${commandName} --version, -v`, "バージョンを表示する"],
])}

環境変数（改名前の CC_MANABU_* も読みます。両方あれば MONET_* を優先）:
${table([
  ["MONET_PORT", "待ち受けるポート（既定: 空いているポート）"],
  ["MONET_NO_OPEN=1", "起動時にブラウザや PWA を開かない"],
  [
    "MONET_CHROME_PROFILE",
    "PWA に使う Chrome のプロファイルディレクトリ（既定: インストールしたプロファイルを探す）",
  ],
  [
    "MONET_CHROME_APP_ID",
    "PWA に使う Chrome のアプリ ID（既定: 起動 URL から算出）",
  ],
  ["MONET_CLAUDE_PATH", "使う claude のパス（既定: PATH から探す）"],
  ["MONET_DB", "会話を保存する SQLite のパス"],
  [
    "MONET_NO_AUTH=1",
    "アクセストークンを要求しない（デバッグ用。",
    "同じマシンの他のプロセスからも API を呼べる）",
  ],
])}
`;

type CliIo = {
  print: (message: string) => void;
  /** update コマンドの本体（テストで差し替える）。 */
  update: (
    log: (message: string) => void,
    options: UpdateOptions,
  ) => Result.ResultAsync<UpdateOutcome, UpdateError>;
  /** mcp コマンドの本体（Claude Desktop 向けの MCP サーバ。#212）。 */
  mcp: () => Result.ResultAsync<void, Error>;
};

const defaultIo: CliIo = {
  print: (message) => console.log(message),
  update: (log, options) =>
    update(
      {
        currentVersion: version,
        execPath: process.execPath,
        platform: process.platform,
        arch: process.arch,
        fetch: (url) => fetch(url, { signal: AbortSignal.timeout(120_000) }),
        log,
      },
      options,
    ),
  mcp: async () => {
    const { runDesktopMcpServer } = await import("./mcp/desktop-server.ts");
    return runDesktopMcpServer();
  },
};

/** CLI のコマンドを実行する。失敗は Result で返す。 */
export const runCli = async (
  argv: readonly string[],
  commandName: string,
  overrides: Partial<CliIo> = {},
): Result.ResultAsync<
  void,
  UnknownCommandError | InvalidArgumentsError | UpdateError | Error
> => {
  const io: CliIo = { ...defaultIo, ...overrides };
  const [command, ...rest] = argv;

  switch (command) {
    case "--version":
    case "-v":
      io.print(version);
      return Result.succeed();
    case undefined:
    case "--help":
    case "-h":
    case "help":
      io.print(helpText(commandName));
      return Result.succeed();
    case "chrome": {
      const action = rest[0];
      if (rest.length !== 1 || (action !== "install" && action !== "update"))
        return Result.fail(
          new InvalidArgumentsError({
            detail: `使い方: ${commandName} chrome install | update`,
          }),
        );
      const synced = syncChrome(action);
      if (Result.isFailure(synced)) return synced;
      if (synced.value) io.print(synced.value.message);
      return Result.succeed();
    }
    case "update": {
      const parsed = Result.try({
        try: () =>
          parseArgs({
            args: [...rest],
            options: {
              app: { type: "boolean" },
              cli: { type: "boolean" },
              check: { type: "boolean" },
            },
            strict: true,
            allowPositionals: false,
          }),
        catch: (error) =>
          new InvalidArgumentsError({
            detail: error instanceof Error ? error.message : String(error),
            cause: error,
          }),
      });
      if (Result.isFailure(parsed)) {
        return parsed;
      }
      const { app, cli, check } = parsed.value.values;
      if ((app && cli) || (check && !app)) {
        return Result.fail(
          new InvalidArgumentsError({
            detail: `使い方: ${commandName} update [--cli | --app [--check]]`,
          }),
        );
      }
      const outcome = await io.update(io.print, {
        target: app ? "app" : cli ? "cli" : undefined,
        check,
      });
      if (Result.isFailure(outcome)) return outcome;
      const message = updateMessage(outcome.value);
      if (message) io.print(message);
      return Result.succeed();
    }
    case "mcp": {
      if (rest.length > 0) {
        return Result.fail(
          new InvalidArgumentsError({
            detail: `${commandName} mcp は引数を取りません。`,
          }),
        );
      }
      return io.mcp();
    }
    default:
      return Result.fail(new UnknownCommandError({ command, commandName }));
  }
};

/** CLI のエントリ。失敗したら例外にして最外層の handleCliError に渡す。 */
export const runCliOrThrow = async (
  argv: readonly string[],
  commandName: string,
): Promise<void> => {
  const result = await runCli(argv, commandName);
  if (Result.isFailure(result)) {
    console.error(result.error.message);
    throw new CliExit({ code: 1 });
  }
};
