import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { openDatabase } from "../../src/db/index.ts";
import {
  createTagRepository,
  DuplicateTagTitleError,
  TagNotFoundError,
  type TagRepository,
} from "../../src/db/tag-repository.ts";
import {
  createTaskRepository,
  TaskNotFoundError,
  type TaskRepository,
} from "../../src/db/task-repository.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
const failure = (result: Result.Result<unknown, unknown>) =>
  Result.isFailure(result) ? result.error : undefined;

let tags: TagRepository;
let tasks: TaskRepository;

beforeEach(() => {
  const { db } = unwrap(openDatabase(":memory:"));
  tags = createTagRepository(db);
  tasks = createTaskRepository(db);
});

describe("タグ（#361）", () => {
  test("作成・一覧（タイトル順）・編集。タイトルは重複させない", () => {
    const bug = unwrap(tags.createTag({ title: "バグ修正" }));
    const research = unwrap(
      tags.createTag({
        title: "調査",
        description: "原因や方式を調べるタスク",
      }),
    );
    expect(bug.description).toBe("");
    expect(unwrap(tags.listTags()).map((t) => t.title)).toEqual([
      "バグ修正",
      "調査",
    ]);
    expect(failure(tags.createTag({ title: "調査" }))).toBeInstanceOf(
      DuplicateTagTitleError,
    );
    expect(
      unwrap(tags.updateTag(research.id, { description: "調べる" }))
        .description,
    ).toBe("調べる");
    // 同じタイトルのまま保存できる。ほかのタグのタイトルにはできない
    expect(unwrap(tags.updateTag(research.id, { title: "調査" })).title).toBe(
      "調査",
    );
    expect(
      failure(tags.updateTag(research.id, { title: "バグ修正" })),
    ).toBeInstanceOf(DuplicateTagTitleError);
    expect(failure(tags.updateTag("missing", { title: "x" }))).toBeInstanceOf(
      TagNotFoundError,
    );
  });

  test("タスクのタグを置き換える。残したタグの出どころは保ち、消したタグはタスクから外れる", () => {
    const task = unwrap(tasks.createTask({ name: "認可" }));
    const other = unwrap(tasks.createTask({ name: "家計簿" }));
    const a = unwrap(tags.createTag({ title: "調査" }));
    const b = unwrap(tags.createTag({ title: "ドキュメント" }));
    const c = unwrap(tags.createTag({ title: "バグ修正" }));

    expect(
      unwrap(tags.addTaskTags(task.id, [a.id, "unknown"], "auto")),
    ).toEqual([a.id]);
    expect(unwrap(tags.setTaskTags(task.id, [a.id, b.id]))).toEqual([
      { id: b.id, title: "ドキュメント", origin: "user" },
      { id: a.id, title: "調査", origin: "auto" },
    ]);
    // すでに付いているタグを自動で足しても、出どころは変えない
    expect(unwrap(tags.addTaskTags(task.id, [b.id, c.id], "auto"))).toEqual([
      c.id,
    ]);
    unwrap(tags.setTaskTags(other.id, [b.id]));
    const all = unwrap(tags.listTaskTags());
    expect(all.get(task.id)?.map((t) => [t.title, t.origin])).toEqual([
      ["ドキュメント", "user"],
      ["バグ修正", "auto"],
      ["調査", "auto"],
    ]);
    expect(all.get(other.id)?.map((t) => t.title)).toEqual(["ドキュメント"]);

    unwrap(tags.deleteTag(b.id));
    expect(unwrap(tags.tagsOfTask(task.id)).map((t) => t.title)).toEqual([
      "バグ修正",
      "調査",
    ]);
    expect(unwrap(tags.tagsOfTask(other.id))).toEqual([]);
    expect(failure(tags.deleteTag(b.id))).toBeInstanceOf(TagNotFoundError);
    // 外す
    expect(unwrap(tags.setTaskTags(task.id, []))).toEqual([]);
  });

  test("知らないタグ・タスクなら置き換えずに失敗する。タスクを消すと割り当ても消える", () => {
    const task = unwrap(tasks.createTask({ name: "認可" }));
    const a = unwrap(tags.createTag({ title: "調査" }));
    unwrap(tags.setTaskTags(task.id, [a.id]));
    expect(failure(tags.setTaskTags(task.id, ["missing"]))).toBeInstanceOf(
      TagNotFoundError,
    );
    expect(unwrap(tags.tagsOfTask(task.id)).map((t) => t.id)).toEqual([a.id]);
    expect(failure(tags.setTaskTags("missing", [a.id]))).toBeInstanceOf(
      TaskNotFoundError,
    );
    unwrap(tasks.deleteTask(task.id));
    expect(unwrap(tags.listTaskTags()).size).toBe(0);
  });
});
