import {
  ChevronDown,
  ChevronRight,
  Filter,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import {
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { TagsContext } from "../lib/tags.ts";
import { TASK_SORT_LABELS, taskSortOf } from "../lib/task-sort.ts";
import {
  applySavedFilter,
  DEFAULT_SIDEBAR_GROUPING,
  describeFilter,
  emptyFilter,
  FIELD_LABELS,
  FIELDS,
  FILTER_OPERATOR_LABELS,
  FILTER_OPERATORS,
  type FilterField,
  type FilterGroup,
  type FilterRule,
  type FilterState,
  isDefaultFilterState,
  isEmptyFilter,
  isFilterGroupItem,
  isSidebarGrouping,
  isUnsavedFilterState,
  newRule,
  ruleValues,
  SIDEBAR_GROUPING_LABELS,
  SIDEBAR_GROUPINGS,
  sameFilterState,
  UNASSIGNED_HIDDEN_LABEL,
  updateIn,
  valueOptions,
} from "../lib/thread-filter.ts";
import { cn } from "../lib/utils.ts";
import { Button } from "./ui/button.tsx";

type Environments = readonly { id: string; name: string }[];

const SELECT_CLASS =
  "h-7 min-w-0 rounded-md border bg-background px-1.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** 1 つの条件（項目・比較・値）。狭い左ペインでも読めるよう、折り返して並べる。 */
const RuleEditor = ({
  rule,
  environments,
  onChange,
  onRemove,
}: {
  rule: FilterRule;
  environments: Environments;
  onChange: (rule: FilterRule) => void;
  onRemove: () => void;
}) => {
  const { tags } = useContext(TagsContext);
  const options = valueOptions(rule.field, environments, tags);
  const selected = ruleValues(rule);
  return (
    <li
      data-filter-rule
      className="flex flex-wrap items-center gap-1 rounded-md border bg-background p-1"
    >
      <select
        aria-label="項目"
        className={cn(SELECT_CLASS, "flex-1")}
        value={rule.field}
        onChange={(event) => {
          const field = event.target.value as FilterField;
          const next = { ...newRule(field, environments, tags), id: rule.id };
          // 「いずれかを含む」のまま項目を変えたら、値を選び直す（#536）
          onChange(
            rule.operator === "in"
              ? { ...next, operator: "in", values: [] }
              : next,
          );
        }}
      >
        {FIELDS.map((field) => (
          <option key={field} value={field}>
            {FIELD_LABELS[field]}
          </option>
        ))}
      </select>
      <select
        aria-label="比較"
        className={SELECT_CLASS}
        value={rule.operator}
        onChange={(event) => {
          const operator = FILTER_OPERATORS.find(
            (item) => item === event.target.value,
          );
          if (operator === undefined || operator === rule.operator) return;
          if (operator === "in") {
            // いま選んでいる値から始める（絞り込みの結果を変えない）
            onChange({
              ...rule,
              operator,
              values: rule.value === "" ? [] : [rule.value],
            });
            return;
          }
          const { values: _values, ...rest } = rule;
          onChange({
            ...rest,
            operator,
            value:
              rule.operator === "in"
                ? (selected[0] ?? options[0]?.value ?? "")
                : rule.value,
          });
        }}
      >
        {FILTER_OPERATORS.map((operator) => (
          <option key={operator} value={operator}>
            {FILTER_OPERATOR_LABELS[operator]}
          </option>
        ))}
      </select>
      {rule.operator !== "in" && (
        <select
          aria-label="値"
          className={cn(SELECT_CLASS, "flex-1")}
          value={rule.value}
          onChange={(event) => onChange({ ...rule, value: event.target.value })}
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      {rule.operator === "in" && <span className="flex-1" />}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        aria-label="条件を削除"
        onClick={onRemove}
      >
        <X className="size-3.5" />
      </Button>
      {rule.operator === "in" && (
        // 「いずれかを含む」（#536）は、値を複数選ぶ。選んでいない間は判定に含めない
        <fieldset
          aria-label="値"
          className="flex basis-full flex-wrap gap-x-2 gap-y-1 px-1 pb-0.5"
        >
          {options.map((option) => (
            <label
              key={option.value}
              className="flex items-center gap-1 text-xs"
            >
              <input
                type="checkbox"
                className="size-3.5 accent-primary"
                checked={selected.includes(option.value)}
                onChange={(event) =>
                  onChange({
                    ...rule,
                    // 選択肢の順にそろえる（保存した条件の比較・要約が選んだ順に左右されない）
                    values: options
                      .map((item) => item.value)
                      .filter((value) =>
                        value === option.value
                          ? event.target.checked
                          : selected.includes(value),
                      ),
                  })
                }
              />
              {option.label}
            </label>
          ))}
          {selected.length === 0 && (
            <span className="text-muted-foreground text-xs">
              値を選ぶと絞り込みます
            </span>
          )}
        </fieldset>
      )}
    </li>
  );
};

/**
 * 条件のグループ。AND（すべてに一致）・OR（いずれかに一致）を選び、条件と、
 * 1 段のグループ（例: 環境 = 開発 AND（生成中 OR 未読））を入れられる。
 */
const GroupEditor = ({
  group,
  environments,
  nested,
  onChange,
  onRemove,
}: {
  group: FilterGroup;
  environments: Environments;
  nested: boolean;
  onChange: (group: FilterGroup) => void;
  onRemove?: () => void;
}) => {
  const { tags } = useContext(TagsContext);
  const replace = (id: string, next: FilterRule | FilterGroup | undefined) =>
    onChange(updateIn(group, id, () => next));
  return (
    <div
      data-filter-group={nested ? "nested" : "root"}
      className={cn(
        "flex flex-col gap-1.5",
        nested && "rounded-md border border-dashed bg-muted/40 p-1.5",
      )}
    >
      <div className="flex items-center gap-1">
        <select
          aria-label={nested ? "グループの組み合わせ" : "条件の組み合わせ"}
          className={cn(SELECT_CLASS, "flex-1")}
          value={group.combinator}
          onChange={(event) =>
            onChange({
              ...group,
              combinator: event.target.value === "or" ? "or" : "and",
            })
          }
        >
          <option value="and">すべてに一致（AND）</option>
          <option value="or">いずれかに一致（OR）</option>
        </select>
        {onRemove !== undefined && (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            aria-label="グループを削除"
            onClick={onRemove}
          >
            <Trash2 className="size-3.5" />
          </Button>
        )}
      </div>
      {group.rules.length > 0 && (
        <ul className="flex flex-col gap-1">
          {group.rules.map((item) =>
            isFilterGroupItem(item) ? (
              <li key={item.id}>
                <GroupEditor
                  group={item}
                  environments={environments}
                  nested
                  onChange={(next) => replace(item.id, next)}
                  onRemove={() => replace(item.id, undefined)}
                />
              </li>
            ) : (
              <RuleEditor
                key={item.id}
                rule={item}
                environments={environments}
                onChange={(next) => replace(item.id, next)}
                onRemove={() => replace(item.id, undefined)}
              />
            ),
          )}
        </ul>
      )}
      <div className="flex flex-wrap gap-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 gap-1 px-2 text-xs"
          onClick={() =>
            onChange({
              ...group,
              rules: [
                ...group.rules,
                newRule("environment", environments, tags),
              ],
            })
          }
        >
          <Plus className="size-3.5" />
          {nested ? "グループに条件を追加" : "条件を追加"}
        </Button>
        {!nested && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 px-2 text-xs"
            onClick={() =>
              onChange({
                ...group,
                rules: [
                  ...group.rules,
                  {
                    ...emptyFilter(),
                    combinator: "or",
                    rules: [newRule("threadState", environments, tags)],
                  },
                ],
              })
            }
          >
            <Plus className="size-3.5" />
            グループを追加
          </Button>
        )}
      </div>
    </div>
  );
};

/** 名前を入れて決める欄（保存・名前の変更）。 */
const NameForm = ({
  label,
  submitLabel,
  initial,
  onSubmit,
  onCancel,
}: {
  label: string;
  submitLabel: string;
  initial: string;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}) => {
  const [name, setName] = useState(initial);
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim() !== "") onSubmit(name.trim());
      }}
    >
      <input
        aria-label={label}
        className="h-7 min-w-0 flex-1 rounded-md border bg-background px-2 text-xs"
        value={name}
        // biome-ignore lint/a11y/noAutofocus: 保存・名前の変更を押した直後に入力できるようにする
        autoFocus
        onChange={(event) => setName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation();
            onCancel();
          }
        }}
      />
      <Button
        type="submit"
        size="sm"
        className="h-7 px-2 text-xs"
        disabled={name.trim() === ""}
      >
        {submitLabel}
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="h-7 px-2 text-xs"
        onClick={onCancel}
      >
        キャンセル
      </Button>
    </form>
  );
};

/**
 * 左ペインの絞り込み（#256）。左ペイン上部のアイコン列の「フィルタ」から開き（#286）、条件を AND／OR で組み合わせる。
 * 保存していない条件を適用している間は、アイコンにドットを重ねる（#534）。
 * 条件は変えたその場で一覧に効き、名前を付けて複数保存して切り替えられる。
 * 保存済みの絞り込みの条件は、上書き保存・新規保存を選んだときだけ書き換える。
 */
export const ThreadFilterPanel = ({
  state,
  environments,
  onChange,
}: {
  state: FilterState;
  environments: Environments;
  onChange: (state: FilterState) => void;
}) => {
  const { tags } = useContext(TagsContext);
  const [open, setOpen] = useState(false);
  /** 条件の編集フォームを開いているか（#535）。パネルを開くたびに閉じた状態から始める。 */
  const [editing, setEditing] = useState(false);
  const formId = useId();
  const [naming, setNaming] = useState<"save" | "rename">();
  const panelId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const applied = state.saved.find((item) => item.id === state.appliedId);
  const modified = applied !== undefined && !sameFilterState(applied, state);
  const noConditions = isEmptyFilter(state.current);
  const defaultSort = state.sort === "default";
  // 未所属のスレッドを隠している間も、フィルタが効いている扱いにする（#362）
  const empty = isDefaultFilterState(state);
  // 青いドットは、適用中の条件がどの保存済みの絞り込みとも違うときだけ出す（#534）
  const unsaved = isUnsavedFilterState(state);
  const conditions = describeFilter(state.current, environments, false, tags);
  const hidden = [
    ...(state.showUnassigned ? [] : [UNASSIGNED_HIDDEN_LABEL]),
    ...(state.showRoutines ? [] : ["ルーティンのスレッドを表示しない"]),
  ];
  const summary = [...(noConditions ? [] : [conditions]), ...hidden].join("、");
  const activeSummary = [
    ...(noConditions ? [] : [conditions]),
    ...(defaultSort ? [] : [TASK_SORT_LABELS[state.sort]]),
    ...hidden,
    ...(state.grouping === DEFAULT_SIDEBAR_GROUPING
      ? []
      : [`まとめ方: ${SIDEBAR_GROUPING_LABELS[state.grouping]}`]),
  ].join("、");
  const name =
    applied === undefined
      ? empty
        ? undefined
        : activeSummary
      : `${applied.name}${modified ? "（変更あり）" : ""}`;

  const close = (restoreFocus: boolean) => {
    setOpen(false);
    setNaming(undefined);
    if (restoreFocus) triggerRef.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    // パネルの外を押したら閉じる
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setNaming(undefined);
      }
    };
    // 保存したあとなど、パネルの外にフォーカスがあっても Escape で閉じる
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(false);
      setNaming(undefined);
      triggerRef.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const setCurrent = (current: FilterGroup) => onChange({ ...state, current });
  const apply = (id: string) =>
    onChange(applySavedFilter(state, id === "" ? undefined : id));

  const label = name === undefined ? "フィルタ" : `フィルタ（適用中: ${name}）`;
  let actions: ReactNode;
  if (naming === "save") {
    actions = (
      <NameForm
        label="絞り込みの名前"
        submitLabel="保存"
        initial=""
        onCancel={() => setNaming(undefined)}
        onSubmit={(newName) => {
          const id = crypto.randomUUID();
          onChange({
            ...state,
            saved: [
              ...state.saved,
              {
                id,
                name: newName,
                filter: state.current,
                sort: state.sort,
                showUnassigned: state.showUnassigned,
                showRoutines: state.showRoutines,
                grouping: state.grouping,
              },
            ],
            appliedId: id,
          });
          setNaming(undefined);
        }}
      />
    );
  } else if (naming === "rename" && applied !== undefined) {
    actions = (
      <NameForm
        label="絞り込みの新しい名前"
        submitLabel="変更"
        initial={applied.name}
        onCancel={() => setNaming(undefined)}
        onSubmit={(newName) => {
          onChange({
            ...state,
            saved: state.saved.map((item) =>
              item.id === applied.id ? { ...item, name: newName } : item,
            ),
          });
          setNaming(undefined);
        }}
      />
    );
  } else {
    actions = (
      <div className="flex flex-wrap gap-1">
        {applied !== undefined && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-7 px-2 text-xs"
            disabled={!modified}
            onClick={() =>
              onChange({
                ...state,
                saved: state.saved.map((item) =>
                  item.id === applied.id
                    ? {
                        ...item,
                        filter: state.current,
                        sort: state.sort,
                        showUnassigned: state.showUnassigned,
                        showRoutines: state.showRoutines,
                        grouping: state.grouping,
                      }
                    : item,
                ),
              })
            }
          >
            上書き保存
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-7 px-2 text-xs"
          disabled={empty}
          onClick={() => setNaming("save")}
        >
          名前を付けて保存
        </Button>
        {applied !== undefined && (
          <>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-xs"
              onClick={() => setNaming("rename")}
            >
              名前を変更
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-destructive text-xs"
              onClick={() =>
                onChange({
                  ...state,
                  saved: state.saved.filter((item) => item.id !== applied.id),
                  appliedId: undefined,
                })
              }
            >
              削除
            </Button>
          </>
        )}
      </div>
    );
  }

  return (
    // パネルは左ペイン上部のアイコン列（relative）の下に出す
    <div ref={rootRef}>
      <Button
        ref={triggerRef}
        variant={open ? "secondary" : "ghost"}
        size="icon"
        className="relative"
        aria-label={label}
        title={label}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-filter-active={empty ? undefined : ""}
        onClick={() => {
          if (open) {
            close(false);
            return;
          }
          setEditing(false);
          setOpen(true);
        }}
      >
        <Filter />
        {unsaved && (
          // 保存していない条件を適用している間は、アイコンに小さなドットを重ねる（#286・#534）
          <span
            aria-hidden
            data-testid="filter-dot"
            className="absolute top-1.5 right-1.5 size-2 rounded-full bg-sky-500 ring-2 ring-sidebar"
          />
        )}
      </Button>
      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label="絞り込み"
          className="absolute top-full left-2 z-50 flex w-[min(24rem,calc(100vw-1rem))] flex-col gap-2 rounded-md border bg-background p-2 shadow-md"
        >
          <label className="flex items-center gap-1.5 text-xs">
            <span className="shrink-0 text-muted-foreground">
              保存した絞り込み
            </span>
            <select
              className={cn(SELECT_CLASS, "flex-1")}
              value={applied?.id ?? ""}
              onChange={(event) => apply(event.target.value)}
            >
              <option value="">条件なし</option>
              {state.saved.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
            {modified && (
              <span className="shrink-0 text-muted-foreground">変更あり</span>
            )}
          </label>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-7 gap-1 self-start px-2 text-xs"
            aria-expanded={editing}
            aria-controls={editing ? formId : undefined}
            onClick={() => {
              setEditing(!editing);
              setNaming(undefined);
            }}
          >
            {editing ? (
              <ChevronDown className="size-3.5" />
            ) : (
              <ChevronRight className="size-3.5" />
            )}
            条件を編集
          </Button>
          {editing && (
            // 条件・並び順・まとめ方・スレッドの表示設定・保存は、開いたときだけ出す（#535）。
            // 閉じても適用中の条件と未保存の変更は state に残る
            <div id={formId} className="flex flex-col gap-2">
              <label className="flex items-center gap-1.5 text-xs">
                <span className="shrink-0 text-muted-foreground">並び順</span>
                <select
                  className={cn(SELECT_CLASS, "flex-1")}
                  value={state.sort}
                  onChange={(event) =>
                    onChange({ ...state, sort: taskSortOf(event.target.value) })
                  }
                >
                  {Object.entries(TASK_SORT_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-xs">
                <span className="shrink-0 text-muted-foreground">まとめ方</span>
                <select
                  className={cn(SELECT_CLASS, "flex-1")}
                  value={state.grouping}
                  onChange={(event) => {
                    if (isSidebarGrouping(event.target.value)) {
                      onChange({ ...state, grouping: event.target.value });
                    }
                  }}
                >
                  {SIDEBAR_GROUPINGS.map((value) => (
                    <option key={value} value={value}>
                      {SIDEBAR_GROUPING_LABELS[value]}
                    </option>
                  ))}
                </select>
              </label>
              <label
                className="flex items-center gap-1.5 text-xs"
                title="未所属のスレッドには、スレッドのアーカイブ以外の条件を使いません"
              >
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={state.showUnassigned}
                  onChange={(event) =>
                    onChange({ ...state, showUnassigned: event.target.checked })
                  }
                />
                未所属のスレッドを表示
              </label>
              <label className="flex items-center gap-1.5 text-xs">
                <input
                  type="checkbox"
                  className="size-3.5 accent-primary"
                  checked={state.showRoutines}
                  onChange={(event) =>
                    onChange({ ...state, showRoutines: event.target.checked })
                  }
                />
                ルーティンのスレッドを表示
              </label>
              {!empty && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-7 self-start px-2 text-xs"
                  onClick={() => apply("")}
                >
                  <X className="size-3.5" />
                  {defaultSort &&
                  state.showUnassigned &&
                  state.showRoutines &&
                  state.grouping === DEFAULT_SIDEBAR_GROUPING
                    ? "条件なしに戻す"
                    : "条件と表示の設定をリセット"}
                </Button>
              )}
              <GroupEditor
                group={state.current}
                environments={environments}
                nested={false}
                onChange={setCurrent}
              />
              <p className="text-muted-foreground text-xs">
                {noConditions && hidden.length === 0
                  ? "条件を追加すると、左ペインのスレッドを絞り込みます。アーカイブしたスレッドは、アーカイブの条件を指定したときに出ます。"
                  : summary}
              </p>
              <div className="border-t pt-2">{actions}</div>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
