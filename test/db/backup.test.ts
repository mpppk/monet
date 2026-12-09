import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import {
  BACKUP_INTERVAL_MS,
  BackupDirectoryInvalidError,
  createAutoBackupService,
  defaultBackupDirectory,
  isManagedBackupFile,
  normalizeBackupDirectory,
} from "../../src/db/backup.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";

const tempDirs: string[] = [];
const makeTempDir = (prefix = "monet-backup-test-") => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      chmodSync(dir, 0o755);
    } catch {
      // 権限変更していなければ無視
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("バックアップのパス解決とファイル名（#649）", () => {
  test("defaultBackupDirectory は使用中 DB と同じディレクトリの backups を返す", () => {
    expect(defaultBackupDirectory("/tmp/data/monet/db.sqlite")).toBe(
      "/tmp/data/monet/backups",
    );
  });

  test("normalizeBackupDirectory は空欄で null、~ を展開し、相対パスは拒否する", () => {
    expect(
      Result.unwrap(normalizeBackupDirectory("", "/home/alice")),
    ).toBeNull();
    expect(
      Result.unwrap(normalizeBackupDirectory("   ", "/home/alice")),
    ).toBeNull();
    expect(
      Result.unwrap(normalizeBackupDirectory("~/my-backups", "/home/alice")),
    ).toBe("/home/alice/my-backups");
    const invalid = normalizeBackupDirectory("relative/path", "/home/alice");
    expect(Result.isFailure(invalid)).toBe(true);
    if (Result.isFailure(invalid)) {
      expect(invalid.error).toBeInstanceOf(BackupDirectoryInvalidError);
    }
  });
});

describe("自動バックアップのスケジュール・復元・世代整理・失敗時挙動（#649）", () => {
  test("有効化で 1 回作成し、1 日 1 回と休止後の次回起動で 1 回作成される", () => {
    const root = makeTempDir();
    const dbPath = path.join(root, "db.sqlite");
    const opened = Result.unwrap(openDatabase(dbPath));
    try {
      let currentMs = Date.parse("2026-12-01T09:00:00.000Z");
      const service = createAutoBackupService({
        db: opened.db,
        sqlite: opened.sqlite,
        defaultDirectory: defaultBackupDirectory(dbPath),
        now: () => new Date(currentMs),
      });

      const initial = Result.unwrap(service.getStatus());
      expect(initial.enabled).toBe(false);
      expect(initial.resolvedDirectory).toBe(path.join(root, "backups"));
      expect(initial.lastSuccessAt).toBeNull();

      // 有効にすると未実行なので直ちに 1 回作成される
      const enabled = Result.unwrap(service.updateSettings({ enabled: true }));
      expect(enabled.enabled).toBe(true);
      expect(enabled.lastSuccessAt).toBe("2026-12-01T09:00:00.000Z");
      expect(enabled.lastBackupPath).not.toBeNull();
      expect(existsSync(enabled.lastBackupPath as string)).toBe(true);
      expect(
        readdirSync(enabled.resolvedDirectory).filter(isManagedBackupFile),
      ).toHaveLength(1);

      // 24 時間未満では追加作成されない
      currentMs += BACKUP_INTERVAL_MS - 1_000;
      const beforeDue = Result.unwrap(service.runIfDue());
      expect(beforeDue.lastSuccessAt).toBe("2026-12-01T09:00:00.000Z");
      expect(
        readdirSync(enabled.resolvedDirectory).filter(isManagedBackupFile),
      ).toHaveLength(1);

      // 24 時間経過すると 2 回目が作成される
      currentMs += 1_000;
      const afterDue = Result.unwrap(service.runIfDue());
      expect(afterDue.lastSuccessAt).toBe("2026-12-02T09:00:00.000Z");
      expect(
        readdirSync(enabled.resolvedDirectory).filter(isManagedBackupFile),
      ).toHaveLength(2);
    } finally {
      opened.sqlite.close();
    }

    // 終了して 2 日経過したあとに再起動すると、begin() で 1 回作成される
    const reopened = Result.unwrap(openDatabase(dbPath));
    try {
      const restartedMs = Date.parse("2026-12-04T10:30:00.000Z");
      const restarted = createAutoBackupService({
        db: reopened.db,
        sqlite: reopened.sqlite,
        defaultDirectory: defaultBackupDirectory(dbPath),
        now: () => new Date(restartedMs),
      });
      const stop = restarted.begin();
      stop();
      const status = Result.unwrap(restarted.getStatus());
      expect(status.lastSuccessAt).toBe("2026-12-04T10:30:00.000Z");
      expect(
        readdirSync(status.resolvedDirectory).filter(isManagedBackupFile),
      ).toHaveLength(3);
    } finally {
      reopened.sqlite.close();
    }
  });

  test("使用中 DB から作ったバックアップを別の DB として開き、タスク・会話・Wiki ノートを確認できる", () => {
    const root = makeTempDir();
    const dbPath = path.join(root, "db.sqlite");
    const opened = Result.unwrap(openDatabase(dbPath));
    let backupPath = "";
    try {
      const environments = createEnvironmentRepository(opened.db);
      const tasks = createTaskRepository(opened.db);
      const chats = createChatRepository(opened.db);
      const wiki = createWikiRepository(opened.db);

      const env = Result.unwrap(
        environments.createEnvironment({
          name: "バックアップ検証環境",
          directories: [root],
        }),
      );
      const task = Result.unwrap(
        tasks.createTask({
          name: "移行テストタスク",
          environmentId: env.id,
        }),
      );
      const chat = Result.unwrap(
        chats.createChat({
          id: crypto.randomUUID(),
          title: "バックアップ会話",
          cwd: root,
          taskId: task.id,
        }),
      );
      Result.unwrap(
        chats.saveMessage(chat.id, {
          id: "msg-user-1",
          role: "user",
          parts: [{ type: "text", text: "バックアップの確認メッセージ" }],
        }),
      );
      Result.unwrap(
        wiki.createPage({
          wikiId: env.wikiId as string,
          title: "復元テストノート",
          aliases: ["restore"],
          body: "バックアップから復元された本文です。",
        }),
      );

      const service = createAutoBackupService({
        db: opened.db,
        sqlite: opened.sqlite,
        defaultDirectory: defaultBackupDirectory(dbPath),
        now: () => new Date("2026-12-05T12:00:00.000Z"),
      });
      const status = Result.unwrap(service.runNow());
      expect(status.lastError).toBeNull();
      backupPath = status.lastBackupPath as string;
      expect(existsSync(backupPath)).toBe(true);
    } finally {
      opened.sqlite.close();
    }

    // バックアップファイルを別 DB として開いて検証する
    const restored = Result.unwrap(openDatabase(backupPath));
    try {
      const restoredTasks = Result.unwrap(
        createTaskRepository(restored.db).listTasks(),
      );
      expect(restoredTasks.map((t) => t.name)).toContain("移行テストタスク");

      const restoredChats = Result.unwrap(
        createChatRepository(restored.db).listChats(),
      );
      const chat = restoredChats.find((c) => c.title === "バックアップ会話");
      expect(chat).toBeDefined();
      const loaded = Result.unwrap(
        createChatRepository(restored.db).getChat(chat?.id as string),
      );
      expect(JSON.stringify(loaded.messages)).toContain(
        "バックアップの確認メッセージ",
      );

      const restoredEnvs = Result.unwrap(
        createEnvironmentRepository(restored.db).listEnvironments(),
      );
      const env = restoredEnvs.find((e) => e.name === "バックアップ検証環境");
      expect(env?.wikiId).not.toBeNull();
      const pages = Result.unwrap(
        createWikiRepository(restored.db).listPages(env?.wikiId as string),
      );
      expect(pages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            title: "復元テストノート",
            body: "バックアップから復元された本文です。",
          }),
        ]),
      );
    } finally {
      restored.sqlite.close();
    }
  });

  test("直近 7 世代だけ保持し、指定先のほかのファイルやフォルダは削除しない", () => {
    const root = makeTempDir();
    const dbPath = path.join(root, "db.sqlite");
    const customDir = path.join(root, "custom-backups");
    mkdirSync(customDir, { recursive: true });
    const unrelatedFile = path.join(customDir, "keep-me.txt");
    const unrelatedDb = path.join(customDir, "manual-copy.sqlite");
    const unrelatedSubdir = path.join(customDir, "archive");
    writeFileSync(unrelatedFile, "do not delete");
    writeFileSync(unrelatedDb, "do not delete");
    mkdirSync(unrelatedSubdir);

    const opened = Result.unwrap(openDatabase(dbPath));
    try {
      let currentMs = Date.parse("2026-12-01T00:00:00.000Z");
      const service = createAutoBackupService({
        db: opened.db,
        sqlite: opened.sqlite,
        defaultDirectory: defaultBackupDirectory(dbPath),
        now: () => new Date(currentMs),
      });
      Result.unwrap(service.updateSettings({ directory: customDir }));

      // 9 世代作成する
      for (let i = 0; i < 9; i += 1) {
        currentMs += BACKUP_INTERVAL_MS;
        const status = Result.unwrap(service.runNow());
        expect(status.lastError).toBeNull();
      }

      const files = readdirSync(customDir);
      const managed = files.filter(isManagedBackupFile).sort();
      expect(managed).toHaveLength(7);
      // 最も古い 2 世代（12/02, 12/03）が消え、直近 7 世代（12/04〜12/10）が残る
      expect(managed[0]).toContain("20261204-");
      expect(managed[6]).toContain("20261210-");
      // ほかのファイル・サブフォルダはそのまま残る
      expect(existsSync(unrelatedFile)).toBe(true);
      expect(existsSync(unrelatedDb)).toBe(true);
      expect(existsSync(unrelatedSubdir)).toBe(true);
    } finally {
      opened.sqlite.close();
    }
  });

  test("作成に失敗しても前回の成功日時・有効なバックアップ・他ファイルが残り、一時ファイルも残らない", () => {
    const root = makeTempDir();
    const dbPath = path.join(root, "db.sqlite");
    const backupDir = path.join(root, "backups");
    const blockedPath = path.join(root, "not-a-directory");
    writeFileSync(blockedPath, "file blocking mkdir");

    const opened = Result.unwrap(openDatabase(dbPath));
    try {
      let currentMs = Date.parse("2026-12-01T08:00:00.000Z");
      const service = createAutoBackupService({
        db: opened.db,
        sqlite: opened.sqlite,
        defaultDirectory: backupDir,
        now: () => new Date(currentMs),
      });

      // 1 回目成功
      const first = Result.unwrap(service.runNow());
      expect(first.lastSuccessAt).toBe("2026-12-01T08:00:00.000Z");
      expect(first.lastError).toBeNull();
      const firstFile = first.lastBackupPath as string;
      expect(existsSync(firstFile)).toBe(true);

      // 書き込み不可（通常ファイルを保存先に指定）にして失敗させる
      currentMs += 60_000;
      Result.unwrap(service.updateSettings({ directory: blockedPath }));
      const failed = Result.unwrap(service.runNow());
      expect(failed.lastSuccessAt).toBe("2026-12-01T08:00:00.000Z");
      expect(failed.lastBackupPath).toBe(firstFile);
      expect(failed.lastError).not.toBeNull();
      expect(failed.lastError?.at).toBe("2026-12-01T08:01:00.000Z");
      expect(existsSync(firstFile)).toBe(true);

      // 読み取り専用ディレクトリに対する失敗でも一時ファイルが残らず既存バックアップが消えない
      const readonlyDir = path.join(root, "readonly-backups");
      mkdirSync(readonlyDir);
      const keepFile = path.join(readonlyDir, "keep.txt");
      writeFileSync(keepFile, "safe");
      chmodSync(readonlyDir, 0o555);
      try {
        currentMs += 60_000;
        Result.unwrap(service.updateSettings({ directory: readonlyDir }));
        const roFailed = Result.unwrap(service.runNow());
        // root ユーザ環境以外では EACCES で失敗する
        if (process.getuid?.() !== 0) {
          expect(roFailed.lastError).not.toBeNull();
          expect(roFailed.lastSuccessAt).toBe("2026-12-01T08:00:00.000Z");
          expect(roFailed.lastBackupPath).toBe(firstFile);
        }
        expect(existsSync(keepFile)).toBe(true);
        expect(
          readdirSync(readonlyDir).some((name) => name.endsWith(".tmp")),
        ).toBe(false);
      } finally {
        chmodSync(readonlyDir, 0o755);
      }

      // 元の保存先に戻して再試行すると成功し、エラーが解消される
      currentMs += 60_000;
      Result.unwrap(service.updateSettings({ directory: null }));
      const recovered = Result.unwrap(service.runNow());
      expect(recovered.lastError).toBeNull();
      expect(recovered.lastSuccessAt).toBe("2026-12-01T08:03:00.000Z");
    } finally {
      opened.sqlite.close();
    }
  });
});
