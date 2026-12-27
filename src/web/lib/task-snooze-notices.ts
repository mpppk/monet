import { useLayoutEffect, useRef, useState } from "react";
import type { SnoozeExpiry } from "../../db/schema.ts";
import type { TaskDto } from "../../router.ts";
import { type FilterGroup, sameFilter } from "./thread-filter.ts";

const STORAGE_KEY = "monet.taskSnoozeNotices";

type Decision = { expiredAt: number; awaiting: boolean };

const loadDecisions = (): Map<string, Decision> => {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "[]",
    );
    if (Array.isArray(stored)) {
      return new Map(
        stored.flatMap((row) => {
          if (!Array.isArray(row)) return [];
          const [id, expiredAt, awaiting] = row;
          return typeof id === "string" &&
            typeof expiredAt === "number" &&
            typeof awaiting === "boolean"
            ? [[id, { expiredAt, awaiting }] as const]
            : [];
        }),
      );
    }
  } catch {
    // 読めない場合は、サーバーの満了記録から判定する。
  }
  return new Map();
};

/** 満了ごとに一度だけ、表示の判定を行う。判定は同じブラウザで再読み込みしても保持する。 */
export const useTaskSnoozeNotices = (
  tasks: readonly TaskDto[],
  ready: boolean,
  filter: FilterGroup | undefined,
  wasRevealed: (
    task: TaskDto,
    expiry: SnoozeExpiry,
    filter: FilterGroup,
  ) => boolean,
): ReadonlySet<string> => {
  const [decisions, setDecisions] = useState(loadDecisions);
  // 起動時に選ばれていた絞り込みは、画面を閉じていた間の満了にも使う。
  const filters = useRef<{ since: number; filter: FilterGroup }[]>([]);

  useLayoutEffect(() => {
    if (!filter) return;
    const history = filters.current;
    const last = history.at(-1);
    if (!last) history.push({ since: -Infinity, filter });
    else if (!sameFilter(last.filter, filter)) {
      history.push({ since: Date.now(), filter });
    }
    if (!ready) return;

    const next = new Map<string, Decision>();
    let changed = false;
    for (const task of tasks) {
      const expiry = task.snoozeExpiry;
      if (expiry === undefined) continue;
      const previous = decisions.get(task.id);
      if (previous?.expiredAt === expiry.expiredAt) {
        next.set(task.id, previous);
        continue;
      }
      // 満了からポーリングまでに絞り込みが切り替わった場合も、満了時の条件で前後を比べる。
      const atExpiry =
        history.findLast(({ since }) => since <= expiry.expiredAt)?.filter ??
        filter;
      next.set(task.id, {
        expiredAt: expiry.expiredAt,
        awaiting: wasRevealed(task, expiry, atExpiry),
      });
      changed = true;
    }
    if (!changed && decisions.size === next.size) return;
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(
          [...next].map(([id, { expiredAt, awaiting }]) => [
            id,
            expiredAt,
            awaiting,
          ]),
        ),
      );
    } catch {
      // 保存できなくても、開いている間は判定を保持する。
    }
    setDecisions(next);
  }, [decisions, filter, ready, tasks, wasRevealed]);

  return new Set(
    tasks.flatMap((task) => {
      const decision = decisions.get(task.id);
      return decision?.awaiting === true &&
        decision.expiredAt === task.snoozeExpiry?.expiredAt
        ? [task.id]
        : [];
    }),
  );
};
