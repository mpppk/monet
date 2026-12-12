/**
 * 左ペインの絞り込み（#256）。条件を AND／OR のグループで組み合わせる。
 *
 * 形は React Query Builder の RuleGroupType（combinator と rules）にそろえておき、
 * あとから条件の編集にライブラリを使っても、保存した条件をそのまま読めるようにする。
 */
import type { TaskStatus } from "../../db/schema.ts";
import { isSameDay } from "./date-time.ts";
import { type TaskSort, taskSortOf } from "./task-sort.ts";
import { TASK_STATUS_LABELS, TASK_STATUS_ORDER } from "./task-status.ts";

export type FilterField =
  | "environment"
  | "taskStatus"
  | "tag"
  | "startAt"
  | "threadState"
  | "archived";
/** 比較。`in` は「いずれかを含む」（#536）で、values のどれかに一致すれば当てはまる。 */
export type FilterOperator = "=" | "!=" | "in";
export const FILTER_OPERATORS: readonly FilterOperator[] = ["=", "!=", "in"];
export const FILTER_OPERATOR_LABELS: Record<FilterOperator, string> = {
  "=": "=",
  "!=": "≠",
  in: "いずれかを含む",
};
export type FilterCombinator = "and" | "or";

export type FilterRule = {
  id: string;
  field: FilterField;
  operator: FilterOperator;
  /** `=`・`≠` で比べる値。 */
  value: string;
  /** 「いずれかを含む」（#536）で選んだ値。それ以外の比較では使わない。 */
  values?: string[] | undefined;
};

export type FilterGroup = {
  id: string;
  combinator: FilterCombinator;
  rules: (FilterRule | FilterGroup)[];
};

/** 環境が無い（未所属・環境の無いタスク）ことを表す値。 */
export const NO_ENVIRONMENT = "none";
/** タグが無い（未所属・タグの無いタスク）ことを表す値（#361）。 */
export const NO_TAG = "none";

/** 条件の値に使うタグ（#361）。 */
export type FilterTag = { id: string; title: string };

/** スレッドの状態。生成中（承認待ちを含む）・正常に回答が終わって未読・既読。 */
export type ThreadState = "running" | "unread" | "read";
export const THREAD_STATES: readonly ThreadState[] = [
  "running",
  "unread",
  "read",
];
export const THREAD_STATE_LABELS: Record<ThreadState, string> = {
  running: "回答生成中",
  unread: "回答完了・未読",
  read: "回答完了・既読",
};

export const ARCHIVE_VALUES = ["archived", "active"] as const;
export const ARCHIVE_LABELS: Record<(typeof ARCHIVE_VALUES)[number], string> = {
  archived: "アーカイブ済み",
  active: "アーカイブされていない",
};

/**
 * 開始日時（#443）の値。「今日」は、表示しているブラウザのタイムゾーンで今日の 0:00〜24:00 に
 * 開始日時があること。保存した条件は「今日」のまま残し、表示するたびにその日の日付で判定する。
 */
export const START_AT_VALUES = ["today"] as const;
export const START_AT_LABELS: Record<(typeof START_AT_VALUES)[number], string> =
  {
    today: "今日",
  };

export const FIELD_LABELS: Record<FilterField, string> = {
  environment: "環境",
  taskStatus: "タスクの進捗",
  tag: "タグ",
  startAt: "開始日時",
  threadState: "スレッドの状態",
  archived: "スレッドのアーカイブ",
};
export const FIELDS: readonly FilterField[] = [
  "environment",
  "taskStatus",
  "tag",
  "startAt",
  "threadState",
  "archived",
];

/** 条件の値の選択肢。環境は Monet に登録済みのものと「環境なし」、タグは各タグと「タグなし」。 */
export const valueOptions = (
  field: FilterField,
  environments: readonly { id: string; name: string }[],
  tags: readonly FilterTag[] = [],
): { value: string; label: string }[] => {
  switch (field) {
    case "environment":
      return [
        ...environments.map((environment) => ({
          value: environment.id,
          label: environment.name,
        })),
        { value: NO_ENVIRONMENT, label: "環境なし" },
      ];
    case "taskStatus":
      return TASK_STATUS_ORDER.map((status) => ({
        value: status,
        label: TASK_STATUS_LABELS[status],
      }));
    case "tag":
      return [
        ...tags.map((tag) => ({ value: tag.id, label: tag.title })),
        { value: NO_TAG, label: "タグなし" },
      ];
    case "startAt":
      return START_AT_VALUES.map((value) => ({
        value,
        label: START_AT_LABELS[value],
      }));
    case "threadState":
      return THREAD_STATES.map((state) => ({
        value: state,
        label: THREAD_STATE_LABELS[state],
      }));
    case "archived":
      return ARCHIVE_VALUES.map((value) => ({
        value,
        label: ARCHIVE_LABELS[value],
      }));
  }
};

const newId = () => crypto.randomUUID();

export const emptyFilter = (): FilterGroup => ({
  id: newId(),
  combinator: "and",
  rules: [],
});

export const newRule = (
  field: FilterField,
  environments: readonly { id: string; name: string }[],
  tags: readonly FilterTag[] = [],
): FilterRule => ({
  id: newId(),
  field,
  operator: "=",
  value: valueOptions(field, environments, tags)[0]?.value ?? "",
});

const isGroup = (item: FilterRule | FilterGroup): item is FilterGroup =>
  "rules" in item;

/** 「いずれかを含む」で選んだ値（#536）。 */
export const ruleValues = (rule: FilterRule): readonly string[] =>
  rule.values ?? [];

/**
 * 判定に使う条件か。「いずれかを含む」で値をまだ選んでいない編集中の条件は、判定に含めない（#536）。
 */
export const isActiveRule = (rule: FilterRule): boolean =>
  rule.operator !== "in" || ruleValues(rule).length > 0;

/** 判定に使うか（空のグループ・値を選んでいない条件は使わない）。 */
const isActiveItem = (item: FilterRule | FilterGroup): boolean =>
  isGroup(item) ? !isEmptyFilter(item) : isActiveRule(item);

/** 絞り込みの対象（スレッド、またはスレッドの無いタスク）。 */
export type FilterSubject = {
  /** 所属タスクの環境（未所属・環境の無いタスクは null）。 */
  environmentId: string | null;
  /** 所属タスクの進捗（未所属は null）。 */
  taskStatus: TaskStatus | null;
  /** 所属タスクのタグ（未所属・無ければ空。#361）。 */
  tagIds?: readonly string[] | undefined;
  /** 所属タスクの開始日時（未所属・未設定は null。#443）。 */
  startAt?: Date | string | null | undefined;
  /** スレッドの状態。どれにも当たらない（エラー・まだ回答が無い）ときや、タスクだけのときは null。 */
  threadState: ThreadState | null;
  /** スレッドがアーカイブ済みか。タスクだけのときは false。 */
  archived: boolean;
  /**
   * スレッドの無いタスクか（#482）。スレッドの状態・アーカイブの条件は、`=` でも `≠` でも
   * 当てはまらないとみなす（スレッドが無いので、どちらも満たしようがない）。
   */
  withoutThread?: boolean | undefined;
};

const matchesRule = (
  rule: FilterRule,
  subject: FilterSubject,
  now: Date,
): boolean => {
  // タグは複数持てるので、持っているか（= ）・持っていないか（≠）で比べる。
  // 「いずれかを含む」は、選んだタグのどれかを持っていれば当てはまる（#536）
  if (rule.field === "tag") {
    const tagIds = subject.tagIds ?? [];
    const has = (value: string) =>
      value === NO_TAG ? tagIds.length === 0 : tagIds.includes(value);
    if (rule.operator === "in") return ruleValues(rule).some(has);
    return rule.operator === "=" ? has(rule.value) : !has(rule.value);
  }
  if (
    subject.withoutThread === true &&
    (rule.field === "threadState" || rule.field === "archived")
  ) {
    return false;
  }
  const actual = (() => {
    switch (rule.field) {
      case "environment":
        return subject.environmentId ?? NO_ENVIRONMENT;
      case "taskStatus":
        return subject.taskStatus;
      case "startAt":
        return subject.startAt != null &&
          isSameDay(new Date(subject.startAt), now)
          ? "today"
          : null;
      case "threadState":
        return subject.threadState;
      case "archived":
        return subject.archived ? "archived" : "active";
    }
  })();
  if (rule.operator === "in") {
    return actual !== null && ruleValues(rule).includes(actual);
  }
  return rule.operator === "=" ? actual === rule.value : actual !== rule.value;
};

/**
 * 条件が 1 つも無いグループか（中の空のグループと、「いずれかを含む」で値を選んでいない条件も
 * 条件なしとみなす。#536）。
 */
export const isEmptyFilter = (group: FilterGroup): boolean =>
  group.rules.every((item) => !isActiveItem(item));

/**
 * 条件に当てはまるか。空のグループは条件なし（すべてに当てはまる）とみなす。
 * now は開始日時の「今日」（#443）を決める日時。
 */
export const matchesFilter = (
  group: FilterGroup,
  subject: FilterSubject,
  now: Date = new Date(),
): boolean => {
  const results = group.rules
    .filter(isActiveItem)
    .map((item) =>
      isGroup(item)
        ? matchesFilter(item, subject, now)
        : matchesRule(item, subject, now),
    );
  if (results.length === 0) return true;
  return group.combinator === "and"
    ? results.every(Boolean)
    : results.some(Boolean);
};

/** 条件に使っている項目（値を選んでいない「いずれかを含む」の条件は除く。#536）。 */
export const fieldsOf = (group: FilterGroup): Set<FilterField> => {
  const fields = new Set<FilterField>();
  for (const item of group.rules) {
    if (isGroup(item)) for (const field of fieldsOf(item)) fields.add(field);
    else if (isActiveRule(item)) fields.add(item.field);
  }
  return fields;
};

/**
 * 通常の一覧に出すか。アーカイブの条件を指定していなければ、アーカイブしていないスレッドだけを出し、
 * 指定していれば、設定した式だけで決める。
 */
export const showsThread = (
  group: FilterGroup,
  subject: FilterSubject,
  now: Date = new Date(),
): boolean =>
  (fieldsOf(group).has("archived") || !subject.archived) &&
  matchesFilter(group, subject, now);

/**
 * 未所属のスレッドには使わない条件の項目。所属タスクについての条件（#377）と、スレッドの状態（#472）。
 * 「未所属のスレッドを表示」をオンにするのは未所属のスレッドを一覧で見たいからなので、
 * スレッドの状態の条件でも消さない。アーカイブの条件だけを使う。
 */
export const UNASSIGNED_IGNORED_FIELDS: ReadonlySet<FilterField> =
  new Set<FilterField>([
    "environment",
    "taskStatus",
    "tag",
    "startAt",
    "threadState",
  ]);

/**
 * 未所属のスレッドに使う式（#377・#472）。未所属のスレッドに使わない条件（環境・タスクの進捗・タグ・
 * 開始日時・スレッドの状態）と、それで条件が無くなったグループを取り除く。
 * AND・OR の組み合わせや入れ子はそのまま残す。
 */
export const unassignedFilterOf = (group: FilterGroup): FilterGroup => ({
  ...group,
  rules: group.rules.flatMap((item): (FilterRule | FilterGroup)[] => {
    if (!isGroup(item)) {
      return UNASSIGNED_IGNORED_FIELDS.has(item.field) ? [] : [item];
    }
    const inner = unassignedFilterOf(item);
    return isEmptyFilter(inner) ? [] : [inner];
  }),
});

/**
 * 未所属のスレッドを出すか（#377・#472）。タスクについての条件とスレッドの状態の条件は使わず、
 * アーカイブの条件だけで決める（指定が無ければ、アーカイブしていないスレッドを出す）。
 */
export const showsUnassignedThread = (
  group: FilterGroup,
  subject: FilterSubject,
  now: Date = new Date(),
): boolean => showsThread(unassignedFilterOf(group), subject, now);

/**
 * スレッドが無くてもタスクを出すか。条件の式をタスクの値で評価する。スレッドの状態・アーカイブの条件は、
 * スレッドが無いので当てはまらないとみなす（#482。条件に入っていることだけを理由に外さない）。
 */
export const showsTaskWithoutThreads = (
  group: FilterGroup,
  subject: Pick<
    FilterSubject,
    "environmentId" | "taskStatus" | "tagIds" | "startAt"
  >,
  now: Date = new Date(),
): boolean => {
  return matchesFilter(
    group,
    {
      ...subject,
      threadState: null,
      archived: false,
      withoutThread: true,
    },
    now,
  );
};

/**
 * スレッドの状態。分岐のどれかが生成中（承認待ちを含む）なら生成中を優先する。
 * 回答が正常に終わっていれば、分岐のどれかに新しい回答の印があれば未読、無ければ既読。
 * エラー・まだ回答が無いスレッドは null。
 */
export const threadStateOf = (
  branches: readonly {
    id: string;
    status: string;
    hasSession: boolean;
  }[],
  unread: ReadonlySet<string>,
): ThreadState | null => {
  if (
    branches.some(
      (chat) =>
        chat.status === "running" || chat.status === "awaiting_approval",
    )
  ) {
    return "running";
  }
  const completed = branches.filter(
    (chat) => chat.status === "idle" && chat.hasSession,
  );
  if (completed.length === 0) return null;
  return completed.some((chat) => unread.has(chat.id)) ? "unread" : "read";
};

/** 条件を読める文にする（例: 環境 = 開発 かつ（スレッドの状態 = 回答生成中 または …））。 */
export const describeFilter = (
  group: FilterGroup,
  environments: readonly { id: string; name: string }[],
  nested = false,
  tags: readonly FilterTag[] = [],
): string => {
  const parts = group.rules.filter(isActiveItem).map((item) => {
    if (isGroup(item)) return describeFilter(item, environments, true, tags);
    const options = valueOptions(item.field, environments, tags);
    const labelOf = (value: string) =>
      options.find((option) => option.value === value)?.label ?? "（不明）";
    const label =
      item.operator === "in"
        ? ruleValues(item).map(labelOf).join("・")
        : labelOf(item.value);
    return `${FIELD_LABELS[item.field]} ${FILTER_OPERATOR_LABELS[item.operator]} ${label}`;
  });
  if (parts.length === 0) return "条件なし";
  const text = parts.join(group.combinator === "and" ? " かつ " : " または ");
  return nested && parts.length > 1 ? `（${text}）` : text;
};

/** 左ペインのタスクのまとめ方（#361）。 */
export type SidebarGrouping = "none" | "environment" | "tag";
export const SIDEBAR_GROUPINGS: readonly SidebarGrouping[] = [
  "none",
  "environment",
  "tag",
];
export const SIDEBAR_GROUPING_LABELS: Record<SidebarGrouping, string> = {
  none: "まとめない",
  environment: "環境ごと",
  tag: "タグごと",
};
export const isSidebarGrouping = (value: string): value is SidebarGrouping =>
  (SIDEBAR_GROUPINGS as readonly string[]).includes(value);
/** 既定のまとめ方（「条件なし」に戻したときのまとめ方）。 */
export const DEFAULT_SIDEBAR_GROUPING: SidebarGrouping = "environment";
/** コマンドパレットの、まとめ方を切り替える操作の別名（#537。#548 からは「タスクのグルーピング」の 2 段目で検索に使う）。 */
export const SIDEBAR_GROUPING_COMMAND_LABELS: Record<SidebarGrouping, string> =
  {
    environment: "環境ごとにまとめる",
    tag: "タグごとにまとめる",
    none: "まとめない",
  };

const isGroupingValue = (value: unknown): value is SidebarGrouping =>
  typeof value === "string" && isSidebarGrouping(value);

/** 「未所属のスレッドを表示」をオフにしているときの、条件の説明（#362）。 */
export const UNASSIGNED_HIDDEN_LABEL = "未所属のスレッドを表示しない";

/** 保存した絞り込み。 */
export type SavedFilter = {
  id: string;
  name: string;
  filter: FilterGroup;
  sort: TaskSort;
  /** 「未所属のスレッド」の行を出すか（#362）。この項目より前に保存したものは出す。 */
  showUnassigned?: boolean;
  showRoutines?: boolean;
  /**
   * 左ペインのタスクのまとめ方（#537）。この項目より前に保存したものは、読み込むときに
   * 移行時点のまとめ方（以前はブラウザに別に覚えていた）を引き継ぐ。
   */
  grouping: SidebarGrouping;
};

/** ブラウザに保存する絞り込みの状態。 */
export type FilterState = {
  /** 適用中の条件。 */
  current: FilterGroup;
  /** 左ペインのタスクの並び順。 */
  sort: TaskSort;
  /**
   * 左ペインに「未所属のスレッド」の行を出すか（#362）。条件の式とは別のフラグで、
   * オフなら条件にかかわらず行ごと外す。
   */
  showUnassigned: boolean;
  showRoutines: boolean;
  /** 左ペインのタスクのまとめ方（#361・#537）。並び順と同じく、絞り込みの設定に含めて保存する。 */
  grouping: SidebarGrouping;
  /** 適用中の条件を読み込んだ保存済みの絞り込み（無ければ undefined）。 */
  appliedId: string | undefined;
  saved: SavedFilter[];
};

const STATE_KEY = "monet.threadFilter";
// 改名前（#188）から使っている、進捗の複数選択（#195）の保存先
const LEGACY_STATUS_KEY = "cc-manabu.sidebarStatusFilter";
// 改名前（#188）の、環境ごとにまとめるか（"1" / "0"）の保存先
const LEGACY_GROUP_BY_ENVIRONMENT_KEY = "cc-manabu.sidebarGroupByEnvironment";
/** 絞り込みに含める前（#537 より前）の、まとめ方（#361）の保存先。 */
const LEGACY_GROUPING_KEY = "monet.sidebarGrouping";

/**
 * 絞り込みに含める前に、ブラウザに別に覚えていたまとめ方（#361）。まだ選んでいなければ、
 * さらに前の「環境ごとにまとめる」のオン・オフを読み替える。どちらも無ければ環境ごと。
 */
export const parseLegacyGrouping = (
  grouping: string | null,
  groupByEnvironment: string | null,
): SidebarGrouping => {
  if (grouping !== null && isSidebarGrouping(grouping)) return grouping;
  return groupByEnvironment === "0" ? "none" : DEFAULT_SIDEBAR_GROUPING;
};

const isRuleValues = (values: unknown): boolean =>
  values === undefined ||
  (Array.isArray(values) && values.every((value) => typeof value === "string"));

const isFilterGroup = (value: unknown): value is FilterGroup => {
  if (typeof value !== "object" || value === null) return false;
  const group = value as Partial<FilterGroup>;
  return (
    typeof group.id === "string" &&
    (group.combinator === "and" || group.combinator === "or") &&
    Array.isArray(group.rules) &&
    group.rules.every(
      (item) =>
        isFilterGroup(item) ||
        (typeof item === "object" &&
          item !== null &&
          typeof (item as FilterRule).id === "string" &&
          FIELDS.includes((item as FilterRule).field) &&
          FILTER_OPERATORS.includes((item as FilterRule).operator) &&
          typeof (item as FilterRule).value === "string" &&
          isRuleValues((item as FilterRule).values)),
    )
  );
};

/** 以前の進捗の複数選択を、そのどれかに当てはまる条件にする。 */
export const fromLegacyStatuses = (
  statuses: readonly TaskStatus[],
): FilterGroup =>
  statuses.length === 0
    ? emptyFilter()
    : {
        id: newId(),
        combinator: "or",
        rules: statuses.map((status) => ({
          id: newId(),
          field: "taskStatus" as const,
          operator: "=" as const,
          value: status,
        })),
      };

const parseLegacyStatuses = (raw: string | null): TaskStatus[] => {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed)
      ? TASK_STATUS_ORDER.filter((status) => parsed.includes(status))
      : [];
  } catch {
    return [];
  }
};

/**
 * 保存した状態を読む。まだ無ければ、以前の進捗の絞り込みを引き継ぐ。
 * まとめ方（#537）を持たない状態・保存済みの絞り込みには、legacyGrouping（移行時点のまとめ方）を使う。
 */
export const parseFilterState = (
  raw: string | null,
  legacyStatuses: string | null,
  legacyGrouping: SidebarGrouping = DEFAULT_SIDEBAR_GROUPING,
): FilterState => {
  try {
    const parsed = JSON.parse(raw ?? "null") as Partial<FilterState> | null;
    if (parsed !== null && isFilterGroup(parsed.current)) {
      const saved = Array.isArray(parsed.saved)
        ? parsed.saved
            .filter(
              (item) =>
                typeof item?.id === "string" &&
                typeof item.name === "string" &&
                isFilterGroup(item.filter),
            )
            .map((item) => ({
              ...item,
              sort: taskSortOf(item.sort),
              showUnassigned: item.showUnassigned !== false,
              showRoutines: item.showRoutines !== false,
              grouping: isGroupingValue(item.grouping)
                ? item.grouping
                : legacyGrouping,
            }))
        : [];
      return {
        current: parsed.current,
        sort: taskSortOf(parsed.sort),
        // 無い・不正な値は出す（これまでと同じ表示）
        showUnassigned: parsed.showUnassigned !== false,
        showRoutines: parsed.showRoutines !== false,
        grouping: isGroupingValue(parsed.grouping)
          ? parsed.grouping
          : legacyGrouping,
        appliedId: saved.some((item) => item.id === parsed.appliedId)
          ? parsed.appliedId
          : undefined,
        saved,
      };
    }
  } catch {
    // 読めなければ、以前の絞り込みから始める
  }
  return {
    current: fromLegacyStatuses(parseLegacyStatuses(legacyStatuses)),
    sort: "default",
    showUnassigned: true,
    showRoutines: true,
    grouping: legacyGrouping,
    appliedId: undefined,
    saved: [],
  };
};

export const loadFilterState = (): FilterState => {
  try {
    return parseFilterState(
      localStorage.getItem(STATE_KEY),
      localStorage.getItem(LEGACY_STATUS_KEY),
      parseLegacyGrouping(
        localStorage.getItem(LEGACY_GROUPING_KEY),
        localStorage.getItem(LEGACY_GROUP_BY_ENVIRONMENT_KEY),
      ),
    );
  } catch {
    return {
      current: emptyFilter(),
      sort: "default",
      showUnassigned: true,
      showRoutines: true,
      grouping: DEFAULT_SIDEBAR_GROUPING,
      appliedId: undefined,
      saved: [],
    };
  }
};

export const saveFilterState = (state: FilterState) => {
  try {
    localStorage.setItem(STATE_KEY, JSON.stringify(state));
  } catch {
    // 覚えられなくても絞り込みはできる
  }
};

/** 2 つの条件が同じか（id は見ない）。適用中の保存済みの絞り込みを変えたかを見分ける。 */
export const sameFilter = (a: FilterGroup, b: FilterGroup): boolean => {
  const strip = (group: FilterGroup): unknown => ({
    combinator: group.combinator,
    rules: group.rules.map((item) =>
      isGroup(item)
        ? strip(item)
        : item.operator === "in"
          ? {
              field: item.field,
              operator: item.operator,
              values: ruleValues(item),
            }
          : { field: item.field, operator: item.operator, value: item.value },
    ),
  });
  return JSON.stringify(strip(a)) === JSON.stringify(strip(b));
};

/**
 * 保存済みの絞り込みと、適用中の状態が同じか（条件・並び順・スレッドの表示設定・まとめ方）。
 * 適用中の保存済みの絞り込みを変えたか（「変更あり」）を見分ける。
 */
export const sameFilterState = (
  saved: Pick<
    SavedFilter,
    "filter" | "sort" | "showUnassigned" | "showRoutines" | "grouping"
  >,
  state: Pick<
    FilterState,
    "current" | "sort" | "showUnassigned" | "showRoutines" | "grouping"
  >,
): boolean =>
  saved.sort === state.sort &&
  saved.grouping === state.grouping &&
  (saved.showUnassigned ?? true) === state.showUnassigned &&
  (saved.showRoutines ?? true) === state.showRoutines &&
  sameFilter(saved.filter, state.current);

/**
 * 左ペインの表示が、条件なし・既定の並び順・未所属のスレッドを表示・環境ごとにまとめる、のままか
 * （まとめ方は #537 から含める）。
 */
export const isDefaultFilterState = (
  state: Pick<
    FilterState,
    "current" | "sort" | "showUnassigned" | "showRoutines" | "grouping"
  >,
): boolean =>
  isEmptyFilter(state.current) &&
  state.sort === "default" &&
  state.showUnassigned &&
  state.showRoutines &&
  state.grouping === DEFAULT_SIDEBAR_GROUPING;

/**
 * 適用中の状態が、まだ保存されていない条件か（#534）。条件なし・既定の並び順・未所属のスレッドを表示のときや、
 * 保存済みの絞り込みのどれかと条件・並び順・スレッドの表示設定が同じときは、保存済みとみなす
 * （手動で同じ条件に戻したときも）。左ペインのフィルタのアイコンの青いドットに使う。
 */
export const isUnsavedFilterState = (
  state: Pick<
    FilterState,
    | "current"
    | "sort"
    | "showUnassigned"
    | "showRoutines"
    | "grouping"
    | "saved"
  >,
): boolean =>
  !isDefaultFilterState(state) &&
  !state.saved.some((saved) => sameFilterState(saved, state));

/**
 * 保存済みの絞り込みを適用した状態（#256）。id が undefined なら「条件なし」に戻す
 * （条件・並び順・スレッドの表示設定・まとめ方を既定にする）。保存済みの並び順（#340）と
 * まとめ方（#537）も復元する。
 * 見つからない id なら、元の状態のまま返す。フィルタパネルとコマンドパレット（#439）で同じ処理を使う。
 */
export const applySavedFilter = (
  state: FilterState,
  id: string | undefined,
): FilterState => {
  if (id === undefined) {
    return {
      ...state,
      current: emptyFilter(),
      sort: "default",
      showUnassigned: true,
      showRoutines: true,
      grouping: DEFAULT_SIDEBAR_GROUPING,
      appliedId: undefined,
    };
  }
  const saved = state.saved.find((item) => item.id === id);
  if (saved === undefined) return state;
  return {
    ...state,
    current: saved.filter,
    sort: saved.sort,
    showUnassigned: saved.showUnassigned ?? true,
    showRoutines: saved.showRoutines ?? true,
    grouping: saved.grouping,
    appliedId: saved.id,
  };
};

/** 条件の中のグループ・条件を、id で書き換える（不変）。 */
export const updateIn = (
  group: FilterGroup,
  id: string,
  update: (
    item: FilterRule | FilterGroup,
  ) => FilterRule | FilterGroup | undefined,
): FilterGroup => {
  if (group.id === id) {
    const next = update(group);
    return next !== undefined && isGroup(next) ? next : group;
  }
  return {
    ...group,
    rules: group.rules.flatMap((item) => {
      if (item.id === id) {
        const next = update(item);
        return next === undefined ? [] : [next];
      }
      return isGroup(item) ? [updateIn(item, id, update)] : [item];
    }),
  };
};

/**
 * 左ペインの絞り込みで、開いている間は一覧に残すスレッド（groupId）の集合を更新する（#466）。
 *
 * - 開いた時点で条件に合っていたスレッドは、開いている間は条件に合わなくなっても残す
 * - 離れた（開いていない）スレッドは外す
 * - 絞り込みの条件が変わったときは、前の条件で残していたものを引き継がない
 */
export const nextRetainedGroupIds = (input: {
  previous: ReadonlySet<string>;
  openGroupIds: ReadonlySet<string>;
  matchedGroupIds: ReadonlySet<string>;
  filterChanged: boolean;
}): Set<string> => {
  const next = new Set<string>();
  for (const groupId of input.openGroupIds) {
    if (
      input.matchedGroupIds.has(groupId) ||
      (!input.filterChanged && input.previous.has(groupId))
    ) {
      next.add(groupId);
    }
  }
  return next;
};

export { isGroup as isFilterGroupItem };
