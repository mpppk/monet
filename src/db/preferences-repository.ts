import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { parseAgentDefaults } from "../chat/agent-defaults.ts";
import {
  type AgentDefaults,
  agentDefaultsOf,
  type ChatDefaults,
  type ModelEffort,
  rememberModelEffort,
} from "../chat/chat-defaults.ts";
import type { Effort } from "../chat/chat-service.ts";
import {
  type CosDailyReport,
  readCosDailyReport,
  saveCosDailyReport,
} from "../task/cos-daily.ts";
import {
  DEFAULT_RECOMMENDATION_MODEL,
  type RecommendationModel,
} from "../task/recommendation-model.ts";
import { relatedLinkPatterns } from "../task/related-link-patterns.ts";
import { type FilterState, isFilterState } from "../web/lib/thread-filter.ts";
import { DEFAULT_AUTO_COMPACTION_KEY, readAppState } from "./app-state.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  AGENT_IDS,
  appState,
  environments,
  tasks,
  wikiPages,
} from "./schema.ts";
import { activeNoteIds } from "./wiki-redirects.ts";

const DEFAULT_UNASSIGNED_ENVIRONMENT_KEY = "default_unassigned_environment";
const CHAT_DEFAULTS_KEY = "chat_defaults";
const MODEL_EFFORTS_KEY = "model_efforts";
const effortValues: readonly (Effort | null)[] = [
  null,
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
const readModelEfforts = (db: Pick<Db, "select">): ModelEffort[] => {
  const value = db
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, MODEL_EFFORTS_KEY))
    .get()?.value;
  return Array.isArray(value)
    ? value.filter(
        (entry): entry is ModelEffort =>
          typeof entry === "object" &&
          entry !== null &&
          (AGENT_IDS as readonly string[]).includes(entry.agent) &&
          typeof entry.model === "string" &&
          entry.model !== "" &&
          effortValues.includes(entry.effort),
      )
    : [];
};

const RECOMMENDATION_KEY = "recommendation_model";
const AGENT_DEFAULTS_KEY = "agent_defaults";
const THREAD_FILTER_KEY = "thread_filter";
const PINNED_TASKS_KEY = "pinned_tasks";
const FAVORITE_NOTES_KEY = "favorite_notes";
const AUTO_TAGS_KEY = "auto_tags";
const RELATED_LINK_PATTERNS_KEY = "related_link_patterns";
const PREVENT_SLEEP_KEY = "prevent_idle_sleep";
const booleanPreference = (db: Db, key: string, defaultValue = false) => ({
  read: (): Result.Result<boolean, DatabaseError> =>
    Result.try({
      try: () => {
        const row = db
          .select({ value: appState.value })
          .from(appState)
          .where(eq(appState.key, key))
          .get();
        return row === undefined ? defaultValue : row.value === true;
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  write: (enabled: boolean): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({ key, value: enabled, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: enabled, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
});
const START_GOAL_ON_CREATE_KEY = "start_goal_on_create";

/** app_state の ID 配列を読む。 */
const readIds = (db: Pick<Db, "select">, key: string): string[] => {
  const value = db
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, key))
    .get()?.value;
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
};

/** アプリ全体の設定。サーバを再起動しても引き継ぐよう app_state に保存する。 */
export const createPreferencesRepository = (db: Db) => ({
  recommendationModel: (): Result.Result<RecommendationModel, DatabaseError> =>
    Result.try({
      try: () => {
        const saved = parseAgentDefaults(readAppState(db, RECOMMENDATION_KEY));
        return saved
          ? { agent: saved.agent, model: saved.model }
          : DEFAULT_RECOMMENDATION_MODEL;
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
  saveRecommendationModel: (
    settings: RecommendationModel,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const values = {
          value: { ...settings, effort: null },
          updatedAt: new Date(),
        };
        db.insert(appState)
          .values({ key: RECOMMENDATION_KEY, ...values })
          .onConflictDoUpdate({ target: appState.key, set: values })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
  threadFilter: (
    legacy?: FilterState,
  ): Result.Result<FilterState | null, DatabaseError> =>
    Result.try({
      try: () => {
        // 別のブラウザが先に移行・編集した設定を上書きしない。
        if (legacy) {
          db.insert(appState)
            .values({
              key: THREAD_FILTER_KEY,
              value: legacy,
              updatedAt: new Date(),
            })
            .onConflictDoNothing()
            .run();
        }
        const value = readAppState(db, THREAD_FILTER_KEY);
        return isFilterState(value) ? value : null;
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
  saveThreadFilter: (state: FilterState): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const values = { value: state, updatedAt: new Date() };
        db.insert(appState)
          .values({ key: THREAD_FILTER_KEY, ...values })
          .onConflictDoUpdate({ target: appState.key, set: values })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
  pinnedTaskIds: (): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () => readIds(db, PINNED_TASKS_KEY),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setTaskPinned: (
    taskId: string,
    pinned: boolean,
  ): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            // 別タブから同時に保存しても、それまでのピン留めを保持する。
            const existing = new Set(
              tx
                .select({ id: tasks.id })
                .from(tasks)
                .all()
                .map(({ id }) => id),
            );
            const current = readIds(tx, PINNED_TASKS_KEY).filter((id) =>
              existing.has(id),
            );
            if (!existing.has(taskId) || pinned === current.includes(taskId)) {
              return current;
            }
            const value = pinned
              ? [taskId, ...current]
              : current.filter((id) => id !== taskId);
            const updatedAt = new Date();
            tx.insert(appState)
              .values({ key: PINNED_TASKS_KEY, value, updatedAt })
              .onConflictDoUpdate({
                target: appState.key,
                set: { value, updatedAt },
              })
              .run();
            return value;
          },
          { behavior: "immediate" },
        ),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  favoriteNoteIds: (): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () => readIds(db, FAVORITE_NOTES_KEY),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setNoteFavorite: (
    id: string,
    favorite: boolean,
  ): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            const current = readIds(tx, FAVORITE_NOTES_KEY);
            const ids = activeNoteIds(tx, id);
            if (favorite === current.some((item) => ids.includes(item)))
              return current;
            // 削除済み・存在しないノートへの登録は行わない。
            if (
              favorite &&
              !tx
                .select({ id: wikiPages.id })
                .from(wikiPages)
                .where(eq(wikiPages.id, id))
                .get()
            )
              return current;
            const value = favorite
              ? [...current, id]
              : current.filter((item) => !ids.includes(item));
            const updatedAt = new Date();
            tx.insert(appState)
              .values({ key: FAVORITE_NOTES_KEY, value, updatedAt })
              .onConflictDoUpdate({
                target: appState.key,
                set: { value, updatedAt },
              })
              .run();
            return value;
          },
          { behavior: "immediate" },
        ),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** 新しい Claude Code の会話の自動コンパクションの初期値（#620）。 */
  defaultAutoCompaction: (): Result.Result<boolean, DatabaseError> =>
    Result.try({
      try: () => readAppState(db, DEFAULT_AUTO_COMPACTION_KEY) === true,
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setDefaultAutoCompaction: (
    enabled: boolean,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({
            key: DEFAULT_AUTO_COMPACTION_KEY,
            value: enabled,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: enabled, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** 新しいタスク未所属スレッドの環境。削除された環境は未設定として扱う。 */
  defaultUnassignedEnvironmentId: (): Result.Result<
    string | null,
    DatabaseError
  > =>
    Result.try({
      try: () => {
        const value = readAppState(db, DEFAULT_UNASSIGNED_ENVIRONMENT_KEY);
        if (typeof value !== "string") return null;
        return (
          db
            .select({ id: environments.id })
            .from(environments)
            .where(eq(environments.id, value))
            .get()?.id ?? null
        );
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setDefaultUnassignedEnvironmentId: (
    value: string | null,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({ key: DEFAULT_UNASSIGNED_ENVIRONMENT_KEY, value, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  modelEfforts: (): Result.Result<ModelEffort[], DatabaseError> =>
    Result.try({
      try: () => readModelEfforts(db),
      catch: (cause) => new DatabaseError({ cause }),
    }),
  /** 1 モデル分だけ更新し、別タブからの更新を失わない。 */
  saveModelEffort: (next: ModelEffort): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () =>
        db.transaction(
          (tx) => {
            const value = rememberModelEffort(readModelEfforts(tx), next);
            const updatedAt = new Date();
            tx.insert(appState)
              .values({ key: MODEL_EFFORTS_KEY, value, updatedAt })
              .onConflictDoUpdate({
                target: appState.key,
                set: { value, updatedAt },
              })
              .run();
          },
          { behavior: "immediate" },
        ),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** 最後に選んだモデルと effort（#164）。まだ選んでいなければ null。 */
  chatDefaults: (): Result.Result<ChatDefaults | null, DatabaseError> =>
    Result.try({
      try: () =>
        (db
          .select()
          .from(appState)
          .where(eq(appState.key, CHAT_DEFAULTS_KEY))
          .get()?.value as ChatDefaults | undefined) ?? null,
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** コマンドパレットで選んだ既定の AI とモデル（#554）。まだ選んでいなければ null。 */
  agentDefaults: (): Result.Result<AgentDefaults | null, DatabaseError> =>
    Result.try({
      try: () =>
        parseAgentDefaults(
          db
            .select({ value: appState.value })
            .from(appState)
            .where(eq(appState.key, AGENT_DEFAULTS_KEY))
            .get()?.value,
        ),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  saveAgentDefaults: (
    defaults: AgentDefaults,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        const value = {
          agent: defaults.agent,
          model: defaults.model,
          effort: defaults.effort,
          ...(defaults.agent === "codex" && defaults.fastMode === true
            ? { fastMode: true }
            : {}),
        };
        db.insert(appState)
          .values({ key: AGENT_DEFAULTS_KEY, value, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** 既定の AI とモデルを未設定に戻す（Claude Code と最後に選んだモデルを使う。#554）。 */
  clearAgentDefaults: (): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        db.delete(appState).where(eq(appState.key, AGENT_DEFAULTS_KEY)).run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /**
   * 実行に使う AI とモデル（#554）。既定の AI とモデルが無ければ、Claude Code と最後に選んだモデル（#164）。
   */
  runDefaults: (): Result.Result<AgentDefaults, DatabaseError> =>
    Result.try({
      try: () => {
        const read = (key: string) =>
          db
            .select({ value: appState.value })
            .from(appState)
            .where(eq(appState.key, key))
            .get()?.value;
        return agentDefaultsOf(
          parseAgentDefaults(read(AGENT_DEFAULTS_KEY)),
          (read(CHAT_DEFAULTS_KEY) as ChatDefaults | undefined) ?? null,
        );
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /**
   * 作成ダイアログでゴール付きのタスクを作ったら、すぐにゴールの実行を始めるか（#402）。既定はオフ。
   */
  startGoalOnCreate: booleanPreference(db, START_GOAL_ON_CREATE_KEY).read,
  setStartGoalOnCreate: booleanPreference(db, START_GOAL_ON_CREATE_KEY).write,
  preventIdleSleep: booleanPreference(db, PREVENT_SLEEP_KEY, true).read,
  setPreventIdleSleep: booleanPreference(db, PREVENT_SLEEP_KEY, true).write,

  /** CoS の 1 日 1 回の報告（#1261）。既定はオン、9:00。 */
  cosDailyReport: (): Result.Result<CosDailyReport, DatabaseError> =>
    Result.try({
      try: () => readCosDailyReport(db),
      catch: (cause) => new DatabaseError({ cause }),
    }),
  setCosDailyReport: (
    value: CosDailyReport,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => saveCosDailyReport(db, value),
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** タスクの関連リンクを折りたたむ、アプリ共通の URL パターン（#564）。 */
  relatedLinkPatterns: (): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () => {
        const row = db
          .select({ value: appState.value })
          .from(appState)
          .where(eq(appState.key, RELATED_LINK_PATTERNS_KEY))
          .get();
        const parsed = relatedLinkPatterns.safeParse(row?.value);
        return parsed.success ? parsed.data : [];
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setRelatedLinkPatterns: (
    patterns: string[],
  ): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({
            key: RELATED_LINK_PATTERNS_KEY,
            value: patterns,
            updatedAt,
          })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: patterns, updatedAt },
          })
          .run();
        return patterns;
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  /** タスクを作ったときにタグを自動で割り当てるか（#361）。既定はオン。 */
  autoTags: (): Result.Result<boolean, DatabaseError> =>
    Result.try({
      try: () =>
        db
          .select({ value: appState.value })
          .from(appState)
          .where(eq(appState.key, AUTO_TAGS_KEY))
          .get()?.value !== false,
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setAutoTags: (enabled: boolean): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({ key: AUTO_TAGS_KEY, value: enabled, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: enabled, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),

  saveChatDefaults: (
    defaults: ChatDefaults,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        const value = { model: defaults.model, effort: defaults.effort };
        db.insert(appState)
          .values({ key: CHAT_DEFAULTS_KEY, value, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value, updatedAt },
          })
          .run();
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
});

export type PreferencesRepository = ReturnType<
  typeof createPreferencesRepository
>;
