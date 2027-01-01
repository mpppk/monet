import type { Database } from "bun:sqlite";
import init from "./migrations/0000_init.sql" with { type: "text" };
import projects from "./migrations/0001_projects.sql" with { type: "text" };
import wiki from "./migrations/0002_wiki.sql" with { type: "text" };
import autoTerms from "./migrations/0003_auto_terms.sql" with { type: "text" };
import projectLinks from "./migrations/0004_project_links.sql" with {
  type: "text",
};
import projectProgress from "./migrations/0005_project_progress.sql" with {
  type: "text",
};
import branches from "./migrations/0006_branches.sql" with { type: "text" };
import queue from "./migrations/0007_queue.sql" with { type: "text" };
import appState from "./migrations/0008_app_state.sql" with { type: "text" };
import sharedWikis from "./migrations/0009_shared_wikis.sql" with {
  type: "text",
};
import wikiPageChats from "./migrations/0010_wiki_page_chats.sql" with {
  type: "text",
};
import tasks from "./migrations/0011_tasks.sql" with { type: "text" };
import environments from "./migrations/0012_environments.sql" with {
  type: "text",
};
import environmentDescription from "./migrations/0013_environment_description.sql" with {
  type: "text",
};
import wikiPageQas from "./migrations/0014_wiki_page_qas.sql" with {
  type: "text",
};
import wikiHistory from "./migrations/0015_wiki_history.sql" with {
  type: "text",
};
import goalRuns from "./migrations/0016_goal_runs.sql" with { type: "text" };
import environmentWithoutWiki from "./migrations/0017_environment_without_wiki.sql" with {
  type: "text",
};
import taskArchive from "./migrations/0018_task_archive.sql" with {
  type: "text",
};
import chatContextUsage from "./migrations/0019_chat_context_usage.sql" with {
  type: "text",
};
import chatArchive from "./migrations/0020_chat_archive.sql" with {
  type: "text",
};
import chatAgent from "./migrations/0021_chat_agent.sql" with { type: "text" };
import taskDueDate from "./migrations/0022_task_due_date.sql" with {
  type: "text",
};
import taskPriority from "./migrations/0023_task_priority.sql" with {
  type: "text",
};
import taskDescription from "./migrations/0024_task_description.sql" with {
  type: "text",
};
import taskSnooze from "./migrations/0025_task_snooze.sql" with {
  type: "text",
};
import taskWiki from "./migrations/0026_task_private_wiki.sql" with {
  type: "text",
};
import taskTags from "./migrations/0027_task_tags.sql" with { type: "text" };
import taskStatusRequests from "./migrations/0028_task_status_requests.sql" with {
  type: "text",
};
import taskManagerChats from "./migrations/0029_task_manager_chats.sql" with {
  type: "text",
};
import scopedNotes from "./migrations/0030_scoped_notes.sql" with {
  type: "text",
};
import taskRecommendations from "./migrations/0031_task_recommendations.sql" with {
  type: "text",
};
import taskStartAt from "./migrations/0032_task_start_at.sql" with {
  type: "text",
};
import taskSnoozeSuggestions from "./migrations/0033_task_snooze_suggestions.sql" with {
  type: "text",
};
import chatRecommendations from "./migrations/0034_chat_recommendations.sql" with {
  type: "text",
};
import usageRecords from "./migrations/0035_usage_records.sql" with {
  type: "text",
};
import taskChecklistItems from "./migrations/0036_task_checklist_items.sql" with {
  type: "text",
};
import taskAutoStarts from "./migrations/0037_task_auto_starts.sql" with {
  type: "text",
};
import chatAdditionalDirectories from "./migrations/0038_chat_additional_directories.sql" with {
  type: "text",
};
import recommendationHistory from "./migrations/0039_recommendation_history.sql" with {
  type: "text",
};
import taskAdditionalDirectories from "./migrations/0040_task_additional_directories.sql" with {
  type: "text",
};
import autoCompaction from "./migrations/0041_auto_compaction.sql" with {
  type: "text",
};
import taskWikiMode from "./migrations/0042_task_wiki_mode.sql" with {
  type: "text",
};
import taskLinkDescription from "./migrations/0043_task_link_description.sql" with {
  type: "text",
};
import taskSnoozeExpiry from "./migrations/0044_task_snooze_expiry.sql" with {
  type: "text",
};
import threadWorkSummaries from "./migrations/0045_thread_work_summaries.sql" with {
  type: "text",
};
import goalRunClearedSession from "./migrations/0046_goal_run_cleared_session.sql" with {
  type: "text",
};
import taskFieldEdits from "./migrations/0047_task_field_edits.sql" with {
  type: "text",
};
import removeTaskGoals from "./migrations/0048_remove_task_goals.sql" with {
  type: "text",
};
import recommendationHistoryMetadata from "./migrations/0049_recommendation_history_metadata.sql" with {
  type: "text",
};
import recommendationFeedback from "./migrations/0050_recommendation_feedback.sql" with {
  type: "text",
};
import chatEnvironment from "./migrations/0051_chat_environment.sql" with {
  type: "text",
};
import localRoutines from "./migrations/0052_routines.sql" with {
  type: "text",
};
import taskLinkPins from "./migrations/0053_task_link_pins.sql" with {
  type: "text",
};
import chatBranchArchive from "./migrations/0054_chat_branch_archive.sql" with {
  type: "text",
};
import wikiConversations from "./migrations/0055_wiki_conversations.sql" with {
  type: "text",
};
import taskCreationThread from "./migrations/0056_task_creation_thread.sql" with {
  type: "text",
};
import evaluationCases from "./migrations/0057_evaluation_cases.sql" with {
  type: "text",
};
import evaluationRuns from "./migrations/0058_evaluation_runs.sql" with {
  type: "text",
};
import routineActiveHours from "./migrations/0059_routine_active_hours.sql" with {
  type: "text",
};
import routineThread from "./migrations/0060_routine_thread.sql" with {
  type: "text",
};
import threadRequests from "./migrations/0061_thread_requests.sql" with {
  type: "text",
};
import recommendationHistoryFailure from "./migrations/0062_recommendation_history_failure.sql" with {
  type: "text",
};
import readonlyViews from "./migrations/0063_readonly_views.sql" with {
  type: "text",
};
import mobileDevices from "./migrations/0064_mobile_devices.sql" with {
  type: "text",
};
import chatUnread from "./migrations/0065_chat_unread.sql" with {
  type: "text",
};
import vTasksFieldEdits from "./migrations/0066_v_tasks_field_edits.sql" with {
  type: "text",
};
import routineWatchAndTarget from "./migrations/0067_routine_watch_and_target.sql" with {
  type: "text",
};
import chatFastMode from "./migrations/0068_chat_fast_mode.sql" with {
  type: "text",
};
import routineWeekdays from "./migrations/0069_routine_weekdays.sql" with {
  type: "text",
};
import evaluationSets from "./migrations/0070_evaluation_sets.sql" with {
  type: "text",
};
import batches from "./migrations/0071_evaluation_batches.sql" with {
  type: "text",
};
import followups from "./migrations/0072_evaluation_followups.sql" with {
  type: "text",
};
import candidates from "./migrations/0073_evaluation_candidates.sql" with {
  type: "text",
};
import reviews from "./migrations/0074_evaluation_reviews.sql" with {
  type: "text",
};
import evaluators from "./migrations/0075_evaluators.sql" with { type: "text" };
import proposals from "./migrations/0076_case_proposals.sql" with {
  type: "text",
};
import relationGraphs from "./migrations/0077_note_relation_graphs.sql" with {
  type: "text",
};
import noteMerge from "./migrations/0078_note_merge.sql" with { type: "text" };
import noteSections from "./migrations/0079_note_sections.sql" with {
  type: "text",
};
import visualizationResources from "./migrations/0080_visualization_resources.sql" with {
  type: "text",
};
import cloudThreads from "./migrations/0081_cloud_threads.sql" with {
  type: "text",
};
import evaluationFolders from "./migrations/0082_evaluation_folders.sql" with {
  type: "text",
};
import cos from "./migrations/0083_cos.sql" with { type: "text" };
import cosDelegations from "./migrations/0084_cos_delegations.sql" with {
  type: "text",
};
import unifyRelationVisualizations from "./migrations/0085_unify_relation_visualizations.sql" with {
  type: "text",
};

/**
 * 適用するマイグレーション。drizzle-kit generate で SQL を作ったら、ここに追記する。
 * SQL はバイナリに埋め込む（実行時に drizzle-kit は使わない）。
 */
export const MIGRATIONS: readonly { name: string; sql: string }[] = [
  { name: "0000_init", sql: init },
  { name: "0001_projects", sql: projects },
  { name: "0002_wiki", sql: wiki },
  { name: "0003_auto_terms", sql: autoTerms },
  { name: "0004_project_links", sql: projectLinks },
  { name: "0005_project_progress", sql: projectProgress },
  { name: "0006_branches", sql: branches },
  { name: "0007_queue", sql: queue },
  { name: "0008_app_state", sql: appState },
  { name: "0009_shared_wikis", sql: sharedWikis },
  { name: "0010_wiki_page_chats", sql: wikiPageChats },
  { name: "0011_tasks", sql: tasks },
  { name: "0012_environments", sql: environments },
  { name: "0013_environment_description", sql: environmentDescription },
  { name: "0014_wiki_page_qas", sql: wikiPageQas },
  { name: "0015_wiki_history", sql: wikiHistory },
  { name: "0016_goal_runs", sql: goalRuns },
  { name: "0017_environment_without_wiki", sql: environmentWithoutWiki },
  { name: "0018_task_archive", sql: taskArchive },
  { name: "0019_chat_context_usage", sql: chatContextUsage },
  { name: "0020_chat_archive", sql: chatArchive },
  { name: "0021_chat_agent", sql: chatAgent },
  { name: "0022_task_due_date", sql: taskDueDate },
  { name: "0023_task_priority", sql: taskPriority },
  { name: "0024_task_description", sql: taskDescription },
  { name: "0025_task_snooze", sql: taskSnooze },
  { name: "0026_task_private_wiki", sql: taskWiki },
  { name: "0027_task_tags", sql: taskTags },
  { name: "0028_task_status_requests", sql: taskStatusRequests },
  { name: "0029_task_manager_chats", sql: taskManagerChats },
  { name: "0030_scoped_notes", sql: scopedNotes },
  { name: "0031_task_recommendations", sql: taskRecommendations },
  { name: "0032_task_start_at", sql: taskStartAt },
  { name: "0033_task_snooze_suggestions", sql: taskSnoozeSuggestions },
  { name: "0034_chat_recommendations", sql: chatRecommendations },
  { name: "0035_usage_records", sql: usageRecords },
  { name: "0036_task_checklist_items", sql: taskChecklistItems },
  { name: "0037_task_auto_starts", sql: taskAutoStarts },
  {
    name: "0038_chat_additional_directories",
    sql: chatAdditionalDirectories,
  },
  { name: "0039_recommendation_history", sql: recommendationHistory },
  { name: "0040_task_additional_directories", sql: taskAdditionalDirectories },
  { name: "0041_auto_compaction", sql: autoCompaction },
  { name: "0042_task_wiki_mode", sql: taskWikiMode },
  { name: "0043_task_link_description", sql: taskLinkDescription },
  { name: "0044_task_snooze_expiry", sql: taskSnoozeExpiry },
  { name: "0045_thread_work_summaries", sql: threadWorkSummaries },
  { name: "0046_goal_run_cleared_session", sql: goalRunClearedSession },
  { name: "0047_task_field_edits", sql: taskFieldEdits },
  { name: "0048_remove_task_goals", sql: removeTaskGoals },
  {
    name: "0049_recommendation_history_metadata",
    sql: recommendationHistoryMetadata,
  },
  {
    name: "0050_recommendation_feedback",
    sql: recommendationFeedback,
  },
  { name: "0051_chat_environment", sql: chatEnvironment },
  { name: "0052_routines", sql: localRoutines },
  { name: "0053_task_link_pins", sql: taskLinkPins },
  { name: "0054_chat_branch_archive", sql: chatBranchArchive },
  { name: "0055_wiki_conversations", sql: wikiConversations },
  { name: "0056_task_creation_thread", sql: taskCreationThread },
  { name: "0057_evaluation_cases", sql: evaluationCases },
  { name: "0058_evaluation_runs", sql: evaluationRuns },
  { name: "0059_routine_active_hours", sql: routineActiveHours },
  { name: "0060_routine_thread", sql: routineThread },
  { name: "0061_thread_requests", sql: threadRequests },
  {
    name: "0062_recommendation_history_failure",
    sql: recommendationHistoryFailure,
  },
  { name: "0063_readonly_views", sql: readonlyViews },
  { name: "0064_mobile_devices", sql: mobileDevices },
  { name: "0065_chat_unread", sql: chatUnread },
  { name: "0066_v_tasks_field_edits", sql: vTasksFieldEdits },
  { name: "0067_routine_watch_and_target", sql: routineWatchAndTarget },
  { name: "0068_chat_fast_mode", sql: chatFastMode },
  { name: "0069_routine_weekdays", sql: routineWeekdays },
  { name: "0070_evaluation_sets", sql: evaluationSets },
  { name: "0071_evaluation_batches", sql: batches },
  { name: "0072_evaluation_followups", sql: followups },
  { name: "0073_evaluation_candidates", sql: candidates },
  { name: "0074_evaluation_reviews", sql: reviews },
  { name: "0075_evaluators", sql: evaluators },
  { name: "0076_case_proposals", sql: proposals },
  { name: "0077_note_relation_graphs", sql: relationGraphs },
  { name: "0078_note_merge", sql: noteMerge },
  { name: "0079_note_sections", sql: noteSections },
  { name: "0080_visualization_resources", sql: visualizationResources },
  { name: "0081_cloud_threads", sql: cloudThreads },
  { name: "0082_evaluation_folders", sql: evaluationFolders },
  { name: "0083_cos", sql: cos },
  { name: "0084_cos_delegations", sql: cosDelegations },
  {
    name: "0085_unify_relation_visualizations",
    sql: unifyRelationVisualizations,
  },
];

/**
 * 表を作り直すマイグレーション（drizzle-kit が先頭に `PRAGMA foreign_keys=OFF` を出す）。
 * 外部キーの設定はトランザクションの中では変えられないので、外で切ってから適用する。
 */
const needsForeignKeysOff = (sql: string): boolean =>
  /PRAGMA\s+foreign_keys\s*=\s*OFF/i.test(sql);

/** 未適用のマイグレーションを順に適用する。 */
export const runMigrations = (
  sqlite: Database,
  migrations: readonly { name: string; sql: string }[] = MIGRATIONS,
): string[] => {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS __migrations (
    name TEXT PRIMARY KEY NOT NULL,
    applied_at INTEGER NOT NULL
  )`);
  const applied = new Set(
    sqlite
      .query<{ name: string }, []>("SELECT name FROM __migrations")
      .all()
      .map((row) => row.name),
  );
  const newlyApplied: string[] = [];
  for (const migration of migrations) {
    if (applied.has(migration.name)) {
      continue;
    }
    const foreignKeysOff =
      needsForeignKeysOff(migration.sql) &&
      sqlite.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get()
        ?.foreign_keys === 1;
    if (foreignKeysOff) sqlite.exec("PRAGMA foreign_keys = OFF;");
    try {
      sqlite.transaction(() => {
        for (const statement of migration.sql.split(
          "--> statement-breakpoint",
        )) {
          if (statement.trim() !== "") {
            sqlite.exec(statement);
          }
        }
        // 外部キーを切っている間に壊れた参照ができていないか、コミットの前に確かめる
        if (foreignKeysOff) {
          const broken = sqlite.query("PRAGMA foreign_key_check").all();
          if (broken.length > 0) {
            throw new Error(
              `Migration ${migration.name} broke foreign keys: ${JSON.stringify(broken)}`,
            );
          }
        }
        sqlite
          .query("INSERT INTO __migrations (name, applied_at) VALUES (?, ?)")
          .run(migration.name, Date.now());
      })();
    } finally {
      if (foreignKeysOff) sqlite.exec("PRAGMA foreign_keys = ON;");
    }
    newlyApplied.push(migration.name);
  }
  return newlyApplied;
};

/**
 * このプロセスが知らないマイグレーションが DB に適用済みなら、その名前を返す（#634）。
 * `monet` 本体の更新後に古い `monet mcp` が起動したまま残っていると、
 * 列削除などのマイグレーションでスキーマ不整合が起きることがある。
 */
export const findUnknownMigrations = (
  sqlite: Database,
  migrations: readonly { name: string }[] = MIGRATIONS,
): string[] => {
  const known = new Set(migrations.map((migration) => migration.name));
  try {
    return sqlite
      .query<{ name: string }, []>(
        "SELECT name FROM __migrations ORDER BY name ASC",
      )
      .all()
      .map((row) => row.name)
      .filter((name) => !known.has(name));
  } catch {
    return [];
  }
};
