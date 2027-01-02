import type { RelationItem } from "../../chat/visualization.ts";

/** styles.css の --relation-group-1〜6。どの 2 色を並べても色覚によらず見分けられる組にしている。 */
const COLORS = 6;
/** 7 つ目からは見分けられる色を割り当てられないので、分類なしの線と同じ色にする。 */
const OVERFLOW = "var(--muted-foreground)";

export type RelationGroup = { name: string; color: string };

/** 分類を最初に出てくる順に並べ、色を割り当てる。保存で線がノードの後ろに移っても変わらないよう、ノードを先に見る。 */
export const relationGroups = (
  items: readonly Pick<RelationItem, "kind" | "group">[],
): RelationGroup[] => {
  const names = (["node", "edge"] as const).flatMap((kind) =>
    items.flatMap((item) => {
      const name = item.kind === kind ? item.group?.trim() : undefined;
      return name ? [name] : [];
    }),
  );
  return [...new Set(names)].map((name, index) => ({
    name,
    color: index < COLORS ? `var(--relation-group-${index + 1})` : OVERFLOW,
  }));
};

export const relationGroupColor = (
  groups: readonly RelationGroup[],
  name: string | undefined,
) => groups.find((group) => group.name === name?.trim())?.color;
