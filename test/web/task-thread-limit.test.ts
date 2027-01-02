import { describe, expect, test } from "bun:test";
import {
  limitThreads,
  TASK_THREADS_STEP,
} from "../../src/web/lib/task-thread-limit.ts";

const items = (count: number) => Array.from({ length: count }, (_, i) => i + 1);
const none = () => false;

describe("limitThreads", () => {
  test.each([
    [0, [0]],
    [5, [5]],
    [6, [5, 6]],
    [12, [5, 10, 12]],
  ])("%d 件は 5 件ずつ増やして全件を出す", (count, expected) => {
    const all = items(count);
    expected.forEach((length, index) => {
      const limit = TASK_THREADS_STEP * (index + 1);
      expect(limitThreads(all, limit, none)).toEqual(all.slice(0, length));
    });
  });

  test("範囲外の開いているスレッドは、件数と並び順を保って出す", () => {
    const isOpen = (item: number) => item === 9 || item === 12;
    expect(limitThreads(items(12), 5, isOpen)).toEqual([1, 2, 3, 9, 12]);
    expect(limitThreads(items(12), 10, isOpen)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 12,
    ]);
    expect(limitThreads(items(12), 15, isOpen)).toEqual(items(12));
  });

  test("範囲内のスレッドを開いても表示は変わらない", () => {
    expect(limitThreads(items(6), 5, (item) => item === 3)).toEqual(items(5));
  });
});
