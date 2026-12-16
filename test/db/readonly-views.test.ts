import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTagRepository } from "../../src/db/tag-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { MONET_SKILL_FILES } from "../../src/mcp/skills.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

/**
 * AI 向けの参照用ビュー（#787）の列一覧。
 * 列を追加・変更するときは、この表と `src/mcp/skills/db/SKILL.md` を一緒に更新する。
 */
const EXPECTED_VIEW_COLUMNS: Record<string, readonly string[]> = {
  v_environments: [
    "environment_id",
    "name",
    "description",
    "directories",
    "created_at",
    "updated_at",
  ],
  v_tasks: [
    "task_id",
    "name",
    "status",
    "priority",
    "environment_id",
    "environment_name",
    "description",
    "progress_note",
    "due_date",
    "start_at",
    "snoozed_until",
    "snooze_target",
    "archived_at",
    "progress_updated_at",
    "status_chat_id",
    "status_thread_id",
    "progress_note_chat_id",
    "progress_note_thread_id",
    "created_at",
    "updated_at",
  ],
  v_task_links: [
    "task_id",
    "link_id",
    "url",
    "label",
    "description",
    "pinned",
    "created_at",
  ],
  v_task_checklist_items: [
    "task_id",
    "item_id",
    "position",
    "body",
    "done",
    "completed_at",
  ],
  v_task_tags: ["task_id", "tag_id", "tag", "tag_description", "origin"],
  v_threads: [
    "thread_id",
    "task_id",
    "environment_id",
    "title",
    "agent",
    "status",
    "is_task_manager",
    "routine_id",
    "work_summary",
    "archived_at",
    "created_at",
    "last_activity_at",
  ],
};

/** SKILL.md 内の ```sql ... ``` コードブロックをすべて抽出する。 */
const extractSqlBlocks = (markdown: string): string[] => {
  const blocks: string[] = [];
  const pattern = /```sql\n([\s\S]*?)```/g;
  for (const match of markdown.matchAll(pattern)) {
    const sql = match[1]?.trim();
    if (sql) blocks.push(sql);
  }
  return blocks;
};

describe("AI 向け参照用ビューと同梱スキル（#787）", () => {
  test("各ビューの列一覧が定義どおりに作られている", () => {
    const { sqlite } = unwrap(openDatabase(":memory:"));
    const views = sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'view' AND name LIKE 'v_%' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
    expect(views).toEqual(Object.keys(EXPECTED_VIEW_COLUMNS).sort());

    for (const [viewName, expectedColumns] of Object.entries(
      EXPECTED_VIEW_COLUMNS,
    )) {
      const columns = sqlite
        .query<{ name: string }, []>(`PRAGMA table_info('${viewName}')`)
        .all()
        .map((row) => row.name);
      expect(columns).toEqual([...expectedColumns]);
    }
  });

  test("すべてのビューの全列が db スキルの各ビューの表に書かれている", () => {
    const skill = MONET_SKILL_FILES["db/SKILL.md"] ?? "";
    expect(skill.length).toBeGreaterThan(0);
    const { sqlite } = unwrap(openDatabase(":memory:"));

    for (const viewName of Object.keys(EXPECTED_VIEW_COLUMNS)) {
      const heading = `### \`${viewName}\``;
      const start = skill.indexOf(heading);
      expect(start).toBeGreaterThanOrEqual(0);
      const nextSection = skill.indexOf("\n##", start + heading.length);
      const section =
        nextSection === -1
          ? skill.slice(start)
          : skill.slice(start, nextSection);

      const columns = sqlite
        .query<{ name: string }, []>(`PRAGMA table_info('${viewName}')`)
        .all()
        .map((row) => row.name);
      for (const col of columns) {
        expect(section).toContain(`| \`${col}\` |`);
      }
    }
  });

  test("ビューの値が仕様どおりに整形され、db スキルのクエリ例がすべてエラーなく動く", () => {
    const { db, sqlite } = unwrap(openDatabase(":memory:"));
    const environments = createEnvironmentRepository(db);
    const tasks = createTaskRepository(db);
    const chats = createChatRepository(db);
    const tags = createTagRepository(db);

    const env = unwrap(
      environments.createEnvironment({
        name: "monet開発",
        description: "monet の開発環境",
        directories: ["/tmp/monet-demo"],
      }),
    );

    // 期限超過かつ 10 日以上動いていないタスク
    const staleTask = unwrap(
      tasks.createTask({
        name: "期限超過の停滞タスク",
        environmentId: env.id,
        description: "確認が必要なタスク",
        dueDate: "2020-01-15",
      }),
    );
    const tenDaysAgoMs = Date.now() - 10 * 24 * 60 * 60 * 1000;
    sqlite
      .query(
        "UPDATE tasks SET priority = 'high', created_at = ?, updated_at = ?, progress_updated_at = ? WHERE id = ?",
      )
      .run(tenDaysAgoMs, tenDaysAgoMs, tenDaysAgoMs, staleTask.id);

    // 動いている通常タスク
    const activeTask = unwrap(
      tasks.createTask({
        name: "進行中タスク",
        environmentId: env.id,
        progress: { status: "in_progress" },
        dueDate: "2099-12-31",
      }),
    );
    const link = unwrap(
      tasks.createLink({
        taskId: activeTask.id,
        url: "https://github.com/mpppk/monet/issues/787",
        label: "Issue #787",
        description: "参照用ビューの提案",
      }),
    );
    sqlite
      .query("UPDATE task_links SET pin_order = 0 WHERE id = ?")
      .run(link.id);
    unwrap(tasks.addChecklistItems(activeTask.id, ["ビュー定義を作る"]));
    const tag = unwrap(
      tags.createTag({ title: "DB", description: "データベース関連のタスク" }),
    );
    unwrap(tags.setTaskTags(activeTask.id, [tag.id]));

    // 元の会話 + 後から動いた分岐 + タスク管理スレッド + ルーティンスレッド
    const rootChat = unwrap(
      chats.createChat({
        cwd: "/tmp/monet-demo",
        taskId: activeTask.id,
        title: "ビュー設計",
      }),
    );
    const rootMsg = unwrap(
      chats.saveMessage(rootChat.id, {
        id: crypto.randomUUID(),
        role: "assistant",
        parts: [{ type: "text", text: "設計案です" }],
      }),
    );
    const branchChat = unwrap(
      chats.createBranch({
        id: crypto.randomUUID(),
        parent: rootChat,
        forkMessageId: rootMsg.id,
        upToSeq: 0,
        branchTitle: "別案",
        forkSessionId: "sess-1",
        forkFromUuid: "uuid-1",
        model: "default",
        effort: null,
        selectBranch: true,
      }),
    );
    const laterMs = Date.now() + 60_000;
    sqlite
      .query("UPDATE chats SET updated_at = ? WHERE id = ?")
      .run(laterMs, branchChat.id);
    sqlite
      .query(
        "INSERT INTO thread_work_summaries (chat_id, summary, message_count, history_hash, updated_at) VALUES (?, ?, 1, 'hash-1', ?)",
      )
      .run(rootChat.id, "ビューの列案を整理中", Date.now());

    unwrap(
      chats.createChat({
        cwd: "/tmp/monet-demo",
        taskId: activeTask.id,
        managesTaskId: activeTask.id,
        title: "タスク管理",
      }),
    );

    const routineId = crypto.randomUUID();
    const nowMs = Date.now();
    sqlite
      .query(
        `INSERT INTO routines (id, name, prompt, frequency, local_start, time_zone, environment_id, model, enabled, next_run_at)
         VALUES (?, '日次チェック', '状態を確認して', 'daily', '2026-01-01T09:00', 'Asia/Tokyo', ?, 'default', 1, ?)`,
      )
      .run(routineId, env.id, nowMs);
    const routineChat = unwrap(
      chats.createChat({
        cwd: "/tmp/monet-demo",
        environmentId: env.id,
        title: "日次チェック実行",
      }),
    );
    sqlite
      .query(
        `INSERT INTO routine_runs (id, routine_id, chat_id, manual, status, scheduled_at, created_at, settings)
         VALUES (?, ?, ?, 0, 'succeeded', ?, ?, '{}')`,
      )
      .run(crypto.randomUUID(), routineId, routineChat.id, nowMs, nowMs);

    // 各ビューの中身を確認
    const envRow = sqlite
      .query<{ environment_id: string; name: string; created_at: string }, []>(
        "SELECT environment_id, name, created_at FROM v_environments",
      )
      .get();
    expect(envRow?.environment_id).toBe(env.id);
    expect(envRow?.created_at).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);

    const linkRow = sqlite
      .query<{ pinned: number; url: string }, []>(
        "SELECT pinned, url FROM v_task_links",
      )
      .get();
    expect(linkRow).toEqual({
      pinned: 1,
      url: "https://github.com/mpppk/monet/issues/787",
    });

    const checklistRow = sqlite
      .query<{ body: string; done: number; completed_at: string | null }, []>(
        "SELECT body, done, completed_at FROM v_task_checklist_items",
      )
      .get();
    expect(checklistRow).toEqual({
      body: "ビュー定義を作る",
      done: 0,
      completed_at: null,
    });

    const tagRow = sqlite
      .query<{ tag: string; origin: string }, []>(
        "SELECT tag, origin FROM v_task_tags",
      )
      .get();
    expect(tagRow).toEqual({ tag: "DB", origin: "user" });

    // v_threads は分岐を含めず、last_activity_at には分岐の最新 updated_at が反映される
    const threads = sqlite
      .query<
        {
          thread_id: string;
          is_task_manager: number;
          routine_id: string | null;
          work_summary: string | null;
          last_activity_at: string;
        },
        []
      >(
        "SELECT thread_id, is_task_manager, routine_id, work_summary, last_activity_at FROM v_threads",
      )
      .all();
    expect(threads.map((t) => t.thread_id)).not.toContain(branchChat.id);
    const rootThread = threads.find((t) => t.thread_id === rootChat.id);
    expect(rootThread?.is_task_manager).toBe(0);
    expect(rootThread?.work_summary).toBe("ビューの列案を整理中");
    const expectedLater = sqlite
      .query<{ dt: string }, [number]>(
        "SELECT datetime(? / 1000, 'unixepoch') AS dt",
      )
      .get(laterMs)?.dt;
    expect(rootThread?.last_activity_at).toBe(expectedLater);
    const routineThread = threads.find((t) => t.thread_id === routineChat.id);
    expect(routineThread?.routine_id).toBe(routineId);
    expect(threads.filter((t) => t.is_task_manager === 1)).toHaveLength(1);

    // SKILL.md に載せたすべての SQL クエリ例を実際に実行してエラーなく結果が返ることを確かめる
    const sqlBlocks = extractSqlBlocks(MONET_SKILL_FILES["db/SKILL.md"] ?? "");
    expect(sqlBlocks.length).toBeGreaterThanOrEqual(4);
    const results = sqlBlocks.map((sql) => sqlite.query(sql).all());
    // 1 つ目: 期限超過かつ 7 日以上動いていないタスクに staleTask が出る
    expect((results[0] as { task_id: string }[]).map((r) => r.task_id)).toEqual(
      [staleTask.id],
    );
    // 2 つ目: 環境ごと・状態ごとの件数
    expect(results[1]?.length).toBeGreaterThanOrEqual(2);
    // 3 つ目: 関連リンクに monet の URL を持つタスクに activeTask が出る
    expect((results[2] as { task_id: string }[]).map((r) => r.task_id)).toEqual(
      [activeTask.id],
    );
    // 4 つ目: タスクごとのスレッド数（タスク管理スレッドは除く）
    expect(results[3]).toEqual([
      {
        task_id: activeTask.id,
        threads: 1,
        last_activity_at: expectedLater,
      },
    ]);
  });
});
