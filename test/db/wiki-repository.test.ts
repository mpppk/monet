import { Database } from "bun:sqlite";
import { beforeEach, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { drizzle } from "drizzle-orm/bun-sqlite";
import {
  createEnvironmentRepository,
  type EnvironmentRepository,
} from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import * as schema from "../../src/db/schema.ts";
import {
  createSearchRepository,
  type SearchRepository,
} from "../../src/db/search-repository.ts";
import {
  createTaskRepository,
  requireWikiId,
  type TaskRepository,
} from "../../src/db/task-repository.ts";
import {
  createWikiRepository,
  type WikiRepository,
} from "../../src/db/wiki-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) {
    throw result.error;
  }
  return result.value;
};

/** 環境の Wiki（テストのタスクは Wiki のある環境に作る）。 */
const wikiIdOf = (task: Parameters<typeof requireWikiId>[0]): string =>
  unwrap(requireWikiId(task));

let tasks: TaskRepository;
let environments: EnvironmentRepository;
let wiki: WikiRepository;
let search: SearchRepository;

beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  tasks = createTaskRepository(db);
  environments = createEnvironmentRepository(db);
  wiki = createWikiRepository(db);
  search = createSearchRepository(db);
});

test("ページの作成・一覧（タイトル順、タスクごと）・更新・削除", () => {
  const a = unwrap(tasks.createTask({ name: "a" }));
  const b = unwrap(tasks.createTask({ name: "b" }));
  const tuple = unwrap(
    wiki.createPage({
      wikiId: wikiIdOf(a),
      title: "関係タプル",
      aliases: ["relation tuple"],
      body: "# 関係タプル\n本文",
    }),
  );
  unwrap(
    wiki.createPage({
      wikiId: wikiIdOf(a),
      title: "OpenFGA",
      aliases: [],
      body: "",
    }),
  );
  unwrap(
    wiki.createPage({
      wikiId: wikiIdOf(b),
      title: "別",
      aliases: [],
      body: "",
    }),
  );

  expect(unwrap(wiki.listPages(wikiIdOf(a))).map((p) => p.title)).toEqual([
    "OpenFGA",
    "関係タプル",
  ]);
  expect(unwrap(wiki.getPage(tuple.id)).aliases).toEqual(["relation tuple"]);

  const updated = unwrap(
    wiki.updatePage(tuple.id, {
      title: "タプル",
      aliases: [],
      body: "新しい本文",
    }),
  );
  expect(updated).toMatchObject({
    title: "タプル",
    aliases: [],
    body: "新しい本文",
  });
  expect(updated.updatedAt.getTime()).toBeGreaterThanOrEqual(
    tuple.updatedAt.getTime(),
  );

  unwrap(wiki.deletePage(tuple.id));
  const missing = wiki.getPage(tuple.id);
  expect(Result.isFailure(missing)).toBe(true);
  if (Result.isFailure(missing)) {
    expect(missing.error.name).toBe("WikiPageNotFoundError");
  }
});

test("タスクを消してもページは環境の Wiki に残り、環境を消すとページも消える", () => {
  const task = unwrap(tasks.createTask({ name: "p" }));
  unwrap(
    wiki.createPage({
      wikiId: wikiIdOf(task),
      title: "t",
      aliases: [],
      body: "",
    }),
  );
  unwrap(tasks.deleteTask(task.id));
  expect(unwrap(wiki.listPages(wikiIdOf(task)))).toHaveLength(1);
  unwrap(environments.deleteEnvironment(task.environmentId ?? ""));
  expect(unwrap(wiki.listPages(wikiIdOf(task)))).toEqual([]);
});

test("同じ環境のタスクは Wiki を共有し、タスクを消しても Wiki は環境に残る", () => {
  const a = unwrap(tasks.createTask({ name: "a" }));
  const b = unwrap(
    tasks.createTask({ name: "b", environmentId: a.environmentId ?? "" }),
  );
  expect(wikiIdOf(b)).toBe(wikiIdOf(a));
  unwrap(
    wiki.createPage({
      wikiId: wikiIdOf(b),
      title: "共有ページ",
      aliases: [],
      body: "",
    }),
  );
  expect(unwrap(tasks.listWikis())).toMatchObject([
    { id: wikiIdOf(a), name: "a", taskCount: 2 },
  ]);

  unwrap(tasks.deleteTask(a.id));
  expect(unwrap(wiki.listPages(wikiIdOf(b))).map((p) => p.title)).toEqual([
    "共有ページ",
  ]);
  unwrap(tasks.deleteTask(b.id));
  expect(unwrap(wiki.listPages(wikiIdOf(b))).map((p) => p.title)).toEqual([
    "共有ページ",
  ]);
});

test("無い環境を指定するとタスクを作らない", () => {
  const result = tasks.createTask({ name: "x", environmentId: "missing" });
  expect(Result.isFailure(result)).toBe(true);
  expect(unwrap(tasks.listTasks())).toEqual([]);
});

test("Wiki の名前を変えられる", () => {
  const a = unwrap(tasks.createTask({ name: "a" }));
  unwrap(tasks.renameWiki(wikiIdOf(a), "共通用語集"));
  expect(unwrap(tasks.listWikis())[0]?.name).toBe("共通用語集");
});

test("タスク限定 Wiki は環境の共有候補に出ず、移動や設定解除のあとも保持する（#332）", () => {
  const shared = unwrap(tasks.createTask({ name: "チーム" }));
  const privateTask = unwrap(
    tasks.createTask({
      name: "個別タスク",
      environmentId: shared.environmentId ?? "",
    }),
  );
  const standalone = unwrap(
    environments.createEnvironment({
      name: "移動先",
      directories: [],
      wikiId: null,
    }),
  );
  const configured = unwrap(tasks.setUseTaskWiki(privateTask.id, true));
  const privateId = wikiIdOf(configured);
  expect(privateId).not.toBe(wikiIdOf(shared));
  expect(unwrap(wiki.listPages(privateId))).toEqual([]);
  const note = unwrap(
    wiki.createPage({
      wikiId: privateId,
      title: "個別ノート",
      aliases: [],
      body: "記録",
    }),
  );
  expect(unwrap(tasks.listWikis()).map((item) => item.id)).not.toContain(
    privateId,
  );
  expect(unwrap(search.search("個別ノート")).pages).toMatchObject([
    { pageId: note.id },
  ]);
  expect(
    Result.isFailure(
      environments.updateEnvironment(standalone.id, { wikiId: privateId }),
    ),
  ).toBe(true);

  expect(
    wikiIdOf(unwrap(tasks.setEnvironment(privateTask.id, standalone.id))),
  ).toBe(privateId);
  expect(
    Result.isFailure(
      requireWikiId(unwrap(tasks.setUseTaskWiki(privateTask.id, false))),
    ),
  ).toBe(true);
  expect(unwrap(search.search("個別ノート")).pages).toEqual([]);
  expect(wikiIdOf(unwrap(tasks.setUseTaskWiki(privateTask.id, true)))).toBe(
    privateId,
  );
  expect(unwrap(search.search("個別ノート")).pages).toMatchObject([
    { pageId: note.id },
  ]);
  expect(unwrap(wiki.listPages(privateId)).map((item) => item.id)).toEqual([
    note.id,
  ]);
});

test("移行: 既存のタスクはそれぞれ同じ ID・名前の Wiki を持ち、ページと会話の所属は残る", () => {
  const sqlite = new Database(":memory:");
  sqlite.exec("PRAGMA foreign_keys = ON;");
  const before = MIGRATIONS.filter((m) => m.name < "0009");
  runMigrations(sqlite, before);
  sqlite.exec("INSERT INTO projects (id, name) VALUES ('p1', '認可基盤')");
  sqlite.exec(
    "INSERT INTO chats (id, title, cwd, project_id) VALUES ('c1', '会話', '/w', 'p1')",
  );
  sqlite.exec(
    "INSERT INTO wiki_pages (id, project_id, title, origin, source_chat_id) VALUES ('w1', 'p1', '関係タプル', 'auto', 'c1')",
  );

  expect(runMigrations(sqlite)).toEqual([
    "0009_shared_wikis",
    "0010_wiki_page_chats",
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
  const repoTasks = createTaskRepository(db);
  const repoWiki = createWikiRepository(db);
  const task = unwrap(repoTasks.getTask("p1"));
  expect(task.wikiId).toBe("p1");
  expect(unwrap(repoTasks.listWikis())).toMatchObject([
    { id: "p1", name: "認可基盤", taskCount: 1 },
  ]);
  expect(unwrap(repoWiki.listPages("p1"))).toMatchObject([
    { id: "w1", title: "関係タプル", origin: "auto", sourceChatId: "c1" },
  ]);
  expect(
    sqlite
      .query("SELECT task_id, wiki_page_id FROM chats WHERE id = 'c1'")
      .get(),
  ).toEqual({ task_id: "p1", wiki_page_id: null });
});

test("Chrome の逆引きでは共有ノートを一度だけ返し、似た URL は除外する", () => {
  const task = unwrap(tasks.createTask({ name: "調査" }));
  const url = new URL("https://example.org/issues/12");
  const wikiId = wikiIdOf(task);
  for (const suffix of ["", "3"]) {
    unwrap(
      wiki.createPage({
        wikiId,
        title: "課題" + suffix,
        aliases: [],
        body: `[出典](${url.href}${suffix})`,
      }),
    );
  }
  expect(unwrap(search.related(url)).map((hit) => hit.label)).toEqual(["課題"]);
});
