import {
  type FilterGroup,
  type FilterRule,
  isFilterGroupItem,
  updateIn,
} from "./thread-filter.ts";

/** beforeId は移動先グループの直下にある項目。null は末尾。 */
export type FilterRuleDestination = {
  groupId: string;
  beforeId: string | null;
};

export const filterGroups = (root: FilterGroup): FilterGroup[] => [
  root,
  ...root.rules.flatMap((item) =>
    isFilterGroupItem(item) ? filterGroups(item) : [],
  ),
];

/** 元ツリーを変更せず、条件を一度の更新で移動する。不正な移動先なら何もしない。 */
export const moveFilterRule = (
  root: FilterGroup,
  ruleId: string,
  destination: FilterRuleDestination,
): FilterGroup => {
  const groups = filterGroups(root);
  const sourceGroups = groups.filter((group) =>
    group.rules.some((item) => !isFilterGroupItem(item) && item.id === ruleId),
  );
  const targets = groups.filter((group) => group.id === destination.groupId);
  if (sourceGroups.length !== 1 || targets.length !== 1) return root;
  const source = sourceGroups[0];
  const target = targets[0];
  if (source === undefined || target === undefined) return root;
  const rule = source.rules.find(
    (item): item is FilterRule =>
      item.id === ruleId && !isFilterGroupItem(item),
  );
  if (rule === undefined) return root;
  const index =
    destination.beforeId === null
      ? target.rules.length
      : target.rules.findIndex((item) => item.id === destination.beforeId);
  if (index < 0) return root;
  if (source.id === target.id) {
    const sourceIndex = source.rules.indexOf(rule);
    if (sourceIndex === index || sourceIndex + 1 === index) return root;
  }
  const removed = updateIn(root, source.id, (item) =>
    isFilterGroupItem(item)
      ? { ...item, rules: item.rules.filter((entry) => entry !== rule) }
      : item,
  );
  return updateIn(removed, target.id, (item) => {
    if (!isFilterGroupItem(item)) return item;
    const insertionIndex =
      destination.beforeId === null
        ? item.rules.length
        : item.rules.findIndex((entry) => entry.id === destination.beforeId);
    if (insertionIndex < 0) return item;
    const rules = [...item.rules];
    rules.splice(insertionIndex, 0, rule);
    return { ...item, rules };
  });
};

const combinatorLabel = (group: FilterGroup) =>
  group.combinator === "and" ? "AND" : "OR";

/** ドラッグしなくても同じ挿入位置を選べる。グループの階層は番号で区別する。 */
export const filterRuleDestinations = (root: FilterGroup) => {
  const collect = (
    group: FilterGroup,
    label: string,
  ): { destination: FilterRuleDestination; label: string }[] => [
    ...group.rules.map((item, index) => ({
      destination: { groupId: group.id, beforeId: item.id },
      label: `${label}: ${index + 1}番目の前`,
    })),
    {
      destination: { groupId: group.id, beforeId: null },
      label: `${label}: 末尾`,
    },
    ...group.rules.flatMap((item, index) =>
      isFilterGroupItem(item)
        ? collect(
            item,
            `${label} / グループ${index + 1}（${combinatorLabel(item)}）`,
          )
        : [],
    ),
  ];
  return collect(root, `ルート（${combinatorLabel(root)}）`);
};
