import type { RelationItem } from "../../chat/visualization.ts";

export type RelationReach = {
  /** target 自身と、線を矢印の向きにたどって target に着くノード。 */
  nodes: ReadonlySet<string>;
  /** その経路に含まれる線。 */
  edges: ReadonlySet<string>;
};

/** 矢印を逆にたどり、target に直接・間接に着くノードと線を集める。図に無いノードなら undefined。 */
export const relationReach = (
  items: readonly RelationItem[],
  target: string | undefined,
): RelationReach | undefined => {
  const known = new Set<string>();
  const incoming = new Map<string, { id: string; from: string }[]>();
  for (const item of items) {
    if (item.kind === "node") {
      known.add(item.id);
      continue;
    }
    const edges = incoming.get(item.to);
    if (edges) edges.push(item);
    else incoming.set(item.to, [item]);
  }
  if (target === undefined || !known.has(target)) return;
  const nodes = new Set([target]);
  const edges = new Set<string>();
  // Set は反復中に足した要素も順に返すので、循環があっても各ノードを 1 度だけたどる。
  for (const id of nodes)
    for (const edge of incoming.get(id) ?? []) {
      if (!known.has(edge.from)) continue;
      edges.add(edge.id);
      nodes.add(edge.from);
    }
  return { nodes, edges };
};
