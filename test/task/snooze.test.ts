import { expect, test } from "bun:test";
import { toOffsetIso } from "../../src/task/snooze.ts";

test("この PC のタイムゾーンのオフセット付き ISO 8601 にし、同じ時点を表す（#458）", () => {
  const date = new Date("2026-12-11T03:00:00Z");
  const text = toOffsetIso(date);
  expect(text).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  expect(new Date(text).getTime()).toBe(date.getTime());
});
