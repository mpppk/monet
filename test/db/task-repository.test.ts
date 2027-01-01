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
  ChecklistFullError,
  ChecklistItemNotFoundError,
  ChecklistOrderMismatchError,
  createTaskRepository,
  type TaskRepository,
} from "../../src/db/task-repository.ts";
import { MAX_CHECKLIST_ITEMS } from "../../src/task/inputs.ts";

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
        snoozeExpiry: {
          from: "on_hold",
          to: "needs_review",
          expiredAt: later.getTime(),
        },
      },
    ]);
    expect(unwrap(tasks.applyExpiredSnoozes(later))).toEqual([]);
  });

  test("満了の確認済み操作はその満了だけに適用し、進捗変更や再スヌーズで解除する（#582）", () => {
    const task = unwrap(tasks.createTask({ name: "対応待ちを確認" }));
    const snooze = { until: original, target: "needs_review" as const };
    const saved = () => unwrap(tasks.getTask(task.id)).snoozeExpiry;
    unwrap(tasks.setSnooze(task.id, snooze));
    unwrap(tasks.applyExpiredSnoozes(original));
    unwrap(tasks.acknowledgeSnoozeExpiry(task.id, original.getTime() - 1));
    expect(saved()?.expiredAt).toBe(original.getTime());
    unwrap(tasks.updateProgress(task.id, { progressNote: "メモ" }));
    expect(saved()?.expiredAt).toBe(original.getTime());

    unwrap(tasks.setSnooze(task.id, snooze));
    expect(saved()).toBeNull();
    unwrap(tasks.applyExpiredSnoozes(later));
    unwrap(tasks.acknowledgeSnoozeExpiry(task.id, original.getTime()));
    expect(saved()?.expiredAt).toBe(later.getTime());
    unwrap(tasks.acknowledgeSnoozeExpiry(task.id, later.getTime()));
    expect(saved()).toBeNull();

    unwrap(tasks.setSnooze(task.id, snooze));
    unwrap(tasks.applyExpiredSnoozes(later));
    unwrap(tasks.updateProgress(task.id, { status: "in_progress" }));
    expect(saved()).toBeNull();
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

describe("タスクのチェックリスト（#501）", () => {
  const failure = (result: Result.Result<unknown, unknown>) => {
    if (Result.isSuccess(result)) throw new Error("成功してしまった");
    return result.error;
  };

  test("末尾に足し、並び順で返す。完了にすると完了日時を記録し、外すと消す", () => {
    const task = unwrap(tasks.createTask({ name: "宿題", directories: [] }));
    unwrap(tasks.addChecklistItems(task.id, ["URL を送る", "観点を頼む"]));
    unwrap(tasks.addChecklistItems(task.id, ["報告する"]));
    const items = unwrap(tasks.listChecklistItems(task.id));
    expect(items.map((item) => [item.body, item.position])).toEqual([
      ["URL を送る", 0],
      ["観点を頼む", 1],
      ["報告する", 2],
    ]);
    const first = items[0];
    if (first === undefined) throw new Error("項目がない");

    const checked = unwrap(tasks.updateChecklistItem(first.id, { done: true }));
    expect(checked.done).toBe(true);
    expect(checked.completedAt).toBeInstanceOf(Date);
    const edited = unwrap(
      tasks.updateChecklistItem(first.id, { body: "URL を参加者に送る" }),
    );
    expect(edited).toMatchObject({ body: "URL を参加者に送る", done: true });
    const unchecked = unwrap(
      tasks.updateChecklistItem(first.id, { done: false }),
    );
    expect(unchecked.completedAt).toBeNull();
    expect(
      failure(tasks.updateChecklistItem("missing", { done: true })),
    ).toBeInstanceOf(ChecklistItemNotFoundError);
  });

  test("タスクごとの進み具合を返す。項目の無いタスクは含めない", () => {
    const a = unwrap(tasks.createTask({ name: "A", directories: [] }));
    const b = unwrap(tasks.createTask({ name: "B", directories: [] }));
    const added = unwrap(tasks.addChecklistItems(a.id, ["1", "2", "3"]));
    for (const item of added.slice(0, 2)) {
      unwrap(tasks.updateChecklistItem(item.id, { done: true }));
    }
    const progress = unwrap(tasks.listChecklistProgress());
    expect(progress.get(a.id)).toMatchObject({ done: 2, total: 3 });
    expect(progress.get(a.id)?.updatedAt).toBeInstanceOf(Date);
    expect(progress.has(b.id)).toBe(false);
  });

  test("並べ替えは、タスクのすべての項目がそろったときだけ反映する", () => {
    const task = unwrap(tasks.createTask({ name: "宿題", directories: [] }));
    const [a, b, c] = unwrap(tasks.addChecklistItems(task.id, ["a", "b", "c"]));
    if (a === undefined || b === undefined || c === undefined) {
      throw new Error("項目がない");
    }
    expect(
      unwrap(tasks.reorderChecklistItems(task.id, [c.id, a.id, b.id])).map(
        (item) => item.body,
      ),
    ).toEqual(["c", "a", "b"]);
    expect(
      failure(tasks.reorderChecklistItems(task.id, [a.id, b.id])),
    ).toBeInstanceOf(ChecklistOrderMismatchError);
    expect(
      failure(tasks.reorderChecklistItems(task.id, [a.id, a.id, b.id])),
    ).toBeInstanceOf(ChecklistOrderMismatchError);
    expect(
      unwrap(tasks.listChecklistItems(task.id)).map((item) => item.body),
    ).toEqual(["c", "a", "b"]);
  });

  test("削除・上限。タスクを削除すると項目も消える", () => {
    const task = unwrap(tasks.createTask({ name: "宿題", directories: [] }));
    const [item] = unwrap(tasks.addChecklistItems(task.id, ["a"]));
    if (item === undefined) throw new Error("項目がない");
    unwrap(tasks.deleteChecklistItem(item.id));
    expect(unwrap(tasks.listChecklistItems(task.id))).toEqual([]);
    expect(failure(tasks.deleteChecklistItem(item.id))).toBeInstanceOf(
      ChecklistItemNotFoundError,
    );

    unwrap(
      tasks.addChecklistItems(
        task.id,
        Array.from({ length: MAX_CHECKLIST_ITEMS }, (_, i) => `項目 ${i}`),
      ),
    );
    expect(
      failure(tasks.addChecklistItems(task.id, ["多すぎる"])),
    ).toBeInstanceOf(ChecklistFullError);

    unwrap(tasks.deleteTask(task.id));
    expect(unwrap(tasks.listChecklistItems(task.id))).toEqual([]);
    expect(unwrap(tasks.listChecklistProgress()).size).toBe(0);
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
      "0036_task_checklist_items",
      "0037_task_auto_starts",
      "0038_chat_additional_directories",
      "0039_recommendation_history",
      "0040_task_additional_directories",
      "0041_auto_compaction",
      "0042_task_wiki_mode",
      "0043_task_link_description",
      "0044_task_snooze_expiry",
      "0045_thread_work_summaries",
      "0046_goal_run_cleared_session",
      "0047_task_field_edits",
      "0048_remove_task_goals",
      "0049_recommendation_history_metadata",
      "0050_recommendation_feedback",
      "0051_chat_environment",
      "0052_routines",
      "0053_task_link_pins",
      "0054_chat_branch_archive",
      "0055_wiki_conversations",
      "0056_task_creation_thread",
      "0057_evaluation_cases",
      "0058_evaluation_runs",
      "0059_routine_active_hours",
      "0060_routine_thread",
      "0061_thread_requests",
      "0062_recommendation_history_failure",
      "0063_readonly_views",
      "0064_mobile_devices",
      "0065_chat_unread",
      "0066_v_tasks_field_edits",
      "0067_routine_watch_and_target",
      "0068_chat_fast_mode",
      "0069_routine_weekdays",
      "0070_evaluation_sets",
      "0071_evaluation_batches",
      "0072_evaluation_followups",
      "0073_evaluation_candidates",
      "0074_evaluation_reviews",
      "0075_evaluators",
      "0076_case_proposals",
      "0077_note_relation_graphs",
      "0078_note_merge",
      "0079_note_sections",
      "0080_visualization_resources",
      "0081_cloud_threads",
      "0082_evaluation_folders",
      "0083_cos",
      "0084_cos_delegations",
      "0085_unify_relation_visualizations",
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
      additionalDirectories: [],
    });
    expect(unwrap(createChatRepository(db).getChat("c1")).chat.taskId).toBe(
      "p1",
    );
    expect(
      sqlite
        .query("SELECT task_id, label, description, pin_order FROM task_links")
        .all(),
    ).toEqual([
      { task_id: "p1", label: "設計資料", description: null, pin_order: null },
    ]);

    // 外部キーも新しい名前を指す（タスクを消すと会話は未所属に、リンクは消える）
    sqlite.exec("DELETE FROM tasks WHERE id = 'p1'");
    expect(sqlite.query("SELECT task_id FROM chats").all()).toEqual([
      { task_id: null },
    ]);
    expect(sqlite.query("SELECT count(*) AS n FROM task_links").get()).toEqual({
      n: 0,
    });
  });

  test("migration 0048_remove_task_goals は既存の next_action を description へ退避し、列と goal_runs 表を削除する", () => {
    const sqlite = new Database(":memory:");
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const beforeRemove = MIGRATIONS.slice(
      0,
      MIGRATIONS.findIndex((m) => m.name === "0048_remove_task_goals"),
    );
    runMigrations(sqlite, beforeRemove);
    sqlite.exec(
      "INSERT INTO tasks (id, name, description, next_action) VALUES ('t1', '説明なし', '', '  テストがすべて通る  ')",
    );
    sqlite.exec(
      "INSERT INTO tasks (id, name, description, next_action) VALUES ('t2', '説明あり', '背景の説明\n', 'PR をマージする')",
    );
    sqlite.exec(
      "INSERT INTO tasks (id, name, description, next_action) VALUES ('t3', 'ゴール空', 'そのまま残る', '   ')",
    );
    expect(runMigrations(sqlite)).toEqual([
      "0048_remove_task_goals",
      "0049_recommendation_history_metadata",
      "0050_recommendation_feedback",
      "0051_chat_environment",
      "0052_routines",
      "0053_task_link_pins",
      "0054_chat_branch_archive",
      "0055_wiki_conversations",
      "0056_task_creation_thread",
      "0057_evaluation_cases",
      "0058_evaluation_runs",
      "0059_routine_active_hours",
      "0060_routine_thread",
      "0061_thread_requests",
      "0062_recommendation_history_failure",
      "0063_readonly_views",
      "0064_mobile_devices",
      "0065_chat_unread",
      "0066_v_tasks_field_edits",
      "0067_routine_watch_and_target",
      "0068_chat_fast_mode",
      "0069_routine_weekdays",
      "0070_evaluation_sets",
      "0071_evaluation_batches",
      "0072_evaluation_followups",
      "0073_evaluation_candidates",
      "0074_evaluation_reviews",
      "0075_evaluators",
      "0076_case_proposals",
      "0077_note_relation_graphs",
      "0078_note_merge",
      "0079_note_sections",
      "0080_visualization_resources",
      "0081_cloud_threads",
      "0082_evaluation_folders",
      "0083_cos",
      "0084_cos_delegations",
      "0085_unify_relation_visualizations",
    ]);
    const rows = sqlite
      .query<{ id: string; description: string }, []>(
        "SELECT id, description FROM tasks ORDER BY id",
      )
      .all();
    expect(rows).toEqual([
      { id: "t1", description: "テストがすべて通る" },
      { id: "t2", description: "背景の説明\n\nゴール:\nPR をマージする" },
      { id: "t3", description: "そのまま残る" },
    ]);
    const columns = sqlite
      .query<{ name: string }, []>("PRAGMA table_info(tasks)")
      .all()
      .map((c) => c.name);
    expect(columns).not.toContain("next_action");
    const goalRunsTable = sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'goal_runs'",
      )
      .get();
    expect(goalRunsTable).toBeNull();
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
