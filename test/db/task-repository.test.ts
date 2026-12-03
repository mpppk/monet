import { Database } from "bun:sqlite";
import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  type ChatRepository,
  createChatRepository,
} from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import * as schema from "../../src/db/schema.ts";
import {
  createTaskRepository,
  type TaskRepository,
} from "../../src/db/task-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) {
    throw result.error;
  }
  return result.value;
};

let tasks: TaskRepository;
let chats: ChatRepository;

beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  tasks = createTaskRepository(db);
  chats = createChatRepository(db);
});

describe("tasks", () => {
  test("作成・一覧（作った順）・名前変更", async () => {
    const a = unwrap(tasks.createTask({ name: "認可基盤" }));
    await Bun.sleep(5);
    const b = unwrap(tasks.createTask({ name: "家計簿" }));
    expect(unwrap(tasks.listTasks()).map((p) => p.id)).toEqual([a.id, b.id]);
    expect(unwrap(tasks.renameTask(a.id, "認可")).name).toBe("認可");
    expect(unwrap(tasks.getTask(a.id)).name).toBe("認可");
  });

  test("存在しないタスクは TaskNotFoundError", () => {
    for (const result of [
      tasks.getTask("missing"),
      tasks.renameTask("missing", "x"),
      tasks.deleteTask("missing"),
    ]) {
      expect(Result.isFailure(result)).toBe(true);
      if (Result.isFailure(result)) {
        expect(result.error.name).toBe("TaskNotFoundError");
      }
    }
  });

  test("タスクに会話を作り、所属を変えられる（更新日時は動かさない）", () => {
    const task = unwrap(tasks.createTask({ name: "p" }));
    const inTask = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    expect(inTask.taskId).toBe(task.id);

    const loose = unwrap(chats.createChat({ cwd: "/w" }));
    expect(loose.taskId).toBeNull();
    const moved = unwrap(chats.setTask(loose.id, task.id));
    expect(moved.taskId).toBe(task.id);
    expect(moved.updatedAt).toEqual(loose.updatedAt);
    expect(unwrap(chats.setTask(loose.id, null)).taskId).toBeNull();
  });

  test("タスクを消しても会話は残り、未所属に戻る", () => {
    const task = unwrap(tasks.createTask({ name: "p" }));
    const chat = unwrap(chats.createChat({ cwd: "/w", taskId: task.id }));
    unwrap(tasks.deleteTask(task.id));
    expect(unwrap(chats.getChat(chat.id)).chat.taskId).toBeNull();
  });

  test("存在しないタスクには所属させられない", () => {
    const chat = unwrap(chats.createChat({ cwd: "/w" }));
    expect(Result.isFailure(chats.setTask(chat.id, "missing"))).toBe(true);
  });
});

describe("タスクのスヌーズ（#325）", () => {
  const original = new Date("2030-06-01T00:00:00Z");
  const later = new Date("2030-06-01T01:00:00Z");

  test("設定時は保留になり、最後の予約だけを期限後に一度適用する", () => {
    const task = unwrap(tasks.createTask({ name: "設定を確認" }));
    expect(
      unwrap(
        tasks.setSnooze(task.id, {
          until: original,
          target: "done",
        }),
      ),
    ).toMatchObject({
      status: "on_hold",
      snoozedUntil: original,
      snoozeTarget: "done",
    });
    unwrap(tasks.setSnooze(task.id, { until: later, target: "needs_review" }));
    expect(unwrap(tasks.applyExpiredSnoozes(original))).toEqual([]);
    expect(unwrap(tasks.applyExpiredSnoozes(later))).toMatchObject([
      {
        id: task.id,
        status: "needs_review",
        snoozedUntil: null,
        snoozeTarget: null,
      },
    ]);
    expect(unwrap(tasks.applyExpiredSnoozes(later))).toEqual([]);
  });

  test("予約解除で状態を保持し、保留から変更すると古い予約は発動しない", () => {
    const task = unwrap(tasks.createTask({ name: "解除を確認" }));
    unwrap(tasks.setSnooze(task.id, { until: original, target: "done" }));
    expect(unwrap(tasks.setSnooze(task.id, null))).toMatchObject({
      status: "on_hold",
      snoozedUntil: null,
      snoozeTarget: null,
    });
    expect(unwrap(tasks.applyExpiredSnoozes(original))).toEqual([]);
    unwrap(tasks.setSnooze(task.id, { until: original, target: "done" }));
    unwrap(tasks.updateProgress(task.id, { progressNote: "変更前" }));
    expect(unwrap(tasks.getTask(task.id)).snoozedUntil).toEqual(original);
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    expect(unwrap(tasks.applyExpiredSnoozes(original))).toEqual([]);
    expect(unwrap(tasks.getTask(task.id))).toMatchObject({
      status: "in_progress",
      snoozedUntil: null,
      snoozeTarget: null,
    });
  });
});

describe("migration 0011_tasks", () => {
  test("プロジェクト・会話の所属・関連リンクは、タスクとしてそのまま残る", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    runMigrations(
      sqlite,
      MIGRATIONS.filter((m) => m.name < "0011"),
    );
    sqlite.exec("INSERT INTO wikis (id, name) VALUES ('p1', '認可基盤')");
    sqlite.exec(
      "INSERT INTO projects (id, name, wiki_id) VALUES ('p1', '認可基盤', 'p1')",
    );
    sqlite.exec(
      "INSERT INTO chats (id, title, cwd, project_id) VALUES ('c1', '会話', '/w', 'p1')",
    );
    sqlite.exec(
      "INSERT INTO project_links (id, project_id, url, label) VALUES ('l1', 'p1', 'https://example.com', '設計資料')",
    );

    expect(runMigrations(sqlite)).toEqual([
      "0011_tasks",
      "0012_environments",
      "0013_environment_description",
      "0014_wiki_page_qas",
      "0015_wiki_history",
      "0016_goal_runs",
      "0017_environment_without_wiki",
      "0018_task_archive",
      "0019_chat_context_usage",
      "0020_chat_archive",
      "0021_chat_agent",
      "0022_task_due_date",
      "0023_task_priority",
      "0024_task_description",
      "0025_task_snooze",
      "0026_task_private_wiki",
      "0027_task_tags",
      "0028_task_status_requests",
      "0029_task_manager_chats",
      "0030_scoped_notes",
      "0031_task_recommendations",
      "0032_task_start_at",
      "0033_task_snooze_suggestions",
      "0034_chat_recommendations",
      "0035_usage_records",
    ]);
    const db = drizzle(sqlite, { schema });
    expect(unwrap(createTaskRepository(db).getTask("p1"))).toMatchObject({
      name: "認可基盤",
      wikiId: "p1",
      dueDate: null,
      // 既存のタスクの開始日時は未設定（#443）
      startAt: null,
      priority: null,
      description: "",
    });
    expect(unwrap(createChatRepository(db).getChat("c1")).chat.taskId).toBe(
      "p1",
    );
    expect(sqlite.query("SELECT task_id, label FROM task_links").all()).toEqual(
      [{ task_id: "p1", label: "設計資料" }],
    );

    // 外部キーも新しい名前を指す（タスクを消すと会話は未所属に、リンクは消える）
    sqlite.exec("DELETE FROM tasks WHERE id = 'p1'");
    expect(sqlite.query("SELECT task_id FROM chats").all()).toEqual([
      { task_id: null },
    ]);
    expect(sqlite.query("SELECT count(*) AS n FROM task_links").get()).toEqual({
      n: 0,
    });
  });
});

describe("migration 0001_projects", () => {
  test("既存の会話とメッセージは未所属のまま残る", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const [init] = MIGRATIONS;
    if (init === undefined) throw new Error("no migrations");
    runMigrations(sqlite, [init]);
    sqlite.exec(
      "INSERT INTO chats (id, title, cwd, session_id) VALUES ('c1', '既存', '/w', 's1')",
    );
    sqlite.exec(
      `INSERT INTO messages (id, chat_id, seq, role, parts) VALUES ('m1', 'c1', 0, 'user', '[{"type":"text","text":"hi"}]')`,
    );

    expect(runMigrations(sqlite)).toEqual(
      MIGRATIONS.slice(1).map((m) => m.name),
    );
    expect(runMigrations(sqlite)).toEqual([]);
    const repo = createChatRepository(drizzle(sqlite, { schema }));
    const { chat, messages } = unwrap(repo.getChat("c1"));
    expect(chat).toMatchObject({
      title: "既存",
      sessionId: "s1",
      taskId: null,
    });
    expect(messages.map((m) => m.id)).toEqual(["m1"]);
  });
});
