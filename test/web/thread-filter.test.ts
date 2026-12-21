import { describe, expect, test } from "bun:test";
import {
  applySavedFilter,
  describeFilter,
  emptyFilter,
  type FilterGroup,
  type FilterSubject,
  fromLegacyStatuses,
  hasInvalidRule,
  isActiveRule,
  isDefaultFilterState,
  isEmptyFilter,
  isUnsavedFilterState,
  matchesFilter,
  nextRetainedGroupIds,
  nextWithinHoursExpiry,
  parseFilterState,
  parseLegacyGrouping,
  parseWithinHours,
  sameFilter,
  sameFilterState,
  sanitizeFilterGroup,
  showsTaskWithoutThreads,
  showsThread,
  threadStateOf,
  updateIn,
} from "../../src/web/lib/thread-filter.ts";

const rule = (
  field: FilterGroup["rules"][number] extends infer R
    ? R extends { field: infer F }
      ? F
      : never
    : never,
  value: string,
  operator: "=" | "!=" = "=",
) => ({ id: crypto.randomUUID(), field, operator, value });

const subject = (overrides: Partial<FilterSubject> = {}): FilterSubject => ({
  origin: "task",
  environmentId: "dev",
  taskStatus: "in_progress",
  threadState: "read",
  archived: false,
  ...overrides,
});

/** 環境 = 開発 AND（回答生成中 OR 回答完了・未読） */
const devActive: FilterGroup = {
  id: "root",
  combinator: "and",
  rules: [
    rule("environment", "dev"),
    {
      id: "g",
      combinator: "or",
      rules: [rule("threadState", "running"), rule("threadState", "unread")],
    },
  ],
};
const environments = [{ id: "dev", name: "開発" }];

describe("絞り込みの条件（#256）", () => {
  test("AND と OR のグループを組み合わせて当てはめる", () => {
    expect(matchesFilter(devActive, subject({ threadState: "running" }))).toBe(
      true,
    );
    expect(matchesFilter(devActive, subject({ threadState: "unread" }))).toBe(
      true,
    );
    expect(matchesFilter(devActive, subject({ threadState: "read" }))).toBe(
      false,
    );
    expect(
      matchesFilter(
        devActive,
        subject({ environmentId: null, threadState: "running" }),
      ),
    ).toBe(false);
    expect(
      matchesFilter(
        { id: "r", combinator: "and", rules: [rule("environment", "none")] },
        subject({ environmentId: null }),
      ),
    ).toBe(true);
    expect(
      matchesFilter(
        {
          id: "r",
          combinator: "and",
          rules: [rule("threadState", "read", "!=")],
        },
        subject({ threadState: "unread" }),
      ),
    ).toBe(true);
  });

  test("空の条件・空のグループは条件なし", () => {
    const empty: FilterGroup = {
      id: "r",
      combinator: "and",
      rules: [{ id: "g", combinator: "or", rules: [] }],
    };
    expect(matchesFilter(empty, subject())).toBe(true);
    expect(describeFilter(empty, environments)).toBe("条件なし");
  });

  test("アーカイブの条件が無ければアーカイブしたスレッドを出さず、あれば式だけで決める", () => {
    expect(
      showsThread(
        devActive,
        subject({ threadState: "running", archived: true }),
      ),
    ).toBe(false);
    const archived: FilterGroup = {
      id: "r",
      combinator: "and",
      rules: [rule("archived", "archived")],
    };
    expect(showsThread(archived, subject({ archived: true }))).toBe(true);
    expect(showsThread(archived, subject({ archived: false }))).toBe(false);
  });

  test("環境・進捗だけの絞り込みでは、スレッドの無いタスクも条件で出す", () => {
    const byStatus = fromLegacyStatuses(["in_progress", "on_hold"]);
    expect(
      showsTaskWithoutThreads(byStatus, {
        environmentId: "x",
        taskStatus: "on_hold",
      }),
    ).toBe(true);
    expect(
      showsTaskWithoutThreads(byStatus, {
        environmentId: "x",
        taskStatus: "done",
      }),
    ).toBe(false);
    expect(
      showsTaskWithoutThreads(devActive, {
        environmentId: "dev",
        taskStatus: "done",
      }),
    ).toBe(false);
  });

  test("スレッドの条件があっても、スレッドの無いタスクは式で評価し、スレッドの条件は当てはまらないとみなす（#482）", () => {
    const task = (taskStatus: "in_progress" | "done" | "not_started") => ({
      environmentId: "dev",
      taskStatus,
    });
    // 保存済みフィルタ「TODO」
    const todo: FilterGroup = {
      id: "todo",
      combinator: "or",
      rules: [
        rule("taskStatus", "not_started"),
        rule("taskStatus", "in_progress"),
        rule("taskStatus", "needs_review"),
        rule("threadState", "unread"),
        rule("threadState", "running"),
      ],
    };
    expect(showsTaskWithoutThreads(todo, task("in_progress"))).toBe(true);
    expect(showsTaskWithoutThreads(todo, task("done"))).toBe(false);
    // 進行中 かつ 回答完了・未読: スレッドが無いので出ない
    const both: FilterGroup = {
      id: "both",
      combinator: "and",
      rules: [rule("taskStatus", "in_progress"), rule("threadState", "unread")],
    };
    expect(showsTaskWithoutThreads(both, task("in_progress"))).toBe(false);
    // ≠ でも当てはまらない
    const notUnread: FilterGroup = {
      id: "not-unread",
      combinator: "and",
      rules: [rule("threadState", "unread", "!=")],
    };
    expect(showsTaskWithoutThreads(notUnread, task("in_progress"))).toBe(false);
    for (const value of ["archived", "active"]) {
      for (const operator of ["=", "!="] as const) {
        expect(
          showsTaskWithoutThreads(
            {
              id: "archive",
              combinator: "and",
              rules: [rule("archived", value, operator)],
            },
            task("in_progress"),
          ),
        ).toBe(false);
      }
    }
    // 入れ子: 環境 = 開発 かつ（進行中 または 未読）
    const nested: FilterGroup = {
      id: "nested",
      combinator: "and",
      rules: [
        rule("environment", "dev"),
        {
          id: "inner",
          combinator: "or",
          rules: [
            rule("taskStatus", "in_progress"),
            rule("threadState", "unread"),
          ],
        },
      ],
    };
    expect(showsTaskWithoutThreads(nested, task("in_progress"))).toBe(true);
    expect(showsTaskWithoutThreads(nested, task("not_started"))).toBe(false);
    expect(showsTaskWithoutThreads(devActive, task("in_progress"))).toBe(false);
    // スレッドのある対象（スレッドの行）は、今までどおりスレッドの値で比べる
    expect(matchesFilter(notUnread, subject({ threadState: "read" }))).toBe(
      true,
    );
  });

  test("スレッドの状態は生成中を優先し、正常に終わった回答の未読・既読で決める", () => {
    const unread = new Set(["b"]);
    expect(
      threadStateOf(
        [
          { id: "a", status: "idle", hasSession: true },
          { id: "b", status: "awaiting_approval", hasSession: true },
        ],
        unread,
      ),
    ).toBe("running");
    expect(
      threadStateOf(
        [
          { id: "a", status: "idle", hasSession: true },
          { id: "b", status: "idle", hasSession: true },
        ],
        unread,
      ),
    ).toBe("unread");
    expect(
      threadStateOf([{ id: "a", status: "idle", hasSession: true }], unread),
    ).toBe("read");
    expect(
      threadStateOf([{ id: "a", status: "error", hasSession: true }], unread),
    ).toBeNull();
    expect(
      threadStateOf([{ id: "a", status: "idle", hasSession: false }], unread),
    ).toBeNull();
  });

  test("条件を読める文にする", () => {
    expect(describeFilter(devActive, environments)).toBe(
      "環境 = 開発 かつ （スレッドの状態 = 回答生成中 または スレッドの状態 = 回答完了・未読）",
    );
  });

  test("以前の進捗の複数選択を、そのどれかに当てはまる条件として引き継ぐ", () => {
    const state = parseFilterState(null, JSON.stringify(["on_hold", "done"]));
    expect(state.saved).toEqual([]);
    expect(
      sameFilter(state.current, fromLegacyStatuses(["on_hold", "done"])),
    ).toBe(true);
    expect(matchesFilter(state.current, subject({ taskStatus: "done" }))).toBe(
      true,
    );
    // 新しい形で保存していれば、そちらを使う
    const saved = { id: "s", name: "開発", filter: devActive };
    const restored = parseFilterState(
      JSON.stringify({ current: devActive, appliedId: "s", saved: [saved] }),
      JSON.stringify(["done"]),
    );
    expect(restored.appliedId).toBe("s");
    expect(restored.sort).toBe("default");
    expect(restored.saved[0]?.sort).toBe("default");
    expect(sameFilter(restored.current, devActive)).toBe(true);
    expect(parseFilterState("{broken", null).current.rules).toEqual([]);
  });

  test("適用中・保存済みの並び順を復元し、不明な値は既定の順に戻す（#340）", () => {
    const restored = parseFilterState(
      JSON.stringify({
        current: devActive,
        sort: "due_nearest",
        appliedId: "known",
        saved: [
          {
            id: "known",
            name: "期限",
            filter: devActive,
            sort: "priority_lowest",
          },
          {
            id: "unknown",
            name: "以前の設定",
            filter: devActive,
            sort: "invalid",
          },
        ],
      }),
      null,
    );
    expect(restored.sort).toBe("due_nearest");
    expect(restored.saved.map((item) => item.sort)).toEqual([
      "priority_lowest",
      "default",
    ]);
  });

  test("現在と保存済みの OR を AND で包み、旧設定を所属元の除外に一度だけ移す", () => {
    const group: FilterGroup = {
      ...emptyFilter(),
      combinator: "or",
      rules: [rule("environment", "dev"), rule("threadState", "read")],
    };
    const legacy = { showUnassigned: false, showRoutines: false };
    const state = parseFilterState(
      JSON.stringify({
        ...legacy,
        current: group,
        saved: [{ ...legacy, id: "a", name: "タスク", filter: group }],
      }),
      null,
    );
    expect(state.current.combinator).toBe("and");
    expect(state.current.rules[0]).toEqual(group);
    expect(state.current.rules).toHaveLength(3);
    for (const origin of ["routine", "unassigned", "task"] as const)
      expect(showsThread(state.current, subject({ origin }))).toBe(
        origin === "task",
      );
    expect(state.saved.some((item) => sameFilterState(item, state))).toBe(true);
    expect(JSON.stringify(state)).not.toMatch(/showUnassigned|showRoutines/);
    expect(parseFilterState(JSON.stringify(state), null)).toEqual(state);
  });
  test("まとめ方を復元する。持たない状態・保存済みの絞り込みには、移行時点のまとめ方を引き継ぐ（#537）", () => {
    const restored = parseFilterState(
      JSON.stringify({
        current: devActive,
        saved: [
          {
            id: "tag",
            name: "タグごと",
            filter: devActive,
            sort: "default",
            grouping: "tag",
          },
          { id: "old", name: "以前の設定", filter: devActive, sort: "default" },
          {
            id: "broken",
            name: "壊れた値",
            filter: devActive,
            sort: "default",
            grouping: "by-color",
          },
        ],
      }),
      null,
      "none",
    );
    expect(restored.grouping).toBe("none");
    expect(restored.saved.map((item) => item.grouping)).toEqual([
      "tag",
      "none",
      "none",
    ]);
    expect(
      parseFilterState(
        JSON.stringify({ current: devActive, grouping: "tag" }),
        null,
        "none",
      ).grouping,
    ).toBe("tag");
    expect(parseFilterState(null, null).grouping).toBe("environment");
    expect(parseFilterState(null, null, "tag").grouping).toBe("tag");
  });

  test("移行前のまとめ方を読み替える（#361・#537）", () => {
    expect(parseLegacyGrouping("tag", null)).toBe("tag");
    expect(parseLegacyGrouping("none", "1")).toBe("none");
    expect(parseLegacyGrouping(null, "0")).toBe("none");
    expect(parseLegacyGrouping(null, "1")).toBe("environment");
    expect(parseLegacyGrouping("broken", null)).toBe("environment");
  });

  test("タグで絞り込む。複数のタグを持つタスクはどれかが当てはまれば出し、「タグなし」はタグの無いタスクと未所属（#361）", () => {
    const byTag = (value: string, operator: "=" | "!=" = "=") => ({
      id: "root",
      combinator: "and" as const,
      rules: [rule("tag", value, operator)],
    });
    const tagged = subject({ tagIds: ["research", "docs"] });
    const plain = subject({ tagIds: [] });
    const unassigned = subject({ environmentId: null, taskStatus: null });
    expect(matchesFilter(byTag("research"), tagged)).toBe(true);
    expect(matchesFilter(byTag("bug"), tagged)).toBe(false);
    expect(matchesFilter(byTag("research", "!="), tagged)).toBe(false);
    expect(matchesFilter(byTag("bug", "!="), tagged)).toBe(true);
    expect(matchesFilter(byTag("none"), plain)).toBe(true);
    expect(matchesFilter(byTag("none"), unassigned)).toBe(true);
    expect(matchesFilter(byTag("none"), tagged)).toBe(false);
    expect(
      showsTaskWithoutThreads(byTag("docs"), {
        environmentId: "dev",
        taskStatus: "in_progress",
        tagIds: ["docs"],
      }),
    ).toBe(true);
    expect(
      describeFilter(byTag("research"), environments, false, [
        { id: "research", title: "調査" },
      ]),
    ).toBe("タグ = 調査");
    expect(describeFilter(byTag("none"), environments)).toBe("タグ = タグなし");
  });

  test("条件を id で書き換え・取り除く", () => {
    const changed = updateIn(devActive, "g", (item) =>
      "rules" in item ? { ...item, combinator: "and" } : item,
    );
    expect(describeFilter(changed, environments)).toContain("かつ （");
    const removed = updateIn(devActive, "g", () => undefined);
    expect(describeFilter(removed, environments)).toBe("環境 = 開発");
    expect(sameFilter(devActive, changed)).toBe(false);
  });
});

describe("所属元", () => {
  test("タスクのないスレッドにも環境・状態・進捗の条件を使う", () => {
    const group = (...rules: FilterGroup["rules"]) => ({
      ...emptyFilter(),
      rules,
    });
    for (const origin of ["routine", "unassigned"] as const) {
      const item = subject({ origin, taskStatus: null });
      expect(
        showsThread(
          group(
            rule("origin", origin),
            rule("environment", "dev"),
            rule("threadState", "read"),
          ),
          item,
        ),
      ).toBe(true);
      expect(showsThread(group(rule("taskStatus", "in_progress")), item)).toBe(
        false,
      );
      expect(
        showsThread(
          group(rule("taskStatus", "in_progress", "!="), rule("tag", "none")),
          item,
        ),
      ).toBe(true);
      expect(
        showsThread(
          group({
            ...rule("origin", ""),
            operator: "in",
            values: ["routine", "unassigned"],
          }),
          item,
        ),
      ).toBe(true);
      expect(showsThread(group(rule("threadState", "running")), item)).toBe(
        false,
      );
      expect(
        showsThread(group(rule("origin", origin)), { ...item, archived: true }),
      ).toBe(false);
    }
    expect(
      showsTaskWithoutThreads(group(rule("origin", "task")), subject()),
    ).toBe(true);
  });
});
describe("いずれかを含む（#536）", () => {
  const anyOf = (
    field: Parameters<typeof rule>[0],
    values: string[],
  ): FilterGroup => ({
    id: "root",
    combinator: "and",
    rules: [{ id: "r", field, operator: "in", value: "", values }],
  });

  test("選んだ値のどれかに一致すれば当てはまる", () => {
    const filter = anyOf("taskStatus", [
      "not_started",
      "in_progress",
      "needs_review",
    ]);
    expect(matchesFilter(filter, subject({ taskStatus: "not_started" }))).toBe(
      true,
    );
    expect(matchesFilter(filter, subject({ taskStatus: "needs_review" }))).toBe(
      true,
    );
    expect(matchesFilter(filter, subject({ taskStatus: "done" }))).toBe(false);
    // 未所属（進捗が無い）は当てはまらない
    expect(matchesFilter(filter, subject({ taskStatus: null }))).toBe(false);
  });

  test("タグは、選んだタグのどれかが付いていれば当てはまる。「タグなし」はタグの無いもの", () => {
    const filter = anyOf("tag", ["bug", "none"]);
    expect(matchesFilter(filter, subject({ tagIds: ["docs", "bug"] }))).toBe(
      true,
    );
    expect(matchesFilter(filter, subject({ tagIds: [] }))).toBe(true);
    expect(matchesFilter(filter, subject({ tagIds: ["docs"] }))).toBe(false);
  });

  test("ほかの条件と AND／OR で組み合わせられる", () => {
    const filter: FilterGroup = {
      id: "root",
      combinator: "and",
      rules: [
        anyOf("taskStatus", ["not_started", "in_progress"])
          .rules[0] as FilterGroup["rules"][number],
        rule("environment", "dev"),
      ],
    };
    expect(matchesFilter(filter, subject({ taskStatus: "not_started" }))).toBe(
      true,
    );
    expect(
      matchesFilter(
        filter,
        subject({ taskStatus: "not_started", environmentId: "other" }),
      ),
    ).toBe(false);
    const or: FilterGroup = { ...filter, combinator: "or" };
    expect(
      matchesFilter(or, subject({ taskStatus: "done", environmentId: "dev" })),
    ).toBe(true);
  });

  test("値を選んでいない条件は、判定・条件の有無・要約に含めない", () => {
    const pending = anyOf("threadState", []);
    expect(isEmptyFilter(pending)).toBe(true);
    expect(matchesFilter(pending, subject({ threadState: null }))).toBe(true);
    expect(describeFilter(pending, environments)).toBe("条件なし");
    const withOther: FilterGroup = {
      ...pending,
      rules: [...pending.rules, rule("environment", "dev")],
    };
    expect(matchesFilter(withOther, subject())).toBe(true);
    expect(describeFilter(withOther, environments)).toBe("環境 = 開発");
  });

  test("要約にすべての値を出す。保存して読み直すと、比較と値を復元する", () => {
    const filter = anyOf("taskStatus", [
      "not_started",
      "in_progress",
      "needs_review",
    ]);
    expect(describeFilter(filter, environments)).toBe(
      "タスクの進捗 いずれかを含む 未着手・進行中・要確認",
    );
    const restored = parseFilterState(
      JSON.stringify({ current: filter, sort: "default" }),
      null,
    );
    expect(restored.current).toEqual(filter);
    expect(sameFilter(restored.current, filter)).toBe(true);
    expect(sameFilter(filter, anyOf("taskStatus", ["not_started"]))).toBe(
      false,
    );
    // 値が配列でない「いずれかを含む」は読まない
    expect(
      parseFilterState(
        JSON.stringify({
          current: {
            id: "root",
            combinator: "and",
            rules: [
              { id: "r", field: "tag", operator: "in", value: "", values: "x" },
            ],
          },
        }),
        null,
      ).current.rules,
    ).toEqual([]);
  });
});

describe("applySavedFilter（#439）", () => {
  const state = {
    current: emptyFilter(),
    sort: "default" as const,
    grouping: "environment" as const,
    appliedId: undefined,
    saved: [
      {
        id: "a",
        name: "開発",
        filter: devActive,
        sort: "priority_highest" as const,
        grouping: "tag" as const,
      },
      {
        id: "legacy",
        name: "以前の絞り込み",
        filter: devActive,
        sort: "created_newest" as const,
        grouping: "none" as const,
      },
    ],
  };

  test("保存済みの条件・並び順・スレッドの表示設定・まとめ方を復元し、適用中にする", () => {
    const next = applySavedFilter(state, "a");
    expect(next.current).toBe(devActive);
    expect(next.sort).toBe("priority_highest");
    expect(next.grouping).toBe("tag");
    expect(next.appliedId).toBe("a");
    expect(next.saved).toBe(state.saved);
  });

  test("undefined で条件なしに戻す", () => {
    const next = applySavedFilter(applySavedFilter(state, "a"), undefined);
    expect(isDefaultFilterState(next)).toBe(true);
    expect(next.grouping).toBe("environment");
    expect(next.appliedId).toBeUndefined();
    expect(next.saved).toBe(state.saved);
  });

  test("見つからない id なら変えない", () => {
    expect(applySavedFilter(state, "missing")).toBe(state);
  });
});

describe("isUnsavedFilterState（#534）", () => {
  const saved = [
    {
      id: "a",
      name: "開発",
      filter: devActive,
      sort: "priority_highest" as const,
      grouping: "environment" as const,
    },
  ];
  const plain = {
    current: emptyFilter(),
    sort: "default" as const,
    grouping: "environment" as const,
    saved,
  };

  test("条件なし・既定の並び順・未所属のスレッドを表示なら、保存していない条件とみなさない", () => {
    expect(isUnsavedFilterState(plain)).toBe(false);
    expect(isUnsavedFilterState({ ...plain, saved: [] })).toBe(false);
  });

  test("保存済みの絞り込みと条件・並び順・スレッドの表示設定が同じなら、保存済みとみなす", () => {
    const applied = applySavedFilter({ ...plain, appliedId: undefined }, "a");
    expect(isUnsavedFilterState(applied)).toBe(false);
    // id の違う同じ条件に手動で戻したときも、保存済みとみなす
    const rebuilt = {
      ...plain,
      current: {
        ...devActive,
        id: "other",
        rules: devActive.rules.map((item) => ({ ...item, id: "x" })),
      },
      sort: "priority_highest" as const,
    };
    expect(isUnsavedFilterState(rebuilt)).toBe(false);
  });

  test("どの保存済みの絞り込みとも違えば、保存していない条件とみなす", () => {
    expect(isUnsavedFilterState({ ...plain, sort: "due_nearest" })).toBe(true);
    const applied = applySavedFilter({ ...plain, appliedId: undefined }, "a");
    expect(
      isUnsavedFilterState({
        ...applied,
        current: { ...emptyFilter(), rules: [rule("origin", "task")] },
      }),
    ).toBe(true);
    expect(
      isUnsavedFilterState({ ...applied, current: emptyFilter(), saved: [] }),
    ).toBe(true);
  });
});

describe("開始日時の「今日」（#443）", () => {
  const today = rule("startAt", "today");
  const group = (...rules: FilterGroup["rules"]): FilterGroup => ({
    id: "g",
    combinator: "and",
    rules,
  });
  // ローカル時刻の 2026-12-11 13:00 に見ている
  const now = new Date(2026, 11, 11, 13, 0);

  test("ローカル時刻の今日の 0:00〜24:00 に開始日時があるタスクに当てはまる", () => {
    const at = (date: Date | null) => subject({ startAt: date });
    expect(
      matchesFilter(group(today), at(new Date(2026, 11, 11, 0, 0)), now),
    ).toBe(true);
    expect(
      matchesFilter(group(today), at(new Date(2026, 11, 11, 23, 59)), now),
    ).toBe(true);
    expect(
      matchesFilter(group(today), at(new Date(2026, 11, 10, 23, 59)), now),
    ).toBe(false);
    expect(
      matchesFilter(group(today), at(new Date(2026, 11, 12, 0, 0)), now),
    ).toBe(false);
    expect(matchesFilter(group(today), at(null), now)).toBe(false);
    // 文字列（API の JSON）でも判定できる
    expect(
      matchesFilter(
        group(today),
        subject({ startAt: new Date(2026, 11, 11, 9, 0).toISOString() }),
        now,
      ),
    ).toBe(true);
    // ≠ 今日 は、開始日時の無いタスクと別の日のタスク
    const notToday = rule("startAt", "today", "!=");
    expect(matchesFilter(group(notToday), at(null), now)).toBe(true);
    expect(
      matchesFilter(group(notToday), at(new Date(2026, 11, 11, 9)), now),
    ).toBe(false);
  });

  test("保存した条件は「今日」のまま、判定する日の日付で当てはめる", () => {
    const tomorrow = new Date(2026, 11, 12, 9, 0);
    const task = subject({ startAt: tomorrow });
    expect(matchesFilter(group(today), task, now)).toBe(false);
    expect(
      matchesFilter(group(today), task, new Date(2026, 11, 12, 8, 0)),
    ).toBe(true);
  });

  test("タスクの条件として、スレッドの無いタスクにも使い、未所属のスレッドには当てはまらない", () => {
    expect(
      showsTaskWithoutThreads(
        group(today),
        {
          environmentId: null,
          taskStatus: "not_started",
          startAt: new Date(2026, 11, 11, 10),
        },
        now,
      ),
    ).toBe(true);
    expect(
      showsThread(
        group(today),
        subject({
          origin: "unassigned",
          environmentId: null,
          taskStatus: null,
        }),
        now,
      ),
    ).toBe(false);
  });

  test("条件を読める文にする", () => {
    expect(describeFilter(group(today), [])).toBe("開始日時 = 今日");
  });

  test("開始日時の条件を保存したものを読み込める", () => {
    const state = parseFilterState(
      JSON.stringify({ current: group(today), sort: "start_earliest" }),
      null,
    );
    expect(state.current.rules).toHaveLength(1);
    expect(state.sort).toBe("start_earliest");
  });
});

describe("nextRetainedGroupIds（#466）", () => {
  test("開いた時点で条件に合っていたスレッドは、条件に合わなくなっても開いている間は残る", () => {
    // 1. 未読スレッド g1 を開いた瞬間（まだ条件に合っている）
    const opened = nextRetainedGroupIds({
      previous: new Set(),
      openGroupIds: new Set(["g1"]),
      matchedGroupIds: new Set(["g1"]),
      filterChanged: false,
    });
    expect([...opened]).toEqual(["g1"]);

    // 2. 既読になって条件から外れても、開いている間は残る
    const afterRead = nextRetainedGroupIds({
      previous: opened,
      openGroupIds: new Set(["g1"]),
      matchedGroupIds: new Set(),
      filterChanged: false,
    });
    expect([...afterRead]).toEqual(["g1"]);

    // 3. 別のスレッド g2 へ離れると、g1 は外れる
    const switched = nextRetainedGroupIds({
      previous: afterRead,
      openGroupIds: new Set(["g2"]),
      matchedGroupIds: new Set(["g2"]),
      filterChanged: false,
    });
    expect([...switched]).toEqual(["g2"]);
  });

  test("開いた時点で条件に合っていなかったスレッドは残さない", () => {
    const next = nextRetainedGroupIds({
      previous: new Set(),
      openGroupIds: new Set(["g-unmatched"]),
      matchedGroupIds: new Set(["g-other"]),
      filterChanged: false,
    });
    expect([...next]).toEqual([]);
  });

  test("絞り込みの条件が変わったときは、前の条件で残していたものを引き継がない", () => {
    const next = nextRetainedGroupIds({
      previous: new Set(["g1"]),
      openGroupIds: new Set(["g1"]),
      matchedGroupIds: new Set(),
      filterChanged: true,
    });
    expect([...next]).toEqual([]);
  });
});

describe("最終更新の「直近 N 時間以内」（#856）", () => {
  const within = (value: string) => ({
    id: crypto.randomUUID(),
    field: "updatedAt" as const,
    operator: "withinHours" as const,
    value,
  });
  const group = (
    rules: FilterGroup["rules"],
    combinator: FilterGroup["combinator"] = "and",
  ): FilterGroup => ({
    id: "root",
    combinator,
    rules,
  });

  test("正の整数だけを有効な時間数として受け付け、空欄や不正値は無効にする", () => {
    expect(parseWithinHours("1")).toBe(1);
    expect(parseWithinHours("6")).toBe(6);
    expect(parseWithinHours("24")).toBe(24);
    expect(parseWithinHours("72")).toBe(72);
    expect(parseWithinHours(" 12 ")).toBe(12);

    for (const invalid of ["", "  ", "0", "-1", "1.5", "024", "1e2", "abc"]) {
      expect(parseWithinHours(invalid)).toBeUndefined();
      const g = group([within(invalid)]);
      expect(isActiveRule(within(invalid))).toBe(false);
      expect(hasInvalidRule(g)).toBe(true);
      expect(isEmptyFilter(g)).toBe(true);
      expect(describeFilter(g, [])).toBe("条件なし");
      expect(sanitizeFilterGroup(g).rules).toEqual([]);
    }
  });

  test("現在時刻から N 時間前以降を対象とし、ちょうど N 時間前も含め、日付をまたいでも同じ基準で判定する", () => {
    // 確認例: 現在が 12月16日 10時で「直近12時間以内」
    const now = new Date("2026-12-16T10:00:00+09:00");
    const filter = group([within("12")]);

    // 12月15日 22時ちょうどは含む
    expect(
      showsThread(
        filter,
        subject({ updatedAt: new Date("2026-12-15T22:00:00+09:00") }),
        now,
      ),
    ).toBe(true);
    // 同日 21時59分は含まない
    expect(
      showsThread(
        filter,
        subject({ updatedAt: new Date("2026-12-15T21:59:00+09:00") }),
        now,
      ),
    ).toBe(false);
    // 同日 22時より後（未所属スレッドも含む）は含む
    expect(
      showsThread(
        filter,
        subject({
          origin: "unassigned",
          environmentId: null,
          taskStatus: null,
          updatedAt: new Date("2026-12-16T09:30:00+09:00"),
        }),
        now,
      ),
    ).toBe(true);
    // スレッドの無いタスクはタスク自身の最終更新日時で判定する
    expect(
      showsTaskWithoutThreads(
        filter,
        {
          environmentId: "dev",
          taskStatus: "in_progress",
          updatedAt: new Date("2026-12-15T22:00:00+09:00"),
        },
        now,
      ),
    ).toBe(true);
    expect(
      showsTaskWithoutThreads(
        filter,
        {
          environmentId: "dev",
          taskStatus: "in_progress",
          updatedAt: new Date("2026-12-15T21:59:59+09:00"),
        },
        now,
      ),
    ).toBe(false);
  });

  test("AND／OR 条件と組み合わせられ、保存した時間数で再適用時点から判定する", () => {
    const combined = group([rule("taskStatus", "in_progress"), within("24")]);
    expect(describeFilter(combined, [])).toBe(
      "タスクの進捗 = 進行中 かつ 最終更新 直近24時間以内",
    );

    const restored = parseFilterState(
      JSON.stringify({
        current: combined,
        saved: [
          {
            id: "s1",
            name: "進行中・直近24時間",
            filter: combined,
            sort: "default",
            grouping: "environment",
          },
        ],
        appliedId: "s1",
      }),
      null,
    );
    const firstSaved = restored.saved[0];
    expect(firstSaved).toBeDefined();
    if (firstSaved === undefined) return;
    const savedFilter = firstSaved.filter;
    const updatedAt = new Date("2026-12-16T00:00:00+09:00");

    // 2026-12-16 12:00 時点では 12 時間前なので一致
    expect(
      matchesFilter(
        savedFilter,
        subject({ taskStatus: "in_progress", updatedAt }),
        new Date("2026-12-16T12:00:00+09:00"),
      ),
    ).toBe(true);
    // 2026-12-17 01:00 時点では 25 時間前なので不一致（固定時刻ではなく時間数を保持）
    expect(
      matchesFilter(
        savedFilter,
        subject({ taskStatus: "in_progress", updatedAt }),
        new Date("2026-12-17T01:00:00+09:00"),
      ),
    ).toBe(false);
    // 進捗が異なれば AND で不一致
    expect(
      matchesFilter(
        savedFilter,
        subject({ taskStatus: "on_hold", updatedAt }),
        new Date("2026-12-16T12:00:00+09:00"),
      ),
    ).toBe(false);
    // OR との組み合わせ
    const orFilter = group(
      [rule("taskStatus", "needs_review"), within("6")],
      "or",
    );
    expect(
      matchesFilter(
        orFilter,
        subject({
          taskStatus: "needs_review",
          updatedAt: new Date("2026-12-10T00:00:00+09:00"),
        }),
        new Date("2026-12-16T12:00:00+09:00"),
      ),
    ).toBe(true);
  });

  test("不正な時間数を含む保存データは有効な条件として読み込まない", () => {
    const parsed = parseFilterState(
      JSON.stringify({
        current: group([within("24")]),
        saved: [
          {
            id: "bad-empty",
            name: "空欄",
            filter: group([within("")]),
            sort: "default",
            grouping: "environment",
          },
          {
            id: "bad-zero",
            name: "ゼロ",
            filter: group([within("0")]),
            sort: "default",
            grouping: "environment",
          },
          {
            id: "good",
            name: "有効",
            filter: group([within("6")]),
            sort: "default",
            grouping: "environment",
          },
        ],
      }),
      null,
    );
    expect(parsed.saved.map((item) => item.id)).toEqual(["good"]);
  });

  test("nextWithinHoursExpiry は次に条件から外れる最も早い時刻を返す", () => {
    const now = new Date("2026-12-16T10:00:00+09:00").getTime();
    const filter = group([within("12")]);
    const older = new Date("2026-12-15T20:00:00+09:00"); // すでに期限切れ
    const soon = new Date("2026-12-15T22:05:00+09:00"); // 10:05:00.001 に期限切れ
    const later = new Date("2026-12-16T01:00:00+09:00"); // 13:00:00.001 に期限切れ
    expect(nextWithinHoursExpiry(filter, [older, later, soon], now)).toBe(
      new Date("2026-12-16T10:05:00.001+09:00").getTime(),
    );
  });
});

test("完了期限の当日末までの残り時間と優先度で絞る（#911）", () => {
  const now = new Date(2026, 11, 18, 18);
  const filter: FilterGroup = {
    ...emptyFilter(),
    rules: [
      { ...rule("dueDate", "6"), operator: "withinHours" },
      rule("priority", "high"),
    ],
  };
  const task = subject({ dueDate: "2026-12-18", priority: "high" });
  expect(showsTaskWithoutThreads(filter, task, now)).toBe(true);
  expect(showsThread(filter, task, new Date(+now - 1))).toBe(false);
  expect(showsThread(filter, task, new Date(2026, 11, 19))).toBe(false);
  expect(showsThread(filter, { ...task, dueDate: null }, now)).toBe(false);
  expect(showsThread(filter, { ...task, priority: "low" }, now)).toBe(false);
  expect(
    showsThread(
      { ...filter, combinator: "or" },
      { ...task, priority: "low" },
      now,
    ),
  ).toBe(true);
  expect(
    nextWithinHoursExpiry(filter, [], +now - 1, [task.dueDate ?? null]),
  ).toBe(+now);
  expect(nextWithinHoursExpiry(filter, [], +now, [task.dueDate ?? null])).toBe(
    +new Date(2026, 11, 19),
  );
  const unset = { ...emptyFilter(), rules: [rule("priority", "unset")] };
  expect(showsThread(unset, subject({ priority: null }))).toBe(true);
  expect(showsThread(unset, subject({ origin: "unassigned" }))).toBe(false);
});

test("ピン留め条件はタスクと配下のスレッドにだけ適用する（#890）", () => {
  const pinned = { ...emptyFilter(), rules: [rule("pinned", "yes")] };
  const unpinned = { ...emptyFilter(), rules: [rule("pinned", "no")] };
  const task = subject({ pinned: true });
  expect(showsTaskWithoutThreads(pinned, task)).toBe(true);
  expect(showsThread(pinned, task)).toBe(true);
  expect(showsThread(unpinned, task)).toBe(false);
  expect(showsThread(unpinned, { ...task, pinned: false })).toBe(true);
  expect(showsThread(unpinned, subject({ origin: "unassigned" }))).toBe(false);
  expect(showsThread(unpinned, subject({ origin: "routine" }))).toBe(false);
  const combined = {
    ...pinned,
    rules: [...pinned.rules, rule("priority", "high")],
  };
  expect(showsThread(combined, task)).toBe(false);
  expect(showsThread({ ...combined, combinator: "or" }, task)).toBe(true);
});
