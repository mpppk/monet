import { z } from "zod";

export const VISUALIZATION_SERVER = "monet_visuals";
export const VISUALIZATION_TOOL = "visualize";
export const VISUALIZATION_WIRE_NAME = `mcp__${VISUALIZATION_SERVER}__${VISUALIZATION_TOOL}`;
export const VISUALIZATION_OK = "monet-visualization:v1";

const label = z.string().trim().min(1).max(120);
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
      return data.series.every(
        (series) => series.values.length === data.categories.length,
      );
    },
    {
      message:
        "系列の値とカテゴリの数を揃え、辺には存在するノードIDを指定してください。",
    },
  );

export type Visualization = z.infer<typeof visualizationSchema>;

export const visualizationOf = (part: {
  toolName: string;
  state: string;
  input?: unknown;
  output?: unknown;
}): Visualization | undefined => {
  if (
    part.toolName !== VISUALIZATION_WIRE_NAME ||
    part.state !== "output-available" ||
    part.output !== VISUALIZATION_OK
  )
    return undefined;
  const result = visualizationSchema.safeParse(part.input);
  return result.success ? result.data : undefined;
};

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
