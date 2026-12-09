import type { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { readAppState } from "./app-state.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { appState } from "./schema.ts";

/** 自動バックアップの間隔（1 日 1 回）。 */
export const BACKUP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** 失敗時に自動で再試行するまでの待ち時間（1 時間）。 */
export const BACKUP_RETRY_MS = 60 * 60 * 1000;
/** 起動中に予定時刻の超過を確かめる間隔（1 分）。 */
export const BACKUP_POLL_MS = 60 * 1000;
/** Monet が作成したバックアップの保持世代数。 */
export const BACKUP_RETENTION_COUNT = 7;

const AUTO_BACKUP_SETTINGS_KEY = "auto_backup_settings";
const AUTO_BACKUP_STATUS_KEY = "auto_backup_status";

/** Monet が作成した完成済みバックアップのファイル名（日時降順で並べられる）。 */
const BACKUP_FILE_PATTERN = /^monet-backup-\d{8}-\d{6}(?:-\d{3})?\.sqlite$/;

export class BackupDirectoryInvalidError extends ErrorFactory({
  name: "BackupDirectoryInvalidError",
  message: (fields) =>
    `バックアップの保存先「${fields.directory}」は絶対パスで指定してください。`,
  fields: ErrorFactory.fields<{ directory: string }>(),
}) {}

export class BackupExecutionError extends ErrorFactory({
  name: "BackupExecutionError",
  message: (fields) => fields.reason,
  fields: ErrorFactory.fields<{ directory: string; reason: string }>(),
}) {}

export type AutoBackupSettings = {
  enabled: boolean;
  /** 利用者が指定した保存先。null のときは DB と同じディレクトリの `backups` を使う。 */
  directory: string | null;
};

export type AutoBackupFailure = {
  at: string;
  message: string;
};

export type AutoBackupStatus = {
  enabled: boolean;
  /** 利用者が指定した保存先（未指定なら null）。 */
  directory: string | null;
  /** 実際にバックアップを保存するディレクトリ。 */
  resolvedDirectory: string;
  /** 初期値の保存先ディレクトリ（DB と同じディレクトリの `backups`）。 */
  defaultDirectory: string;
  /** 保持する世代数。 */
  retentionCount: number;
  /** 前回の成功日時（ISO 文字列）。まだ成功していなければ null。 */
  lastSuccessAt: string | null;
  /** 前回成功したバックアップファイルのパス。 */
  lastBackupPath: string | null;
  /** 直近の失敗情報。直近が成功しているか未失敗なら null。 */
  lastError: AutoBackupFailure | null;
  /** バックアップを作成中か。 */
  running: boolean;
};

type PersistedStatus = {
  lastSuccessAt: string | null;
  lastBackupPath: string | null;
  lastError: AutoBackupFailure | null;
};

/** 使用中の DB と同じディレクトリの `backups` を初期値として返す。 */
export const defaultBackupDirectory = (dbPath: string): string =>
  path.join(path.dirname(path.resolve(dbPath)), "backups");

/**
 * 利用者が入力した保存先を正規化する。空文字なら初期値に戻す（null）。
 * `~` はホームディレクトリへ展開し、絶対パスでなければエラーを返す。
 */
export const normalizeBackupDirectory = (
  input: string | null,
  homeDir = os.homedir(),
): Result.Result<string | null, BackupDirectoryInvalidError> => {
  if (input === null) return Result.succeed(null);
  const trimmed = input.trim();
  if (trimmed === "") return Result.succeed(null);
  const expanded =
    trimmed === "~"
      ? homeDir
      : trimmed.startsWith("~/") || trimmed.startsWith("~\\")
        ? path.join(homeDir, trimmed.slice(2))
        : trimmed;
  if (!path.isAbsolute(expanded)) {
    return Result.fail(new BackupDirectoryInvalidError({ directory: trimmed }));
  }
  return Result.succeed(path.resolve(expanded));
};

const pad2 = (value: number): string => String(value).padStart(2, "0");
const pad3 = (value: number): string => String(value).padStart(3, "0");

/** ローカル日時の分かるバックアップファイル名を作る。 */
export const formatBackupFilename = (date: Date, suffix?: number): string => {
  const stamp = [
    date.getFullYear(),
    pad2(date.getMonth() + 1),
    pad2(date.getDate()),
    "-",
    pad2(date.getHours()),
    pad2(date.getMinutes()),
    pad2(date.getSeconds()),
  ].join("");
  return suffix === undefined
    ? `monet-backup-${stamp}.sqlite`
    : `monet-backup-${stamp}-${pad3(suffix)}.sqlite`;
};

/** Monet が作成した完成済みバックアップファイルか判定する（一時ファイルや他ファイルは対象外）。 */
export const isManagedBackupFile = (name: string): boolean =>
  BACKUP_FILE_PATTERN.test(name);

const formatBackupFailureReason = (
  error: unknown,
  directory: string,
): string => {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") {
    return `保存先（${directory}）に書き込めませんでした。フォルダの書き込み権限を確認してください。`;
  }
  if (code === "ENOTDIR" || code === "EEXIST") {
    return `保存先（${directory}）をフォルダとして用意できませんでした。別のフォルダを指定してください。`;
  }
  if (code === "ENOSPC") {
    return `保存先（${directory}）の空き容量が不足しています。`;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return `バックアップを作成できませんでした: ${detail}`;
};

const chooseFinalFilename = (directory: string, date: Date): string => {
  const base = formatBackupFilename(date);
  if (!existsSync(path.join(directory, base))) return base;
  for (let i = 1; i <= 999; i += 1) {
    const candidate = formatBackupFilename(date, i);
    if (!existsSync(path.join(directory, candidate))) return candidate;
  }
  return `monet-backup-${date.getTime()}.sqlite`;
};

/** Monet が作成したバックアップのうち、直近 retentionCount 世代だけを残して古い世代を削除する。 */
export const pruneOldBackups = (
  directory: string,
  retentionCount = BACKUP_RETENTION_COUNT,
): void => {
  let entries: { name: string; isFile: () => boolean }[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    console.warn("バックアップの世代整理でフォルダを読めませんでした:", error);
    return;
  }
  const managed = entries
    .filter((entry) => entry.isFile() && isManagedBackupFile(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a));
  for (const stale of managed.slice(retentionCount)) {
    try {
      unlinkSync(path.join(directory, stale));
    } catch (error) {
      console.warn(
        `古いバックアップ（${stale}）を削除できませんでした:`,
        error,
      );
    }
  }
};

/**
 * SQLite の `VACUUM INTO` で整合性のある単一ファイルのスナップショットを作成する（#649）。
 * 作成中は一時ファイル（`.tmp`）に書き出し、完了後にリネームして確定する。
 * 古い世代の整理は新しいバックアップが確定したあとにだけ行う。
 */
export const createSqliteBackup = ({
  sqlite,
  directory,
  now = new Date(),
  retentionCount = BACKUP_RETENTION_COUNT,
}: {
  sqlite: Database;
  directory: string;
  now?: Date;
  retentionCount?: number;
}): Result.Result<
  { path: string; createdAt: string },
  BackupExecutionError
> => {
  let tmpPath: string | undefined;
  try {
    mkdirSync(directory, { recursive: true });
    const finalName = chooseFinalFilename(directory, now);
    const finalPath = path.join(directory, finalName);
    tmpPath = path.join(directory, `.${finalName}.${crypto.randomUUID()}.tmp`);
    sqlite.query("VACUUM INTO ?").run(tmpPath);
    renameSync(tmpPath, finalPath);
    tmpPath = undefined;
    pruneOldBackups(directory, retentionCount);
    return Result.succeed({ path: finalPath, createdAt: now.toISOString() });
  } catch (error) {
    if (tmpPath !== undefined) {
      try {
        rmSync(tmpPath, { force: true });
      } catch {
        // 一時ファイルの削除失敗は元のエラーを優先する
      }
    }
    return Result.fail(
      new BackupExecutionError({
        directory,
        reason: formatBackupFailureReason(error, directory),
        cause: error,
      }),
    );
  }
};

const parseSettings = (raw: unknown): AutoBackupSettings => {
  if (raw === null || typeof raw !== "object") {
    return { enabled: false, directory: null };
  }
  const value = raw as Record<string, unknown>;
  return {
    enabled: value.enabled === true,
    directory: typeof value.directory === "string" ? value.directory : null,
  };
};

const parseStatus = (raw: unknown): PersistedStatus => {
  if (raw === null || typeof raw !== "object") {
    return { lastSuccessAt: null, lastBackupPath: null, lastError: null };
  }
  const value = raw as Record<string, unknown>;
  const rawError = value.lastError;
  const lastError =
    rawError !== null &&
    typeof rawError === "object" &&
    typeof (rawError as Record<string, unknown>).at === "string" &&
    typeof (rawError as Record<string, unknown>).message === "string"
      ? {
          at: (rawError as Record<string, unknown>).at as string,
          message: (rawError as Record<string, unknown>).message as string,
        }
      : null;
  return {
    lastSuccessAt:
      typeof value.lastSuccessAt === "string" ? value.lastSuccessAt : null,
    lastBackupPath:
      typeof value.lastBackupPath === "string" ? value.lastBackupPath : null,
    lastError,
  };
};

const writeAppState = (
  db: Db,
  key: string,
  value: unknown,
): Result.Result<void, DatabaseError> =>
  Result.try({
    try: () => {
      const updatedAt = new Date();
      db.insert(appState)
        .values({ key, value, updatedAt })
        .onConflictDoUpdate({
          target: appState.key,
          set: { value, updatedAt },
        })
        .run();
    },
    catch: (cause) => new DatabaseError({ cause }),
  });

/**
 * 自動バックアップの設定・状態管理と定期実行スケジューラ（#649）。
 */
export const createAutoBackupService = ({
  db,
  sqlite,
  defaultDirectory,
  homeDir = os.homedir(),
  now = () => new Date(),
  intervalMs = BACKUP_INTERVAL_MS,
  retryMs = BACKUP_RETRY_MS,
  pollMs = BACKUP_POLL_MS,
  retentionCount = BACKUP_RETENTION_COUNT,
}: {
  db: Db;
  sqlite: Database;
  defaultDirectory: string;
  homeDir?: string;
  now?: () => Date;
  intervalMs?: number;
  retryMs?: number;
  pollMs?: number;
  retentionCount?: number;
}) => {
  let running = false;

  const readSettings = (): Result.Result<AutoBackupSettings, DatabaseError> =>
    Result.try({
      try: () => parseSettings(readAppState(db, AUTO_BACKUP_SETTINGS_KEY)),
      catch: (cause) => new DatabaseError({ cause }),
    });

  const readStatus = (): Result.Result<PersistedStatus, DatabaseError> =>
    Result.try({
      try: () => parseStatus(readAppState(db, AUTO_BACKUP_STATUS_KEY)),
      catch: (cause) => new DatabaseError({ cause }),
    });

  const buildStatus = (
    settings: AutoBackupSettings,
    status: PersistedStatus,
  ): AutoBackupStatus => ({
    enabled: settings.enabled,
    directory: settings.directory,
    resolvedDirectory: settings.directory ?? defaultDirectory,
    defaultDirectory,
    retentionCount,
    lastSuccessAt: status.lastSuccessAt,
    lastBackupPath: status.lastBackupPath,
    lastError: status.lastError,
    running,
  });

  const getStatus = (): Result.Result<AutoBackupStatus, DatabaseError> =>
    Result.pipe(
      readSettings(),
      Result.andThen((settings) =>
        Result.pipe(
          readStatus(),
          Result.map((status) => buildStatus(settings, status)),
        ),
      ),
    );

  const isDue = (status: PersistedStatus, currentTime: Date): boolean => {
    if (status.lastSuccessAt === null) return true;
    const lastMs = Date.parse(status.lastSuccessAt);
    if (Number.isNaN(lastMs)) return true;
    return currentTime.getTime() - lastMs >= intervalMs;
  };

  const canRetry = (status: PersistedStatus, currentTime: Date): boolean => {
    if (status.lastError === null) return true;
    const errorMs = Date.parse(status.lastError.at);
    if (Number.isNaN(errorMs)) return true;
    return currentTime.getTime() - errorMs >= retryMs;
  };

  /** バックアップを 1 回実行し、成功・失敗を永続化して最新状態を返す。 */
  const runNow = (): Result.Result<AutoBackupStatus, DatabaseError> =>
    Result.pipe(
      readSettings(),
      Result.andThen((settings) =>
        Result.pipe(
          readStatus(),
          Result.andThen((currentStatus) => {
            if (running) {
              return Result.succeed(buildStatus(settings, currentStatus));
            }
            running = true;
            const currentTime = now();
            const targetDir = settings.directory ?? defaultDirectory;
            const backup = createSqliteBackup({
              sqlite,
              directory: targetDir,
              now: currentTime,
              retentionCount,
            });
            running = false;
            const nextStatus: PersistedStatus = Result.isSuccess(backup)
              ? {
                  lastSuccessAt: backup.value.createdAt,
                  lastBackupPath: backup.value.path,
                  lastError: null,
                }
              : {
                  // 失敗しても前回の成功日時と有効なバックアップ情報は保持する
                  lastSuccessAt: currentStatus.lastSuccessAt,
                  lastBackupPath: currentStatus.lastBackupPath,
                  lastError: {
                    at: currentTime.toISOString(),
                    message: backup.error.message,
                  },
                };
            return Result.pipe(
              writeAppState(db, AUTO_BACKUP_STATUS_KEY, nextStatus),
              Result.map(() => buildStatus(settings, nextStatus)),
            );
          }),
        ),
      ),
    );

  /** 自動バックアップが有効で予定を過ぎていれば 1 回作成する。 */
  const runIfDue = (options?: {
    ignoreRetryCooldown?: boolean;
  }): Result.Result<AutoBackupStatus, DatabaseError> =>
    Result.pipe(
      readSettings(),
      Result.andThen((settings) =>
        Result.pipe(
          readStatus(),
          Result.andThen((currentStatus) => {
            const currentTime = now();
            if (
              !settings.enabled ||
              !isDue(currentStatus, currentTime) ||
              (!options?.ignoreRetryCooldown &&
                !canRetry(currentStatus, currentTime))
            ) {
              return Result.succeed(buildStatus(settings, currentStatus));
            }
            return runNow();
          }),
        ),
      ),
    );

  const updateSettings = (input: {
    enabled?: boolean | undefined;
    directory?: string | null | undefined;
  }): Result.Result<
    AutoBackupStatus,
    BackupDirectoryInvalidError | DatabaseError
  > =>
    Result.pipe(
      readSettings(),
      Result.andThen((current) =>
        Result.pipe(
          input.directory === undefined
            ? Result.succeed(current.directory)
            : normalizeBackupDirectory(input.directory, homeDir),
          Result.andThen((directory) => {
            const next: AutoBackupSettings = {
              enabled: input.enabled ?? current.enabled,
              directory,
            };
            const directoryChanged = directory !== current.directory;
            const justEnabled = !current.enabled && next.enabled;
            return Result.pipe(
              writeAppState(db, AUTO_BACKUP_SETTINGS_KEY, next),
              Result.andThen(() =>
                next.enabled && (justEnabled || directoryChanged)
                  ? runIfDue({ ignoreRetryCooldown: true })
                  : getStatus(),
              ),
            );
          }),
        ),
      ),
    );

  /** 通常起動時の定期チェックを始める。起動直後にも未実行分を 1 回確認する。 */
  const begin = (): (() => void) => {
    const initial = runIfDue({ ignoreRetryCooldown: true });
    if (Result.isFailure(initial)) {
      console.warn("自動バックアップの確認に失敗しました:", initial.error);
    }
    const timer = setInterval(() => {
      const result = runIfDue();
      if (Result.isFailure(result)) {
        console.warn("自動バックアップの確認に失敗しました:", result.error);
      }
    }, pollMs);
    timer.unref();
    return () => clearInterval(timer);
  };

  return {
    getStatus,
    updateSettings,
    runNow,
    runIfDue,
    begin,
  };
};

export type AutoBackupService = ReturnType<typeof createAutoBackupService>;
