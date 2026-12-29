import { DatabaseError } from "./chat-repository.ts";

type DatabaseCause = {
  code?: string;
  errno?: number;
  message: string;
};

const MAX_CAUSE_DEPTH = 5;
const GENERIC_DATABASE_MESSAGE = "A database error occurred";

const isSqliteLike = (
  value: Error & { code?: unknown; errno?: unknown },
): boolean =>
  value.name === "SQLiteError" ||
  (typeof value.code === "string" && value.code.startsWith("SQLITE_")) ||
  typeof value.errno === "number";

/**
 * DatabaseError の cause チェーンをたどり、元の SQLite エラー（または最も具体的な Error）を取り出す（#634）。
 */
export const extractDatabaseCause = (
  error: unknown,
): DatabaseCause | undefined => {
  let current: unknown = error;
  let sqliteCause: DatabaseCause | undefined;
  let fallbackCause: DatabaseCause | undefined;
  const seen = new Set<unknown>();

  for (
    let depth = 0;
    depth < MAX_CAUSE_DEPTH && current !== undefined;
    depth++
  ) {
    if (seen.has(current)) break;
    seen.add(current);
    if (current instanceof Error) {
      const candidate = current as Error & {
        code?: unknown;
        errno?: unknown;
        cause?: unknown;
      };
      const message = candidate.message.trim();
      if (isSqliteLike(candidate) && message !== "") {
        sqliteCause = {
          code: typeof candidate.code === "string" ? candidate.code : undefined,
          errno:
            typeof candidate.errno === "number" ? candidate.errno : undefined,
          message,
        };
      } else if (
        !(candidate instanceof DatabaseError) &&
        message !== "" &&
        message !== GENERIC_DATABASE_MESSAGE
      ) {
        fallbackCause = {
          code: typeof candidate.code === "string" ? candidate.code : undefined,
          errno:
            typeof candidate.errno === "number" ? candidate.errno : undefined,
          message,
        };
      }
      current = candidate.cause;
      continue;
    }
    break;
  }

  return sqliteCause ?? fallbackCause;
};

const formatCauseDetail = (cause: DatabaseCause): string =>
  cause.code !== undefined && !cause.message.includes(cause.code)
    ? `${cause.code}: ${cause.message}`
    : cause.message;

const isSchemaMismatch = (cause: DatabaseCause | undefined): boolean =>
  cause !== undefined &&
  /has no column named|no such column|no such table|table .+ has \d+ columns but \d+ values were supplied/i.test(
    cause.message,
  );

const isBusyOrLocked = (cause: DatabaseCause): boolean =>
  cause.code?.startsWith("SQLITE_BUSY") === true ||
  cause.code?.startsWith("SQLITE_LOCKED") === true ||
  cause.errno === 5 ||
  cause.errno === 6 ||
  /database(?: table)? is locked/i.test(cause.message);

/** ほかの接続がロックしている間の、待てば直りうるエラーか。 */
export const isDatabaseLocked = (error: unknown): boolean => {
  const cause = extractDatabaseCause(error);
  return cause !== undefined && isBusyOrLocked(cause);
};

/** ログや記録に残すエラーコード。SQL の値が入りうる message は返さない。 */
export const databaseErrorCode = (error: unknown): string => {
  const cause = extractDatabaseCause(error);
  return (
    cause?.code ??
    (cause?.errno === undefined ? "UNKNOWN" : `SQLITE_ERRNO_${cause.errno}`)
  );
};

const isReadOnly = (cause: DatabaseCause): boolean =>
  cause.code?.startsWith("SQLITE_READONLY") === true ||
  cause.errno === 8 ||
  /readonly database/i.test(cause.message);

const isConstraint = (cause: DatabaseCause): boolean =>
  cause.code?.startsWith("SQLITE_CONSTRAINT") === true ||
  cause.errno === 19 ||
  /constraint failed/i.test(cause.message);

const isIoOrFull = (cause: DatabaseCause): boolean =>
  cause.code === "SQLITE_FULL" ||
  cause.code?.startsWith("SQLITE_IOERR") === true ||
  cause.errno === 10 ||
  cause.errno === 13;

const formatUnknownMigrations = (migrations: readonly string[]): string => {
  const shown = migrations.slice(0, 3).join("、");
  return migrations.length > 3
    ? `${shown} ほか ${migrations.length - 3} 件`
    : shown;
};

/**
 * DatabaseError の原因（ロック・制約違反・スキーマ不整合など）を、
 * 呼び出し側が再試行や再起動の判断に使える文にする（#634）。
 */
export const describeDatabaseError = (
  error: Error,
  options: { unknownMigrations?: readonly string[] } = {},
): string => {
  const cause = extractDatabaseCause(error);
  const detail = cause === undefined ? undefined : formatCauseDetail(cause);
  const unknown = options.unknownMigrations ?? [];

  if (unknown.length > 0 && (cause === undefined || isSchemaMismatch(cause))) {
    const suffix = detail === undefined ? "" : `（詳細: ${detail}）`;
    return `DB のスキーマがこのプロセスの monet より新しくなっています（未対応のマイグレーション: ${formatUnknownMigrations(unknown)}）。monet の更新後に古い MCP プロセスが起動したままになっている可能性があるため、Claude Desktop や MCP クライアントを再起動してください${suffix}`;
  }

  if (cause === undefined || detail === undefined) {
    return error.message;
  }

  if (isSchemaMismatch(cause)) {
    return `DB のスキーマが一致しません（${detail}）。monet の更新後に古い MCP プロセスが起動したままになっている可能性があるため、Claude Desktop や MCP クライアントを再起動してください`;
  }

  if (isBusyOrLocked(cause)) {
    return `DB が他の処理によってロックされています（${detail}）。少し待ってから再試行してください`;
  }

  if (isReadOnly(cause)) {
    return `DB が読み取り専用のため書き込めません（${detail}）。ファイル権限や実行環境の制限を確認してください`;
  }

  if (isConstraint(cause)) {
    const staleHint =
      unknown.length > 0
        ? `（なお、このプロセスが未対応のマイグレーション: ${formatUnknownMigrations(unknown)} が DB に適用済みです。monet 更新後に MCP クライアントを再起動していない場合は再起動してください）`
        : "";
    return `DB の制約違反により保存できませんでした（${detail}）${staleHint}`;
  }

  if (isIoOrFull(cause)) {
    return `DB の読み書きエラーが発生しました（${detail}）。ディスクの空き容量やファイルの状態を確認してください`;
  }

  return detail;
};
