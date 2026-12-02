import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import type { ChatDefaults } from "../chat/chat-defaults.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import { appState, tasks } from "./schema.ts";

const CHAT_DEFAULTS_KEY = "chat_defaults";
const PINNED_TASKS_KEY = "pinned_tasks";
const AUTO_TAGS_KEY = "auto_tags";
const START_GOAL_ON_CREATE_KEY = "start_goal_on_create";

/** サイドバーでの並び順。先頭が直近にピン留めしたタスク。 */
const readPinnedTaskIds = (db: Pick<Db, "select">): string[] => {
  const value = db
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, PINNED_TASKS_KEY))
    .get()?.value;
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string")
    : [];
};

/** アプリ全体の設定。サーバを再起動しても引き継ぐよう app_state に保存する。 */
export const createPreferencesRepository = (db: Db) => ({
  pinnedTaskIds: (): Result.Result<string[], DatabaseError> =>
    Result.try({
      try: () => readPinnedTaskIds(db),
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
            const current = readPinnedTaskIds(tx).filter((id) =>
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

  /**
   * 作成ダイアログでゴール付きのタスクを作ったら、すぐにゴールの実行を始めるか（#402）。既定はオフ。
   */
  startGoalOnCreate: (): Result.Result<boolean, DatabaseError> =>
    Result.try({
      try: () =>
        db
          .select({ value: appState.value })
          .from(appState)
          .where(eq(appState.key, START_GOAL_ON_CREATE_KEY))
          .get()?.value === true,
      catch: (cause) => new DatabaseError({ cause }),
    }),

  setStartGoalOnCreate: (
    enabled: boolean,
  ): Result.Result<void, DatabaseError> =>
    Result.try({
      try: () => {
        const updatedAt = new Date();
        db.insert(appState)
          .values({ key: START_GOAL_ON_CREATE_KEY, value: enabled, updatedAt })
          .onConflictDoUpdate({
            target: appState.key,
            set: { value: enabled, updatedAt },
          })
          .run();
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
