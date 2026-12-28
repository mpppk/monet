import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  max,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";
import { MAX_CHECKLIST_ITEMS } from "../task/inputs.ts";
import type { TaskPriority } from "../task/priority.ts";
import type { SnoozeTarget } from "../task/snooze.ts";
import type { TaskUpdateOrigin } from "../task/update-origin.ts";
import { DatabaseError } from "./chat-repository.ts";
import {
  EnvironmentNotFoundError,
  insertEnvironment,
  WikiNotFoundError,
} from "./environment-repository.ts";
import type { Db } from "./index.ts";
import {
  chats,
  cloudThreads,
  environments,
  type TaskChecklistItemRow,
  type TaskFieldEdits,
  type TaskLinkRow,
  type TaskRow,
  type TaskStatus,
  type TaskWikiMode,
  taskChecklistItems,
  taskLinks,
  tasks,
  type WikiRow,
  wikis,
} from "./schema.ts";

export { WikiNotFoundError };

/** タスクの環境が Wiki を使っていない（#232）。 */
export class TaskWithoutWikiError extends ErrorFactory({
  name: "TaskWithoutWikiError",
  message: "このタスクの環境は Wiki を使っていません。",
}) {}

export type TaskWikiFields = Pick<
  TaskRow,
  "wikiId" | "taskWikiId" | "useTaskWiki"
> & { wikiMode?: TaskWikiMode | undefined };

/** タスクが利用する Wiki の設定（#550）。旧データ・テストでは useTaskWiki から補う。 */
export const taskWikiModeOf = (
  task: Pick<TaskRow, "useTaskWiki"> & { wikiMode?: TaskWikiMode | undefined },
): TaskWikiMode => task.wikiMode ?? (task.useTaskWiki ? "task" : "environment");

/** タスクが環境の Wiki を利用するか（#550）。 */
export const usesEnvironmentWiki = (
  task: Pick<TaskRow, "useTaskWiki"> & { wikiMode?: TaskWikiMode | undefined },
): boolean => {
  const mode = taskWikiModeOf(task);
  return mode === "environment" || mode === "both";
};

/** タスクがタスク限定 Wiki を利用するか（#550）。 */
export const usesTaskWiki = (
  task: Pick<TaskRow, "useTaskWiki"> & { wikiMode?: TaskWikiMode | undefined },
): boolean => {
  const mode = taskWikiModeOf(task);
  return mode === "task" || mode === "both";
};

/**
 * タスクが使う代表 Wiki。環境の Wiki を明示的に開くとき（environmentWiki: true）は環境の設定を使う。
 * 「両方」では `/wiki` がタスク限定 Wiki、`/environment-wiki` が環境の Wiki に対応する（#550）。
 */
export const wikiIdOf = (
  task: TaskWikiFields,
  environmentWiki = false,
): string | null =>
  !environmentWiki && usesTaskWiki(task) ? task.taskWikiId : task.wikiId;

/**
 * タスクの会話で参照できる Wiki ID の一覧（優先順: タスク限定 Wiki → 環境の Wiki。#550）。
 * environmentWiki: true は環境の Wiki を明示的に開いている場合で、環境の Wiki だけを返す。
 */
export const activeWikiIdsOf = (
  task: TaskWikiFields,
  environmentWiki = false,
): string[] => {
  if (environmentWiki) {
    return task.wikiId === null ? [] : [task.wikiId];
  }
  const ids: string[] = [];
  if (usesTaskWiki(task) && task.taskWikiId !== null) {
    ids.push(task.taskWikiId);
  }
  if (
    usesEnvironmentWiki(task) &&
    task.wikiId !== null &&
    !ids.includes(task.wikiId)
  ) {
    ids.push(task.wikiId);
  }
  return ids;
};

/** タスクが参照する Wiki。環境が Wiki を使っていなければ TaskWithoutWikiError。 */
export const requireWikiId = (
  task: TaskWikiFields,
  environmentWiki = false,
): Result.Result<string, TaskWithoutWikiError> => {
  const id = wikiIdOf(task, environmentWiki);
  return id === null
    ? Result.fail(new TaskWithoutWikiError())
    : Result.succeed(id);
};

/** Wiki と、それを参照しているタスクの数。 */
export type WikiSummary = WikiRow & { taskCount: number };

export class TaskNotFoundError extends ErrorFactory({
  name: "TaskNotFoundError",
  message: (fields) => `Task not found: ${fields.taskId}`,
  fields: ErrorFactory.fields<{ taskId: string }>(),
}) {}

export class TaskLinkNotFoundError extends ErrorFactory({
  name: "TaskLinkNotFoundError",
  message: (fields) => `Task link not found: ${fields.linkId}`,
  fields: ErrorFactory.fields<{ linkId: string }>(),
}) {}

export class ChecklistItemNotFoundError extends ErrorFactory({
  name: "ChecklistItemNotFoundError",
  message: (fields) => `Checklist item not found: ${fields.itemId}`,
  fields: ErrorFactory.fields<{ itemId: string }>(),
}) {}

/** 並べ替えの id が、タスクのチェック項目と一致しない（#501）。 */
export class ChecklistOrderMismatchError extends ErrorFactory({
  name: "ChecklistOrderMismatchError",
  message:
    "チェック項目の並びが最新ではありません。読み直してから並べ替えてください。",
}) {}

/** チェック項目が多すぎる（#501）。 */
export class ChecklistFullError extends ErrorFactory({
  name: "ChecklistFullError",
  message: `チェック項目は 1 つのタスクに ${MAX_CHECKLIST_ITEMS} 件までです。`,
}) {}

/** タスクのチェックリストの進み具合（#501）。updatedAt は項目を最後に変えた日時（項目が無ければ null）。 */
export type ChecklistProgress = {
  done: number;
  total: number;
  updatedAt: Date | null;
};

const requireChecklistItem = (
  row: TaskChecklistItemRow | undefined,
  itemId: string,
): Result.Result<TaskChecklistItemRow, ChecklistItemNotFoundError> =>
  row === undefined
    ? Result.fail(new ChecklistItemNotFoundError({ itemId }))
    : Result.succeed(row);

const requireLink = (
  row: TaskLinkRow | undefined,
  linkId: string,
): Result.Result<TaskLinkRow, TaskLinkNotFoundError> =>
  row === undefined
    ? Result.fail(new TaskLinkNotFoundError({ linkId }))
    : Result.succeed(row);

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

const requireTask = (
  row: TaskRow | undefined,
  taskId: string,
): Result.Result<TaskRow, TaskNotFoundError> =>
  row === undefined
    ? Result.fail(new TaskNotFoundError({ taskId }))
    : Result.succeed(row);

type ProgressSavedListener = (
  before: TaskRow,
  after: TaskRow,
  origin: TaskUpdateOrigin,
) => void;

const notifyProgressSaved = (
  listener: ProgressSavedListener | undefined,
  before: TaskRow | undefined,
  after: TaskRow,
  origin: TaskUpdateOrigin,
) => {
  if (before === undefined) return;
  try {
    listener?.(before, after, origin);
  } catch (error) {
    console.warn("タスクの更新を知らせられませんでした:", error);
  }
};

/** タスクの永続化。会話の所属は chats.task_id に持つ。 */
const fieldEditsAfter = (
  tx: Parameters<Parameters<Db["transaction"]>[0]>[0],
  before: TaskRow | undefined,
  values: {
    description?: string | undefined;
    progressNote?: string | undefined;
    status?: TaskStatus | undefined;
  },
  origin: TaskUpdateOrigin,
  now: Date,
  options?: { forceStatus?: boolean },
): TaskFieldEdits | null => {
  const descriptionChanged =
    values.description !== undefined &&
    values.description !== before?.description;
  const progressNoteChanged =
    values.progressNote !== undefined &&
    values.progressNote !== before?.progressNote;
  const statusChanged =
    values.status !== undefined &&
    (options?.forceStatus === true || values.status !== before?.status);
  if (!descriptionChanged && !progressNoteChanged && !statusChanged) {
    return before?.fieldEdits ?? null;
  }
  const chatContext =
    origin.source === "chat" && origin.chatId !== undefined
      ? (() => {
          const row = tx
            .select({ id: chats.id, groupId: chats.groupId })
            .from(chats)
            .where(eq(chats.id, origin.chatId))
            .get();
          const threadId =
            row === undefined
              ? origin.chatId
              : row.groupId === ""
                ? row.id
                : row.groupId;
          return { chat_id: origin.chatId, thread_id: threadId };
        })()
      : {};
  const edit = {
    source: origin.source,
    edited_by: origin.editedBy ?? null,
    edited_at: now.toISOString(),
    ...chatContext,
  };
  const changed: TaskFieldEdits = {};
  if (descriptionChanged) changed.description = edit;
  if (progressNoteChanged) changed.progress_note = edit;
  if (statusChanged) changed.status = edit;
  return { ...before?.fieldEdits, ...changed };
};

// リンクを削除した場合も list_tasks の差分に含めるため、同じトランザクションで更新する。
const writeLink = <T extends TaskLinkRow | undefined>(
  db: Db,
  write: (tx: Parameters<Parameters<Db["transaction"]>[0]>[0]) => T,
) =>
  run(() =>
    db.transaction((tx) => {
      const link = write(tx);
      if (link)
        tx.update(tasks)
          .set({ updatedAt: new Date() })
          .where(eq(tasks.id, link.taskId))
          .run();
      return link;
    }),
  );

export const createTaskRepository = (
  db: Db,
  options: {
    /**
     * 進捗を保存したあとに呼ぶ（会話への記録。#1243）。保存の前後のタスクと、更新の出どころを渡す。
     * 例外を投げても保存は取り消さない。
     */
    onProgressSaved?: ProgressSavedListener;
    /** タスクを作ったあとに呼ぶ（#1261）。例外を投げても作成は取り消さない。 */
    onTaskCreated?: (task: TaskRow, origin: TaskUpdateOrigin) => void;
    onArchivedChanged?: ((taskId: string) => void) | undefined;
  } = {},
) => ({
  /**
   * タスクを作る。environmentId があればその環境に入れ、無ければタスクと同じ名前の環境
   * （directories のディレクトリと、新しい Wiki）を作って入れる。
   */
  createTask: (input: {
    name: string;
    id?: string;
    environmentId?: string;
    /** 環境を新しく作るときのディレクトリ。 */
    directories?: string[];
    /** 最初の進捗（指定した項目だけ。#309）。指定があれば進捗の最終更新日時も今にする。 */
    progress?: {
      status?: TaskStatus | undefined;
      progressNote?: string | undefined;
    };
    dueDate?: string | undefined;
    /** タスクの説明（URL からの下書きなど。#402）。 */
    description?: string | undefined;
    origin?: TaskUpdateOrigin | undefined;
    /** 最初の関連リンク（#309）。タスクと同じトランザクションで作る。 */
    links?: readonly { url: string; label: string | null }[];
  }): Result.Result<TaskRow, EnvironmentNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const now = new Date();
            const environment =
              input.environmentId === undefined
                ? insertEnvironment(
                    tx,
                    { name: input.name, directories: input.directories ?? [] },
                    now,
                  )
                : tx
                    .select()
                    .from(environments)
                    .where(eq(environments.id, input.environmentId))
                    .get();
            if (environment === undefined) return undefined;
            const progress = input.progress ?? {};
            const hasProgress = Object.values(progress).some(
              (value) => value !== undefined,
            );
            const origin = input.origin;
            const createdFrom =
              origin?.source === "chat" && origin.chatId !== undefined
                ? tx
                    .select({ groupId: chats.groupId })
                    .from(chats)
                    .where(
                      and(eq(chats.id, origin.chatId), isNull(chats.taskId)),
                    )
                    .get()
                : undefined;
            const task = tx
              .insert(tasks)
              .values({
                id: input.id ?? crypto.randomUUID(),
                name: input.name,
                ...(input.description === undefined
                  ? {}
                  : { description: input.description }),
                environmentId: environment.id,
                wikiId: environment.wikiId,
                ...(progress.status === undefined
                  ? {}
                  : { status: progress.status }),
                ...(progress.progressNote === undefined
                  ? {}
                  : { progressNote: progress.progressNote }),
                fieldEdits: fieldEditsAfter(
                  tx,
                  undefined,
                  { description: input.description, ...progress },
                  input.origin ?? { source: "task_screen" },
                  now,
                ),
                dueDate: input.dueDate ?? null,
                ...(hasProgress ? { progressUpdatedAt: now } : {}),
                createdAt: now,
                createdFromGroupId: createdFrom?.groupId ?? null,
                updatedAt: now,
              })
              .returning()
              .get();
            for (const link of input.links ?? []) {
              tx.insert(taskLinks)
                .values({
                  id: crypto.randomUUID(),
                  taskId: task.id,
                  url: link.url,
                  label: link.label,
                  createdAt: now,
                  updatedAt: now,
                })
                .run();
            }
            return task;
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((row) =>
        row === undefined
          ? Result.fail(
              new EnvironmentNotFoundError({
                environmentId: input.environmentId ?? "",
              }),
            )
          : Result.succeed(row),
      ),
      Result.inspect((task) => {
        try {
          options.onTaskCreated?.(
            task,
            input.origin ?? { source: "task_screen" },
          );
        } catch (error) {
          console.warn("タスクの作成を知らせられませんでした:", error);
        }
      }),
    ),

  /** タスクを別の環境に移す。参照する Wiki も移った環境のものになる。 */
  setEnvironment: (
    taskId: string,
    environmentId: string,
  ): Result.Result<
    TaskRow,
    TaskNotFoundError | EnvironmentNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const environment = tx
              .select()
              .from(environments)
              .where(eq(environments.id, environmentId))
              .get();
            if (environment === undefined) {
              return { kind: "environment-not-found" as const };
            }
            const row = tx
              .update(tasks)
              .set({
                environmentId,
                wikiId: environment.wikiId,
                updatedAt: new Date(),
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
            // 実行中の回答には触れず、次の質問から移動先の作業ディレクトリを使う。
            const cwd = environment.directories[0];
            if (row && cwd)
              tx.update(chats)
                .set({ cwd })
                .where(eq(chats.taskId, taskId))
                .run();
            if (row)
              tx.update(cloudThreads)
                .set({ environmentId })
                .where(eq(cloudThreads.taskId, taskId))
                .run();
            return { kind: "updated" as const, row };
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((result) =>
        result.kind === "environment-not-found"
          ? Result.fail(new EnvironmentNotFoundError({ environmentId }))
          : requireTask(result.row, taskId),
      ),
    ),

  /**
   * タスクが利用する Wiki の設定を切り替える（#550）。
   * タスク限定 Wiki を初めて有効（task / both）にするときだけ、空のタスク限定 Wiki を同時に作成する。
   */
  setWikiMode: (
    taskId: string,
    mode: TaskWikiMode,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const row = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (row === undefined) return row;
            const needsTaskWiki = mode === "task" || mode === "both";
            if (
              row.wikiMode === mode &&
              (!needsTaskWiki || row.taskWikiId !== null)
            ) {
              return row;
            }
            const now = new Date();
            let taskWikiId = row.taskWikiId;
            if (needsTaskWiki && taskWikiId === null) {
              taskWikiId = crypto.randomUUID();
              tx.insert(wikis)
                .values({
                  id: taskWikiId,
                  name: row.name,
                  taskPrivate: true,
                  createdAt: now,
                  updatedAt: now,
                })
                .run();
            }
            return tx
              .update(tasks)
              .set({
                taskWikiId,
                useTaskWiki: mode === "task",
                wikiMode: mode,
                updatedAt: now,
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /** タスク限定 Wiki を切り替える（後方互換 API。setWikiMode のラッパー）。 */
  setUseTaskWiki: (
    taskId: string,
    enabled: boolean,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const row = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            const mode: TaskWikiMode = enabled ? "task" : "environment";
            if (
              row === undefined ||
              (row.wikiMode === mode && (!enabled || row.taskWikiId !== null))
            ) {
              return row;
            }
            const now = new Date();
            let taskWikiId = row.taskWikiId;
            if (enabled && taskWikiId === null) {
              taskWikiId = crypto.randomUUID();
              tx.insert(wikis)
                .values({
                  id: taskWikiId,
                  name: row.name,
                  taskPrivate: true,
                  createdAt: now,
                  updatedAt: now,
                })
                .run();
            }
            return tx
              .update(tasks)
              .set({
                taskWikiId,
                useTaskWiki: enabled,
                wikiMode: mode,
                updatedAt: now,
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /** 環境で共有できる Wiki（作った順）と、参照しているタスクの数。 */
  listWikis: (): Result.Result<WikiSummary[], DatabaseError> =>
    run(() => {
      const counts = new Map(
        db
          .select({ wikiId: tasks.wikiId, n: count() })
          .from(tasks)
          .where(inArray(tasks.wikiMode, ["environment", "both"]))
          .groupBy(tasks.wikiId)
          .all()
          .map((row) => [row.wikiId, row.n]),
      );
      return db
        .select()
        .from(wikis)
        .where(and(eq(wikis.taskPrivate, false), eq(wikis.scope, "wiki")))
        .orderBy(asc(wikis.createdAt))
        .all()
        .map((wiki) => ({ ...wiki, taskCount: counts.get(wiki.id) ?? 0 }));
    }),

  /** Wiki の名前を変える（共有しているすべてのタスクに反映される）。 */
  renameWiki: (
    wikiId: string,
    name: string,
  ): Result.Result<WikiRow, WikiNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db
          .update(wikis)
          .set({ name, updatedAt: new Date() })
          .where(eq(wikis.id, wikiId))
          .returning()
          .get(),
      ),
      Result.andThen((row) =>
        row === undefined
          ? Result.fail(new WikiNotFoundError({ wikiId }))
          : Result.succeed(row),
      ),
    ),

  /** 作った順（並びが勝手に変わらないように）。 */
  listTasks: (): Result.Result<TaskRow[], DatabaseError> =>
    run(() => db.select().from(tasks).orderBy(asc(tasks.createdAt)).all()),

  getTask: (
    taskId: string,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() => db.select().from(tasks).where(eq(tasks.id, taskId)).get()),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  renameTask: (
    taskId: string,
    name: string,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db
          .update(tasks)
          .set({ name, updatedAt: new Date() })
          .where(eq(tasks.id, taskId))
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /** 生成中に利用者が名前を変えたタスクには、生成した名前を上書きしない。 */
  renameTaskIf: (
    taskId: string,
    expectedName: string,
    name: string,
  ): Result.Result<boolean, DatabaseError> =>
    run(
      () =>
        db
          .update(tasks)
          .set({ name, updatedAt: new Date() })
          .where(and(eq(tasks.id, taskId), eq(tasks.name, expectedName)))
          .returning({ id: tasks.id })
          .get() !== undefined,
    ),

  updateDescription: (
    taskId: string,
    description: string,
    origin: TaskUpdateOrigin = { source: "task_screen" },
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const before = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (before === undefined || before.description === description)
              return before;
            const now = new Date();
            return tx
              .update(tasks)
              .set({
                description,
                fieldEdits: fieldEditsAfter(
                  tx,
                  before,
                  { description },
                  origin,
                  now,
                ),
                updatedAt: now,
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /**
   * タスクをアーカイブする・復元する（#241）。進捗の状態や環境などは変えず、
   * アーカイブした日時だけを付け外しする。すでにその状態なら日時も変えない。
   */
  setArchived: (
    taskId: string,
    archived: boolean,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const row = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (row === undefined || (row.archivedAt !== null) === archived) {
              return { row, changed: false };
            }
            const now = new Date();
            const saved = tx
              .update(tasks)
              .set({ archivedAt: archived ? now : null, updatedAt: now })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
            return { row: saved, changed: true };
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen(({ row, changed }) =>
        Result.pipe(
          requireTask(row, taskId),
          Result.inspect(() => {
            if (changed) options.onArchivedChanged?.(taskId);
          }),
        ),
      ),
    ),

  /** Claude Code に渡す、このタスクの追加のディレクトリ（#527）。 */
  additionalDirectoriesOf: (
    taskId: string,
  ): Result.Result<string[], DatabaseError> =>
    run(
      () =>
        db
          .select({ directories: tasks.additionalDirectories })
          .from(tasks)
          .where(eq(tasks.id, taskId))
          .get()?.directories ?? [],
    ),

  setAdditionalDirectories: (
    taskId: string,
    additionalDirectories: string[],
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db
          .update(tasks)
          .set({ additionalDirectories, updatedAt: new Date() })
          .where(eq(tasks.id, taskId))
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /** 回答からの用語ページの自動作成を切り替える。 */
  setAutoTerms: (
    taskId: string,
    enabled: boolean,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db
          .update(tasks)
          .set({ autoTerms: enabled, updatedAt: new Date() })
          .where(eq(tasks.id, taskId))
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /**
   * タスクを消す。所属していた会話は消さず、未所属に戻す（外部キーの ON DELETE SET NULL）。
   * Wiki は環境のものなので残る。
   */
  deleteTask: (
    taskId: string,
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() => db.delete(tasks).where(eq(tasks.id, taskId)).returning().get()),
      Result.andThen((row) => requireTask(row, taskId)),
    ),

  /**
   * 説明・進捗・完了期限・優先度のうち、指定した項目だけを更新する。
   * 進捗の最終更新日時と会話への記録は、状態・進捗メモの更新に限る。
   */
  updateProgress: (
    taskId: string,
    progress: {
      status?: TaskStatus;
      description?: string;
      progressNote?: string;
      dueDate?: string | null;
      /** 開始日時（#443）。完了期限と同じく、進捗の最終更新日時・会話への記録の対象にしない。 */
      startAt?: Date | null;
      priority?: TaskPriority | null;
    },
    /** 更新の出どころ（会話への記録に使う。#1243）。 */
    origin: TaskUpdateOrigin = { source: "task_screen" },
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const now = new Date();
            const updatesProgress =
              (progress.description === undefined &&
                progress.dueDate === undefined &&
                progress.startAt === undefined &&
                progress.priority === undefined) ||
              progress.status !== undefined ||
              progress.progressNote !== undefined;
            const before = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (before === undefined) return { before, after: undefined };
            const after = tx
              .update(tasks)
              .set({
                ...(progress.status === undefined
                  ? {}
                  : { status: progress.status, snoozeExpiry: null }),
                ...(progress.status !== undefined &&
                progress.status !== "on_hold"
                  ? { snoozedUntil: null, snoozeTarget: null }
                  : {}),
                ...(progress.description === undefined
                  ? {}
                  : { description: progress.description }),
                ...(progress.progressNote === undefined
                  ? {}
                  : { progressNote: progress.progressNote }),
                ...(progress.dueDate === undefined
                  ? {}
                  : { dueDate: progress.dueDate }),
                ...(progress.startAt === undefined
                  ? {}
                  : { startAt: progress.startAt }),
                ...(progress.priority === undefined
                  ? {}
                  : { priority: progress.priority }),
                fieldEdits: fieldEditsAfter(tx, before, progress, origin, now),
                ...(updatesProgress ? { progressUpdatedAt: now } : {}),
                updatedAt: now,
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
            return { before, after };
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen(({ before, after }) =>
        Result.pipe(
          requireTask(after, taskId),
          Result.inspect((saved) =>
            notifyProgressSaved(options.onProgressSaved, before, saved, origin),
          ),
        ),
      ),
    ),

  /** 予約を設定・変更する。null の場合は保留のまま予約だけを取り消す。 */
  setSnooze: (
    taskId: string,
    snooze: { until: Date; target: SnoozeTarget } | null,
    /** 変更の出どころ（会話への記録に使う。#1243）。会話のツールからは source: "chat"（#458）。 */
    origin: TaskUpdateOrigin = { source: "task_screen" },
  ): Result.Result<TaskRow, TaskNotFoundError | DatabaseError> =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const before = tx
              .select()
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (
              before === undefined ||
              (snooze === null && before.snoozedUntil === null)
            ) {
              return { before, after: before };
            }
            const now = new Date();
            const after = tx
              .update(tasks)
              .set({
                snoozedUntil: snooze?.until ?? null,
                snoozeTarget: snooze?.target ?? null,
                ...(snooze === null
                  ? {}
                  : {
                      status: "on_hold" as const,
                      snoozeExpiry: null,
                      fieldEdits: fieldEditsAfter(
                        tx,
                        before,
                        { status: "on_hold" },
                        origin,
                        now,
                        {
                          forceStatus:
                            origin.source === "chat" &&
                            origin.chatId !== undefined,
                        },
                      ),
                    }),
                ...(snooze !== null && before.status !== "on_hold"
                  ? { progressUpdatedAt: now }
                  : {}),
                updatedAt: now,
              })
              .where(eq(tasks.id, taskId))
              .returning()
              .get();
            return { before, after };
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen(({ before, after }) =>
        Result.pipe(
          requireTask(after, taskId),
          Result.inspect((saved) => {
            if (before?.status !== saved.status) {
              notifyProgressSaved(
                options.onProgressSaved,
                before,
                saved,
                origin,
              );
            }
          }),
        ),
      ),
    ),

  /** 最新の予約が期限を迎えた保留中のタスクだけを、一度に更新する。 */
  applyExpiredSnoozes: (now: Date): Result.Result<TaskRow[], DatabaseError> =>
    Result.pipe(
      run(() =>
        db
          .update(tasks)
          .set({
            status: sql`${tasks.snoozeTarget}`,
            snoozeExpiry: sql`json_object('from', ${tasks.status}, 'to', ${tasks.snoozeTarget}, 'expiredAt', ${now.getTime()})`,
            snoozedUntil: null,
            snoozeTarget: null,
            progressUpdatedAt: now,
            updatedAt: now,
          })
          .where(
            and(
              eq(tasks.status, "on_hold"),
              lte(tasks.snoozedUntil, now),
              isNotNull(tasks.snoozeTarget),
            ),
          )
          .returning()
          .all(),
      ),
      Result.inspect((saved) => {
        for (const after of saved) {
          notifyProgressSaved(
            options.onProgressSaved,
            { ...after, status: "on_hold" },
            after,
            { source: "snooze" },
          );
        }
      }),
    ),

  /** 表示していた満了だけを確認済みにする。再スヌーズ後の満了を消さない。 */
  acknowledgeSnoozeExpiry: (
    taskId: string,
    expiredAt: number,
  ): Result.Result<void, DatabaseError> =>
    run(() => {
      db.update(tasks)
        .set({ snoozeExpiry: null })
        .where(
          and(
            eq(tasks.id, taskId),
            sql`json_extract(${tasks.snoozeExpiry}, '$.expiredAt') = ${expiredAt}`,
          ),
        )
        .run();
    }),

  /** タスクの関連リンク（登録した順）。 */
  listLinks: (taskId: string): Result.Result<TaskLinkRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(taskLinks)
        .where(eq(taskLinks.taskId, taskId))
        .orderBy(asc(taskLinks.createdAt))
        .all(),
    ),

  createLink: (input: {
    taskId: string;
    url: string;
    label: string | null;
    description?: string | null | undefined;
  }): Result.Result<TaskLinkRow, DatabaseError> =>
    writeLink(db, (tx) => {
      const now = new Date();
      return tx
        .insert(taskLinks)
        .values({
          id: crypto.randomUUID(),
          taskId: input.taskId,
          url: input.url,
          label: input.label,
          description: input.description ?? null,
          createdAt: now,
          updatedAt: now,
        })
        .returning()
        .get();
    }),

  updateLink: (
    linkId: string,
    input: {
      url: string;
      label: string | null;
      description?: string | null | undefined;
    },
  ): Result.Result<TaskLinkRow, TaskLinkNotFoundError | DatabaseError> =>
    Result.pipe(
      writeLink(db, (tx) =>
        tx
          .update(taskLinks)
          .set({ ...input, updatedAt: new Date() })
          .where(eq(taskLinks.id, linkId))
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireLink(row, linkId)),
    ),

  setLinkPinned: (
    linkId: string,
    pinned: boolean,
  ): Result.Result<TaskLinkRow, TaskLinkNotFoundError | DatabaseError> =>
    Result.pipe(
      writeLink(db, (tx) => {
        const otherLinks = alias(taskLinks, "other_links");
        const nextPin = tx
          .select({ order: sql`coalesce(${max(otherLinks.pinOrder)}, 0) + 1` })
          .from(otherLinks)
          .where(eq(otherLinks.taskId, taskLinks.taskId));
        return tx
          .update(taskLinks)
          .set({
            pinOrder: pinned
              ? sql`coalesce(${taskLinks.pinOrder}, (${nextPin}))`
              : null,
          })
          .where(eq(taskLinks.id, linkId))
          .returning()
          .get();
      }),
      Result.andThen((row) => requireLink(row, linkId)),
    ),

  /**
   * 表示名が空のリンクに、生成した表示名を付ける（#400）。URL が変わった・表示名が付いた
   * （利用者が入力した）リンクは変えない。変えなかったら undefined。
   */
  setLinkLabelIfUnlabeled: (
    linkId: string,
    url: string,
    label: string,
  ): Result.Result<TaskLinkRow | undefined, DatabaseError> =>
    writeLink(db, (tx) =>
      tx
        .update(taskLinks)
        .set({ label, updatedAt: new Date() })
        .where(
          and(
            eq(taskLinks.id, linkId),
            eq(taskLinks.url, url),
            isNull(taskLinks.label),
          ),
        )
        .returning()
        .get(),
    ),

  deleteLink: (
    linkId: string,
  ): Result.Result<TaskLinkRow, TaskLinkNotFoundError | DatabaseError> =>
    Result.pipe(
      writeLink(db, (tx) =>
        tx.delete(taskLinks).where(eq(taskLinks.id, linkId)).returning().get(),
      ),
      Result.andThen((row) => requireLink(row, linkId)),
    ),

  /** タスクのチェック項目（並び順。#501）。 */
  listChecklistItems: (
    taskId: string,
  ): Result.Result<TaskChecklistItemRow[], DatabaseError> =>
    run(() =>
      db
        .select()
        .from(taskChecklistItems)
        .where(eq(taskChecklistItems.taskId, taskId))
        .orderBy(
          asc(taskChecklistItems.position),
          asc(taskChecklistItems.createdAt),
        )
        .all(),
    ),

  /** チェック項目のあるタスクごとの進み具合（一覧の「2/3」。#501）。 */
  listChecklistProgress: (): Result.Result<
    Map<string, ChecklistProgress>,
    DatabaseError
  > =>
    run(() => {
      const rows = db
        .select({
          taskId: taskChecklistItems.taskId,
          total: count(),
          done: sql<number>`sum(case when ${taskChecklistItems.done} then 1 else 0 end)`,
          updatedAt: max(taskChecklistItems.updatedAt),
        })
        .from(taskChecklistItems)
        .groupBy(taskChecklistItems.taskId)
        .all();
      return new Map(
        rows.map((row) => [
          row.taskId,
          {
            done: Number(row.done ?? 0),
            total: row.total,
            updatedAt: row.updatedAt ?? null,
          },
        ]),
      );
    }),

  /** チェック項目を末尾に足す（#501）。本文は呼び出し側で検証する。 */
  addChecklistItems: (
    taskId: string,
    bodies: readonly string[],
  ): Result.Result<
    TaskChecklistItemRow[],
    TaskNotFoundError | ChecklistFullError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const task = tx
              .select({ id: tasks.id })
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get();
            if (task === undefined) return undefined;
            const last = tx
              .select({
                position: max(taskChecklistItems.position),
                total: count(),
              })
              .from(taskChecklistItems)
              .where(eq(taskChecklistItems.taskId, taskId))
              .get();
            if ((last?.total ?? 0) + bodies.length > MAX_CHECKLIST_ITEMS) {
              return "full" as const;
            }
            const start = (last?.position ?? -1) + 1;
            const now = new Date();
            return bodies.map((body, index) =>
              tx
                .insert(taskChecklistItems)
                .values({
                  id: crypto.randomUUID(),
                  taskId,
                  body,
                  position: start + index,
                  createdAt: now,
                  updatedAt: now,
                })
                .returning()
                .get(),
            );
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((rows) =>
        rows === undefined
          ? Result.fail(new TaskNotFoundError({ taskId }))
          : rows === "full"
            ? Result.fail(new ChecklistFullError())
            : Result.succeed(rows),
      ),
    ),

  /** 本文・完了を変える（指定した項目だけ。#501）。完了にしたら完了日時を記録し、外したら消す。 */
  updateChecklistItem: (
    itemId: string,
    input: { body?: string | undefined; done?: boolean | undefined },
  ): Result.Result<
    TaskChecklistItemRow,
    ChecklistItemNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const before = tx
              .select()
              .from(taskChecklistItems)
              .where(eq(taskChecklistItems.id, itemId))
              .get();
            if (before === undefined) return undefined;
            const now = new Date();
            const doneChanged =
              input.done !== undefined && input.done !== before.done;
            const bodyChanged =
              input.body !== undefined && input.body !== before.body;
            if (!doneChanged && !bodyChanged) return before;
            return tx
              .update(taskChecklistItems)
              .set({
                ...(bodyChanged ? { body: input.body } : {}),
                ...(doneChanged
                  ? { done: input.done, completedAt: input.done ? now : null }
                  : {}),
                updatedAt: now,
              })
              .where(eq(taskChecklistItems.id, itemId))
              .returning()
              .get();
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((row) => requireChecklistItem(row, itemId)),
    ),

  deleteChecklistItem: (
    itemId: string,
  ): Result.Result<
    TaskChecklistItemRow,
    ChecklistItemNotFoundError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db
          .delete(taskChecklistItems)
          .where(eq(taskChecklistItems.id, itemId))
          .returning()
          .get(),
      ),
      Result.andThen((row) => requireChecklistItem(row, itemId)),
    ),

  /**
   * チェック項目を並べ替える（#501）。itemIds はタスクのすべての項目を新しい順に並べたもの。
   * 一致しなければ（ほかの画面・Claude が足した・消した）何も変えない。
   */
  reorderChecklistItems: (
    taskId: string,
    itemIds: readonly string[],
  ): Result.Result<
    TaskChecklistItemRow[],
    ChecklistOrderMismatchError | DatabaseError
  > =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const current = tx
              .select({ id: taskChecklistItems.id })
              .from(taskChecklistItems)
              .where(eq(taskChecklistItems.taskId, taskId))
              .all();
            const ids = new Set(current.map((row) => row.id));
            if (
              new Set(itemIds).size !== itemIds.length ||
              itemIds.length !== ids.size ||
              itemIds.some((id) => !ids.has(id))
            ) {
              return undefined;
            }
            const now = new Date();
            itemIds.forEach((id, position) => {
              tx.update(taskChecklistItems)
                .set({ position, updatedAt: now })
                .where(eq(taskChecklistItems.id, id))
                .run();
            });
            return tx
              .select()
              .from(taskChecklistItems)
              .where(eq(taskChecklistItems.taskId, taskId))
              .orderBy(asc(taskChecklistItems.position))
              .all();
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((rows) =>
        rows === undefined
          ? Result.fail(new ChecklistOrderMismatchError())
          : Result.succeed(rows),
      ),
    ),
});

export type TaskRepository = ReturnType<typeof createTaskRepository>;
