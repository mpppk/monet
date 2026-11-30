/**
 * タグ（#361）。タグの作成・編集・削除と、タスクへの割り当て。
 * タグは環境をまたいで共有する（monet 全体で 1 つの一覧）。タイトルは重複させない。
 */
import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { and, asc, eq, inArray } from "drizzle-orm";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  type TagOrigin,
  type TagRow,
  tags,
  tasks,
  taskTags,
} from "./schema.ts";
import { TaskNotFoundError } from "./task-repository.ts";

export class TagNotFoundError extends ErrorFactory({
  name: "TagNotFoundError",
  message: (fields) => `Tag not found: ${fields.tagId}`,
  fields: ErrorFactory.fields<{ tagId: string }>(),
}) {}

/** 同じタイトルのタグがすでにある。 */
export class DuplicateTagTitleError extends ErrorFactory({
  name: "DuplicateTagTitleError",
  message: (fields) => `「${fields.title}」というタグはすでにあります。`,
  fields: ErrorFactory.fields<{ title: string }>(),
}) {}

/** タスクに割り当てたタグ（表示用）。 */
export type TaskTag = { id: string; title: string; origin: TagOrigin };

const run = <T>(fn: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: fn, catch: (cause) => new DatabaseError({ cause }) });

export const createTagRepository = (db: Db) => {
  const findByTitle = (title: string, exceptId?: string) =>
    db
      .select({ id: tags.id })
      .from(tags)
      .where(eq(tags.title, title))
      .all()
      .find((row) => row.id !== exceptId);

  const requireTask = (taskId: string) =>
    db.select({ id: tasks.id }).from(tasks).where(eq(tasks.id, taskId)).get();

  return {
    /** タグの一覧（タイトル順）。 */
    listTags: (): Result.Result<TagRow[], DatabaseError> =>
      run(() => db.select().from(tags).orderBy(asc(tags.title)).all()),

    createTag: (input: {
      title: string;
      description?: string;
    }): Result.Result<TagRow, DuplicateTagTitleError | DatabaseError> =>
      Result.pipe(
        run(() => findByTitle(input.title)),
        Result.andThen((existing) =>
          existing === undefined
            ? run(() =>
                db
                  .insert(tags)
                  .values({
                    id: crypto.randomUUID(),
                    title: input.title,
                    description: input.description ?? "",
                  })
                  .returning()
                  .get(),
              )
            : Result.fail(new DuplicateTagTitleError({ title: input.title })),
        ),
      ),

    updateTag: (
      tagId: string,
      input: { title?: string; description?: string },
    ): Result.Result<
      TagRow,
      TagNotFoundError | DuplicateTagTitleError | DatabaseError
    > =>
      Result.pipe(
        run(() =>
          input.title === undefined
            ? undefined
            : findByTitle(input.title, tagId),
        ),
        Result.andThen((existing) =>
          existing === undefined || input.title === undefined
            ? run(() =>
                db
                  .update(tags)
                  .set({
                    ...(input.title === undefined
                      ? {}
                      : { title: input.title }),
                    ...(input.description === undefined
                      ? {}
                      : { description: input.description }),
                    updatedAt: new Date(),
                  })
                  .where(eq(tags.id, tagId))
                  .returning()
                  .get(),
              )
            : Result.fail(new DuplicateTagTitleError({ title: input.title })),
        ),
        Result.andThen((row) =>
          row === undefined
            ? Result.fail(new TagNotFoundError({ tagId }))
            : Result.succeed(row),
        ),
      ),

    /** タグを消す。割り当ても一緒に消える（すべてのタスクから外れる）。 */
    deleteTag: (
      tagId: string,
    ): Result.Result<void, TagNotFoundError | DatabaseError> =>
      Result.pipe(
        run(() =>
          db
            .delete(tags)
            .where(eq(tags.id, tagId))
            .returning({ id: tags.id })
            .all(),
        ),
        Result.andThen((rows) =>
          rows.length === 0
            ? Result.fail(new TagNotFoundError({ tagId }))
            : Result.succeed(undefined),
        ),
      ),

    /** すべてのタスクのタグ（タスク ID → タグ。タイトル順）。一覧をまとめて読む。 */
    listTaskTags: (): Result.Result<Map<string, TaskTag[]>, DatabaseError> =>
      run(() => {
        const rows = db
          .select({
            taskId: taskTags.taskId,
            id: tags.id,
            title: tags.title,
            origin: taskTags.origin,
          })
          .from(taskTags)
          .innerJoin(tags, eq(tags.id, taskTags.tagId))
          .orderBy(asc(tags.title))
          .all();
        const byTask = new Map<string, TaskTag[]>();
        for (const { taskId, ...tag } of rows) {
          byTask.set(taskId, [...(byTask.get(taskId) ?? []), tag]);
        }
        return byTask;
      }),

    /** タスクのタグ（タイトル順）。 */
    tagsOfTask: (taskId: string): Result.Result<TaskTag[], DatabaseError> =>
      run(() =>
        db
          .select({ id: tags.id, title: tags.title, origin: taskTags.origin })
          .from(taskTags)
          .innerJoin(tags, eq(tags.id, taskTags.tagId))
          .where(eq(taskTags.taskId, taskId))
          .orderBy(asc(tags.title))
          .all(),
      ),

    /**
     * タスクのタグを置き換える。残したタグの出どころはそのまま、新しく付けたタグは origin にする。
     * 知らないタグ・タスクなら何も変えずに失敗する。
     */
    setTaskTags: (
      taskId: string,
      tagIds: readonly string[],
      origin: TagOrigin = "user",
    ): Result.Result<
      TaskTag[],
      TaskNotFoundError | TagNotFoundError | DatabaseError
    > =>
      Result.pipe(
        run(() => {
          if (requireTask(taskId) === undefined) {
            return new TaskNotFoundError({ taskId });
          }
          const ids = [...new Set(tagIds)];
          const known = new Set(
            ids.length === 0
              ? []
              : db
                  .select({ id: tags.id })
                  .from(tags)
                  .where(inArray(tags.id, ids))
                  .all()
                  .map((row) => row.id),
          );
          const missing = ids.find((id) => !known.has(id));
          if (missing !== undefined) {
            return new TagNotFoundError({ tagId: missing });
          }
          db.transaction((tx) => {
            const current = new Set(
              tx
                .select({ tagId: taskTags.tagId })
                .from(taskTags)
                .where(eq(taskTags.taskId, taskId))
                .all()
                .map((row) => row.tagId),
            );
            const removed = [...current].filter((id) => !known.has(id));
            if (removed.length > 0) {
              tx.delete(taskTags)
                .where(
                  and(
                    eq(taskTags.taskId, taskId),
                    inArray(taskTags.tagId, removed),
                  ),
                )
                .run();
            }
            const added = ids.filter((id) => !current.has(id));
            if (added.length > 0) {
              tx.insert(taskTags)
                .values(added.map((tagId) => ({ taskId, tagId, origin })))
                .run();
            }
          });
          return undefined;
        }),
        Result.andThen((error) =>
          error === undefined ? Result.succeed(undefined) : Result.fail(error),
        ),
        Result.andThen(() =>
          run(() =>
            db
              .select({
                id: tags.id,
                title: tags.title,
                origin: taskTags.origin,
              })
              .from(taskTags)
              .innerJoin(tags, eq(tags.id, taskTags.tagId))
              .where(eq(taskTags.taskId, taskId))
              .orderBy(asc(tags.title))
              .all(),
          ),
        ),
      ),

    /**
     * タスクにタグを足す（自動割り当て）。すでに付いているタグはそのまま（出どころも変えない）。
     * 知らないタグは無視する。足したタグの ID を返す。
     */
    addTaskTags: (
      taskId: string,
      tagIds: readonly string[],
      origin: TagOrigin,
    ): Result.Result<string[], DatabaseError> =>
      run(() => {
        if (requireTask(taskId) === undefined || tagIds.length === 0) return [];
        const known = new Set(
          db
            .select({ id: tags.id })
            .from(tags)
            .where(inArray(tags.id, [...new Set(tagIds)]))
            .all()
            .map((row) => row.id),
        );
        const added = [...known];
        if (added.length === 0) return [];
        return db
          .insert(taskTags)
          .values(added.map((tagId) => ({ taskId, tagId, origin })))
          .onConflictDoNothing()
          .returning({ tagId: taskTags.tagId })
          .all()
          .map((row) => row.tagId);
      }),
  };
};

export type TagRepository = ReturnType<typeof createTagRepository>;
