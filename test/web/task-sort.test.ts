import { describe, expect, test } from "bun:test";
import { sortsByStartAt, sortTasks } from "../../src/web/lib/task-sort.ts";

const task = (name: string, startAt: Date | null) => ({
  name,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  dueDate: null,
  priority: null,
  startAt,
});

describe("開始日時の並び順（#443）", () => {
  const tasks = [
    task("なし1", null),
    task("15時", new Date(2026, 11, 11, 15)),
    task("9時", new Date(2026, 11, 11, 9)),
    task("なし2", null),
    task("翌日", new Date(2026, 11, 12, 8)),
  ];

  test("早い順・遅い順。開始日時の無いタスクはどちらでも後ろに、元の順で並べる", () => {
    expect(sortTasks(tasks, "start_earliest").map((item) => item.name)).toEqual(
      ["9時", "15時", "翌日", "なし1", "なし2"],
    );
    expect(sortTasks(tasks, "start_latest").map((item) => item.name)).toEqual([
      "翌日",
      "15時",
      "9時",
      "なし1",
      "なし2",
    ]);
  });

  test("開始日時の順のときだけ、開始時刻を出す", () => {
    expect(sortsByStartAt("start_earliest")).toBe(true);
    expect(sortsByStartAt("start_latest")).toBe(true);
    expect(sortsByStartAt("due_nearest")).toBe(false);
    expect(sortsByStartAt("default")).toBe(false);
  });
});
