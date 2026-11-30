import { Result } from "@praha/byethrow";
import type { TaskRepository } from "../db/task-repository.ts";

export const SNOOZE_TARGETS = [
  "not_started",
  "in_progress",
  "needs_review",
  "done",
] as const;

export type SnoozeTarget = (typeof SNOOZE_TARGETS)[number];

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
