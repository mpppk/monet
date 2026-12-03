import { Result } from "@praha/byethrow";
import type { TaskRepository } from "../db/task-repository.ts";

export const SNOOZE_TARGETS = [
  "not_started",
  "in_progress",
  "needs_review",
  "done",
] as const;

export type SnoozeTarget = (typeof SNOOZE_TARGETS)[number];

const pad = (value: number) => String(value).padStart(2, "0");

/**
 * 日時を、この PC のタイムゾーンのオフセット付き ISO 8601 にする（例: 2026-12-11T12:00:00+09:00。#458）。
 * 会話のツールで、Claude にタイムゾーンの分かる形で日時を伝える。
 */
export const toOffsetIso = (date: Date): string => {
  const offset = -date.getTimezoneOffset();
  const local = new Date(date.getTime() + offset * 60_000)
    .toISOString()
    .slice(0, 19);
  const abs = Math.abs(offset);
  return `${local}${offset >= 0 ? "+" : "-"}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
};

/** 起動時に期限を過ぎた予約を適用し、以後は期限を定期的に確認する。 */
export const startSnoozeExpiry = (
  tasks: Pick<TaskRepository, "applyExpiredSnoozes">,
) => {
  const tick = () => {
    const result = tasks.applyExpiredSnoozes(new Date());
    if (Result.isFailure(result)) {
      console.warn(
        "期限を過ぎたスヌーズを適用できませんでした:",
        result.error.message,
      );
    }
  };
  tick();
  setInterval(tick, 1000).unref();
};
