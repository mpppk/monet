import { z } from "zod";

export const VISUALIZATION_SERVER = "monet_visuals";
export const VISUALIZATION_TOOL = "visualize";
export const VISUALIZATION_WIRE_NAME = `mcp__${VISUALIZATION_SERVER}__${VISUALIZATION_TOOL}`;
export const VISUALIZATION_OK = "monet-visualization:v1";
/** 座標の無い関係図を配置した結果。作ったときの位置で表示し続けるため、ツールの結果に残す。 */
const VISUALIZATION_PLACED = "monet-visualization:v2 positions=";
export const RELATION_GROUP_MAX = 40;
export const RELATION_DESCRIPTION_MAX = 1000;
export const RELATION_FRAME_MAX = 80;

const label = z.string().trim().min(1).max(120);
const relationTitle = z.string().trim().min(1).max(200);
const relationId = z.string().min(1).max(100);
const relationCoordinate = z.number().int().min(0).max(12_000);
const relationGroup = z
  .string()
  .trim()
  .min(1)
  .max(RELATION_GROUP_MAX)
  .describe(
    "Category name. Items sharing a group get the same color, explained in a legend. Use at most 6 distinct groups.",
  );
const relationDescription = z
  .string()
  .trim()
  .min(1)
  .max(RELATION_DESCRIPTION_MAX)
  .describe(
    "Details shown in a side panel when the user clicks the item. Put text that does not fit in the label here.",
  );
const relationFrame = z
  .string()
  .trim()
  .min(1)
  .max(RELATION_FRAME_MAX)
  .describe(
    "Title of the labeled box around this node, like a Mermaid subgraph. Nodes with the same frame are enclosed together. Omit it for nodes outside any box.",
  );
const relationCitationSchema = z.strictObject({
  noteId: relationId,
  quote: z.string().min(1).max(2000),
});
export const relationNodeSchema = z.strictObject({
  id: relationId,
  label: z.string().trim().min(1).max(200),
  x: relationCoordinate.optional(),
  y: relationCoordinate.optional(),
  group: relationGroup.optional(),
  frame: relationFrame.optional(),
  description: relationDescription.optional(),
  evidence: z.array(relationCitationSchema).max(8).optional(),
  inferred: z.boolean().optional(),
});
export const relationEdgeSchema = z.strictObject({
  id: relationId.optional(),
  from: relationId,
  to: relationId,
  label: z.string().max(200).optional(),
  group: relationGroup.optional(),
  description: relationDescription.optional(),
  evidence: z.array(relationCitationSchema).max(8).optional(),
  inferred: z.boolean().optional(),
});
const chartFields = {
  categories: z.array(label).min(1).max(40),
  series: z
    .array(
      z.strictObject({
        name: label,
        values: z.array(z.number().min(-1e15).max(1e15)).min(1).max(40),
      }),
    )
    .min(1)
    .max(6),
  unit: label.optional(),
};

export const visualizationSchema = z
  .discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("bar"), title: label, ...chartFields }),
    z.strictObject({ kind: z.literal("line"), title: label, ...chartFields }),
    z.strictObject({
      kind: z.literal("flow"),
      title: label,
      nodes: z
        .array(z.strictObject({ id: label, label }))
        .min(1)
        .max(30),
      edges: z.array(z.strictObject({ from: label, to: label })).max(60),
    }),
    z.strictObject({
      kind: z.literal("relation"),
      title: relationTitle,
      nodes: z.array(relationNodeSchema).min(1).max(150),
      edges: z.array(relationEdgeSchema).max(150),
    }),
  ])
  .refine(
    (data) => {
      if (data.kind === "flow") {
        const ids = new Set(data.nodes.map((node) => node.id));
        return (
          ids.size === data.nodes.length &&
          data.edges.every((edge) => ids.has(edge.from) && ids.has(edge.to))
        );
      }
      if (data.kind === "relation") {
        if (data.nodes.length + data.edges.length > 150) return false;
        const nodeIds = new Set(data.nodes.map((node) => node.id));
        if (nodeIds.size !== data.nodes.length) return false;
        const allIds = new Set(nodeIds);
        for (const edge of data.edges) {
          if (!nodeIds.has(edge.from) || !nodeIds.has(edge.to)) return false;
          if (edge.id !== undefined) {
            if (allIds.has(edge.id)) return false;
            allIds.add(edge.id);
          }
        }
        return true;
      }
      return data.series.every(
        (series) => series.values.length === data.categories.length,
      );
    },
    {
      message:
        "系列の値とカテゴリの数を揃え、辺には存在するノードIDと重複しない要素IDを指定してください。",
    },
  );

export type Visualization = z.infer<typeof visualizationSchema>;
export type RelationVisualization = Extract<
  Visualization,
  { kind: "relation" }
>;
export type RelationCitation = z.infer<typeof relationCitationSchema>;
type RelationItemFields = {
  id: string;
  label: string;
  evidence: RelationCitation[];
  inferred: boolean;
  /** 色分けの分類。図だけが持ち、ノートとは同期しない。 */
  group?: string | undefined;
  /** 選んだときに見せる説明。図だけが持ち、ノートとは同期しない。 */
  description?: string | undefined;
};
export type RelationItem =
  | (RelationItemFields & {
      kind: "node";
      x?: number | undefined;
      y?: number | undefined;
      /** ノードを囲む枠の名前。同じ名前のノードを 1 つの枠で囲む。色分けの分類とは別。 */
      frame?: string | undefined;
    })
  | (RelationItemFields & { kind: "edge"; from: string; to: string });

/** 空の分類・説明は「無し」として省く。 */
const relationDetails = ({
  group,
  description,
}: {
  group?: string | undefined;
  description?: string | undefined;
}) => ({
  ...(group?.trim() ? { group } : {}),
  ...(description?.trim() ? { description } : {}),
});

/** relation 形式の図データを関係図キャンバスの要素配列へ変換する。 */
export const relationToGraphItems = (
  data: RelationVisualization,
): RelationItem[] => {
  const usedIds = new Set<string>();
  const nodes: RelationItem[] = data.nodes.map((node) => {
    usedIds.add(node.id);
    return {
      kind: "node",
      id: node.id,
      label: node.label,
      evidence: node.evidence ?? [],
      inferred: node.inferred ?? false,
      ...(node.x !== undefined ? { x: node.x } : {}),
      ...(node.y !== undefined ? { y: node.y } : {}),
      ...relationDetails(node),
      ...(node.frame?.trim() ? { frame: node.frame } : {}),
    };
  });
  for (const edge of data.edges) {
    if (edge.id !== undefined) usedIds.add(edge.id);
  }
  let autoIndex = 0;
  const nextEdgeId = () => {
    while (usedIds.has(`e${autoIndex}`)) autoIndex += 1;
    const id = `e${autoIndex}`;
    usedIds.add(id);
    autoIndex += 1;
    return id;
  };
  const edges: RelationItem[] = data.edges.map((edge) => ({
    kind: "edge",
    id: edge.id ?? nextEdgeId(),
    from: edge.from,
    to: edge.to,
    label: edge.label ?? "",
    evidence: edge.evidence ?? [],
    inferred: edge.inferred ?? false,
    ...relationDetails(edge),
  }));
  return [...nodes, ...edges];
};

/** 関係図キャンバスの要素配列を relation 形式の図データへ変換する。 */
export const graphItemsToRelation = (
  title: string,
  items: readonly RelationItem[],
): RelationVisualization => ({
  kind: "relation",
  title,
  nodes: items.flatMap((item) =>
    item.kind === "node"
      ? [
          {
            id: item.id,
            label: item.label,
            ...(item.x !== undefined ? { x: item.x } : {}),
            ...(item.y !== undefined ? { y: item.y } : {}),
            ...relationDetails(item),
            ...(item.frame?.trim() ? { frame: item.frame } : {}),
            ...(item.evidence.length > 0 ? { evidence: item.evidence } : {}),
            ...(item.inferred ? { inferred: true } : {}),
          },
        ]
      : [],
  ),
  edges: items.flatMap((item) =>
    item.kind === "edge"
      ? [
          {
            id: item.id,
            from: item.from,
            to: item.to,
            ...(item.label !== "" ? { label: item.label } : {}),
            ...relationDetails(item),
            ...(item.evidence.length > 0 ? { evidence: item.evidence } : {}),
            ...(item.inferred ? { inferred: true } : {}),
          },
        ]
      : [],
  ),
});

const visualizationPartSchema = z.object({
  type: z.literal("dynamic-tool"),
  toolCallId: z.string(),
  toolName: z.string(),
  state: z.string(),
  input: z.unknown(),
  output: z.unknown(),
});

export const visualizationOf = (part: {
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
}): Visualization | undefined => {
  if (
    part.toolName !== VISUALIZATION_WIRE_NAME ||
    part.state !== "output-available" ||
    typeof part.output !== "string"
  )
    return undefined;
  const placed = part.output.startsWith(VISUALIZATION_PLACED);
  if (!placed && part.output !== VISUALIZATION_OK) return undefined;
  const result = visualizationSchema.safeParse(part.input);
  if (!result.success) return undefined;
  if (!placed || result.data.kind !== "relation") return result.data;
  const positions = part.output
    .slice(VISUALIZATION_PLACED.length)
    .split(";")
    .map((point) => point.split(",").map(Number));
  const withPositions = visualizationSchema.safeParse({
    ...result.data,
    nodes: result.data.nodes.map((node, index) => ({
      ...node,
      x: positions[index]?.[0],
      y: positions[index]?.[1],
    })),
  });
  return withPositions.success ? withPositions.data : result.data;
};

/** visualize ツールの結果。placed は、座標の無いノードを配置した後の図。 */
export const visualizationOutput = (
  input: Visualization,
  placed: Visualization,
): string =>
  input.kind === "relation" &&
  placed.kind === "relation" &&
  input.nodes.some(({ x, y }) => x === undefined || y === undefined)
    ? `${VISUALIZATION_PLACED}${placed.nodes.map(({ x, y }) => `${x},${y}`).join(";")}`
    : VISUALIZATION_OK;

/** メッセージの parts から、会話に表示している図を順に取り出す。 */
export const visualizationsIn = (
  parts: readonly unknown[],
): { toolCallId: string; data: Visualization }[] =>
  parts.flatMap((part) => {
    const parsed = visualizationPartSchema.safeParse(part);
    if (!parsed.success) return [];
    const data = visualizationOf(parsed.data);
    return data === undefined
      ? []
      : [{ toolCallId: parsed.data.toolCallId, data }];
  });

/** Mermaid にモデルが選んだ構文は渡さず、ノードの文言だけを文字参照にする。 */
export const flowMermaid = (flow: Extract<Visualization, { kind: "flow" }>) => {
  const indices = new Map(flow.nodes.map((node, index) => [node.id, index]));
  return [
    "flowchart TD",
    ...flow.nodes.map((node, index) => {
      const text = node.label.replace(/[^\p{L}\p{N} ]/gu, (char) =>
        /\s/u.test(char) ? " " : `#${char.codePointAt(0)};`,
      );
      return `n${index}["${text}"]`;
    }),
    ...flow.edges.map(
      ({ from, to }) => `n${indices.get(from)} --> n${indices.get(to)}`,
    ),
  ].join("\n");
};
