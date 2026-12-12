import { describe, expect, test } from "bun:test";
import {
  applySavedFilter,
  describeFilter,
  emptyFilter,
  type FilterGroup,
  type FilterSubject,
  fromLegacyStatuses,
  isDefaultFilterState,
  isEmptyFilter,
  isUnsavedFilterState,
  matchesFilter,
  nextRetainedGroupIds,
  parseFilterState,
  parseLegacyGrouping,
  sameFilter,
  sameFilterState,
  showsTaskWithoutThreads,
  showsThread,
  showsUnassignedThread,
  threadStateOf,
  unassignedFilterOf,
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

  test("「未所属のスレッドを表示」を復元する。無い・不正な値と、フラグの無い保存済みの絞り込みは表示する（#362）", () => {
    const restored = parseFilterState(
      JSON.stringify({
        current: devActive,
        showUnassigned: false,
        appliedId: "hidden",
        saved: [
          {
            id: "hidden",
            name: "タスクだけ",
            filter: devActive,
            sort: "default",
            showUnassigned: false,
          },
          { id: "old", name: "以前の設定", filter: devActive, sort: "default" },
          {
            id: "broken",
            name: "壊れた値",
            filter: devActive,
            sort: "default",
            showUnassigned: "no",
          },
        ],
      }),
      null,
    );
    expect(restored.showUnassigned).toBe(false);
    expect(restored.showRoutines).toBe(true);
    expect(restored.saved.every((item) => item.showRoutines)).toBe(true);
    expect(restored.saved.map((item) => item.showUnassigned)).toEqual([
      false,
      true,
      true,
    ]);
    expect(
      parseFilterState(JSON.stringify({ current: devActive }), null)
        .showUnassigned,
    ).toBe(true);
    expect(parseFilterState(null, null).showUnassigned).toBe(true);
    expect(parseFilterState("{broken", null).showUnassigned).toBe(true);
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

  test("保存済みの絞り込みとの比較・フィルタが効いているかに、フラグを含める（#362）", () => {
    const state = {
      current: devActive,
      sort: "default" as const,
      showUnassigned: true,
      showRoutines: true,
      grouping: "environment" as const,
    };
    const saved = {
      filter: devActive,
      sort: "default" as const,
      grouping: "environment" as const,
    };
    // フラグの無い保存済みの絞り込みは、表示するものとして比べる
    expect(sameFilterState(saved, state)).toBe(true);
    expect(sameFilterState(saved, { ...state, showUnassigned: false })).toBe(
      false,
    );
    expect(
      sameFilterState(
        { ...saved, showUnassigned: false },
        { ...state, showUnassigned: false },
      ),
    ).toBe(true);
    const plain = {
      current: emptyFilter(),
      sort: "default" as const,
      showUnassigned: true,
      showRoutines: true,
      grouping: "environment" as const,
    };
    expect(isDefaultFilterState(plain)).toBe(true);
    // まとめ方も既定（環境ごと）から変えていれば、フィルタが効いている扱い（#537）
    expect(isDefaultFilterState({ ...plain, grouping: "tag" })).toBe(false);
    expect(
      sameFilterState(saved, { ...state, grouping: "none" as const }),
    ).toBe(false);
    expect(isDefaultFilterState({ ...plain, showUnassigned: false })).toBe(
      false,
    );
    expect(isDefaultFilterState({ ...plain, sort: "due_nearest" })).toBe(false);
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

describe("未所属のスレッドには、タスクについての条件とスレッドの状態の条件を使わない（#377・#472）", () => {
  const unassigned = (overrides: Partial<FilterSubject> = {}) =>
    subject({
      environmentId: null,
      taskStatus: null,
      tagIds: [],
      ...overrides,
    });
  const group = (
    combinator: "and" | "or",
    rules: FilterGroup["rules"],
  ): FilterGroup => ({ id: crypto.randomUUID(), combinator, rules });

  test("タスクの進捗・環境・タグだけで絞り込んでいれば、未所属のスレッドはすべて出す", () => {
    const filter = group("and", [
      rule("taskStatus", "in_progress"),
      rule("environment", "dev"),
      group("or", [rule("tag", "t1"), rule("tag", "none", "!=")]),
    ]);
    expect(unassignedFilterOf(filter).rules).toEqual([]);
    expect(showsUnassignedThread(filter, unassigned())).toBe(true);
    // 所属のあるスレッドには、今までどおりすべての条件を使う
    expect(showsThread(filter, unassigned())).toBe(false);
  });

  test("スレッドの状態の条件も使わない。AND・OR で組み合わせても、未所属のスレッドはすべて出す（#472）", () => {
    for (const combinator of ["and", "or"] as const) {
      const filter = group(combinator, [
        rule("taskStatus", "in_progress"),
        rule("threadState", "unread"),
      ]);
      expect(unassignedFilterOf(filter).rules).toEqual([]);
      for (const threadState of ["running", "unread", "read", null] as const) {
        expect(showsUnassignedThread(filter, unassigned({ threadState }))).toBe(
          true,
        );
      }
    }
  });

  test("保存済みフィルタ「TODO」の式でも、既読・まだ回答が無い・エラーの未所属のスレッドを出す（#472）", () => {
    // 進捗 = 未着手 または 進行中 または 要確認 または 回答完了・未読 または 回答生成中
    const todo = group("or", [
      rule("taskStatus", "not_started"),
      rule("taskStatus", "in_progress"),
      rule("taskStatus", "needs_review"),
      rule("threadState", "unread"),
      rule("threadState", "running"),
    ]);
    expect(isEmptyFilter(unassignedFilterOf(todo))).toBe(true);
    expect(
      showsUnassignedThread(todo, unassigned({ threadState: "read" })),
    ).toBe(true);
    expect(showsUnassignedThread(todo, unassigned({ threadState: null }))).toBe(
      true,
    );
    // アーカイブの条件が無いので、アーカイブした未所属のスレッドは出さない
    expect(
      showsUnassignedThread(
        todo,
        unassigned({ threadState: "unread", archived: true }),
      ),
    ).toBe(false);
    // 所属のあるスレッドには、今までどおりスレッドの状態の条件を使う
    expect(
      showsThread(todo, subject({ taskStatus: "done", threadState: "read" })),
    ).toBe(false);
  });

  test("入れ子でも、使わない条件と、条件が無くなったグループを取り除いて判定する", () => {
    // （進捗 = 進行中 AND タグ = t1）OR（環境 = dev AND 未読 AND アーカイブ済み）
    const filter = group("or", [
      group("and", [rule("taskStatus", "in_progress"), rule("tag", "t1")]),
      group("and", [
        rule("environment", "dev"),
        rule("threadState", "unread"),
        rule("archived", "archived"),
      ]),
    ]);
    const stripped = unassignedFilterOf(filter);
    expect(stripped.rules).toHaveLength(1);
    expect(
      showsUnassignedThread(
        filter,
        unassigned({ threadState: "read", archived: true }),
      ),
    ).toBe(true);
    expect(
      showsUnassignedThread(filter, unassigned({ threadState: "unread" })),
    ).toBe(false);
  });

  test("アーカイブの条件は使う。指定が無ければアーカイブしたスレッドは出さない", () => {
    const onlyTask = group("and", [rule("taskStatus", "done")]);
    expect(
      showsUnassignedThread(onlyTask, unassigned({ archived: true })),
    ).toBe(false);
    const archived = group("and", [
      rule("taskStatus", "done"),
      rule("archived", "archived"),
    ]);
    expect(
      showsUnassignedThread(archived, unassigned({ archived: true })),
    ).toBe(true);
    expect(showsUnassignedThread(archived, unassigned())).toBe(false);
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
    showUnassigned: true,
    showRoutines: true,
    grouping: "environment" as const,
    appliedId: undefined,
    saved: [
      {
        id: "a",
        name: "開発",
        filter: devActive,
        sort: "priority_highest" as const,
        showUnassigned: false,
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
    expect(next.showUnassigned).toBe(false);
    expect(next.grouping).toBe("tag");
    expect(next.appliedId).toBe("a");
    expect(next.saved).toBe(state.saved);
  });

  test("スレッドの表示設定を持たない保存済みの絞り込みは、表示する", () => {
    expect(applySavedFilter(state, "legacy").showUnassigned).toBe(true);
    expect(
      applySavedFilter({ ...state, showRoutines: false }, "legacy")
        .showRoutines,
    ).toBe(true);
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
      showUnassigned: false,
      grouping: "environment" as const,
    },
  ];
  const plain = {
    current: emptyFilter(),
    sort: "default" as const,
    showUnassigned: true,
    showRoutines: true,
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
      showUnassigned: false,
    };
    expect(isUnsavedFilterState(rebuilt)).toBe(false);
  });

  test("どの保存済みの絞り込みとも違えば、保存していない条件とみなす", () => {
    expect(isUnsavedFilterState({ ...plain, sort: "due_nearest" })).toBe(true);
    expect(isUnsavedFilterState({ ...plain, showUnassigned: false })).toBe(
      true,
    );
    const applied = applySavedFilter({ ...plain, appliedId: undefined }, "a");
    expect(isUnsavedFilterState({ ...applied, showUnassigned: true })).toBe(
      true,
    );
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

  test("タスクの条件として、スレッドの無いタスクにも使い、未所属のスレッドには使わない", () => {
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
      showsUnassignedThread(
        group(today),
        subject({ environmentId: null, taskStatus: null }),
        now,
      ),
    ).toBe(true);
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
