import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import { DatabaseError } from "../../src/db/chat-repository.ts";
import { describeDatabaseError } from "../../src/db/database-error.ts";
import { openDatabase } from "../../src/db/index.ts";
import { findUnknownMigrations } from "../../src/db/migrate.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";

const temps: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(path.join(tmpdir(), "monet-db-err-"));
  temps.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true });
});

describe("describeDatabaseError（#634）", () => {
  test("SQLITE_BUSY はロック中であり再試行できることを返す", () => {
    const dbPath = path.join(tempDir(), "busy.sqlite");
    const db1 = new Database(dbPath);
    db1.exec(
      "PRAGMA journal_mode = WAL; CREATE TABLE t (id INTEGER PRIMARY KEY);",
    );
    const db2 = new Database(dbPath);
    db2.exec("PRAGMA busy_timeout = 10;");
    db1.exec("BEGIN IMMEDIATE; INSERT INTO t VALUES (1);");
    try {
      let caught: unknown;
      try {
        db2.exec("INSERT INTO t VALUES (2);");
      } catch (error) {
        caught = error;
      }
      const text = describeDatabaseError(new DatabaseError({ cause: caught }));
      expect(text).toContain("ロック");
      expect(text).toContain("SQLITE_BUSY");
      expect(text).toContain("再試行");
    } finally {
      db1.exec("ROLLBACK;");
      db1.close();
      db2.close();
    }
  });

  test("外部キー制約違反は制約違反と元のエラー内容を返す", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec(
      "PRAGMA foreign_keys = ON; CREATE TABLE p (id TEXT PRIMARY KEY); CREATE TABLE c (id TEXT PRIMARY KEY, pid TEXT REFERENCES p(id));",
    );
    let caught: unknown;
    try {
      sqlite.exec("INSERT INTO c (id, pid) VALUES ('1', 'missing')");
    } catch (error) {
      caught = error;
    } finally {
      sqlite.close();
    }
    const text = describeDatabaseError(new DatabaseError({ cause: caught }));
    expect(text).toContain("制約違反");
    expect(text).toContain("SQLITE_CONSTRAINT_FOREIGNKEY");
    expect(text).toContain("FOREIGN KEY constraint failed");
  });

  test("列削除などのスキーマ不整合で未対応のマイグレーションがあれば再起動を案内する", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("CREATE TABLE tasks (id TEXT PRIMARY KEY);");
    let caught: unknown;
    try {
      sqlite.exec("INSERT INTO tasks (id, next_action) VALUES ('1', '')");
    } catch (error) {
      caught = error;
    } finally {
      sqlite.close();
    }
    const withUnknown = describeDatabaseError(
      new DatabaseError({ cause: caught }),
      { unknownMigrations: ["0048_remove_task_goals", "0050_feedback"] },
    );
    expect(withUnknown).toContain("0048_remove_task_goals");
    expect(withUnknown).toContain(
      "table tasks has no column named next_action",
    );
    expect(withUnknown).toContain("再起動");

    const withoutUnknown = describeDatabaseError(
      new DatabaseError({ cause: caught }),
    );
    expect(withoutUnknown).toContain("スキーマが一致しません");
    expect(withoutUnknown).toContain(
      "table tasks has no column named next_action",
    );
    expect(withoutUnknown).toContain("再起動");
  });

  test("読み取り専用エラーやディスク容量不足、cause 無しを適切に整形する", () => {
    const readonlyCause = Object.assign(
      new Error("attempt to write a readonly database"),
      { name: "SQLiteError", code: "SQLITE_READONLY", errno: 8 },
    );
    expect(
      describeDatabaseError(new DatabaseError({ cause: readonlyCause })),
    ).toContain("読み取り専用");

    const fullCause = Object.assign(new Error("database or disk is full"), {
      name: "SQLiteError",
      code: "SQLITE_FULL",
      errno: 13,
    });
    expect(
      describeDatabaseError(new DatabaseError({ cause: fullCause })),
    ).toContain("ディスクの空き容量");

    expect(describeDatabaseError(new DatabaseError())).toBe(
      "A database error occurred",
    );
  });
});

describe("findUnknownMigrations（#634）", () => {
  test("このプロセスが知らない適用済みマイグレーションだけを返す", () => {
    const opened = openDatabase(":memory:");
    if (Result.isFailure(opened)) throw opened.error;
    const { sqlite } = opened.value;
    try {
      expect(findUnknownMigrations(sqlite)).toEqual([]);
      sqlite
        .query("INSERT INTO __migrations (name, applied_at) VALUES (?, ?)")
        .run("9999_future_schema", Date.now());
      expect(findUnknownMigrations(sqlite)).toEqual(["9999_future_schema"]);
    } finally {
      sqlite.close();
    }
  });

  test("__migrations テーブルが無い DB でも例外を投げずに空配列を返す", () => {
    const sqlite = new Database(":memory:");
    try {
      expect(findUnknownMigrations(sqlite)).toEqual([]);
    } finally {
      sqlite.close();
    }
  });
});

describe("createTask の書き込みトランザクション（#634）", () => {
  test("既存環境への作成でも BEGIN IMMEDIATE で busy_timeout 分待ってから失敗する", () => {
    const dbPath = path.join(tempDir(), "immediate.sqlite");
    const first = openDatabase(dbPath);
    if (Result.isFailure(first)) throw first.error;
    const second = openDatabase(dbPath);
    if (Result.isFailure(second)) throw second.error;
    try {
      const created = createTaskRepository(first.value.db).createTask({
        name: "元のタスク",
      });
      if (Result.isFailure(created)) throw created.error;
      const environmentId = created.value.environmentId ?? "";

      second.value.sqlite.exec("PRAGMA busy_timeout = 80;");
      first.value.sqlite.exec("BEGIN IMMEDIATE;");
      first.value.sqlite.exec(
        `UPDATE tasks SET updated_at = ${Date.now()} WHERE id = '${created.value.id}';`,
      );
      const startedAt = performance.now();
      const result = createTaskRepository(second.value.db).createTask({
        name: "競合中のタスク",
        environmentId,
      });
      const elapsedMs = performance.now() - startedAt;

      expect(Result.isFailure(result)).toBe(true);
      // BEGIN DEFERRED だと SELECT 後の INSERT 昇格で busy_timeout を待たず即座（数 ms）に落ちる
      expect(elapsedMs).toBeGreaterThanOrEqual(60);
    } finally {
      first.value.sqlite.exec("ROLLBACK;");
      first.value.sqlite.close();
      second.value.sqlite.close();
    }
  });
});
