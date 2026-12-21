import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import {
  VISUALIZATION_OK,
  VISUALIZATION_SERVER,
  VISUALIZATION_TOOL,
  visualizationSchema,
} from "./visualization.ts";

export const createVisualizationServer = () =>
  createSdkMcpServer({
    name: VISUALIZATION_SERVER,
    version: "1.0.0",
    alwaysLoad: true,
    tools: [
      tool(
        VISUALIZATION_TOOL,
        "Show an inline visual only when the user explicitly asks for a chart, diagram, or visualization. Give a brief introduction, call this tool, then explain the result. Use bar or line with categories, series {name, values}, and optional unit, or flow with nodes {id, label} and edges {from, to}. Do not invent values.",
        {
          kind: z.enum(["bar", "line", "flow"]),
          title: z.string(),
          categories: z.array(z.string()).optional(),
          series: z
            .array(z.object({ name: z.string(), values: z.array(z.number()) }))
            .optional(),
          unit: z.string().optional(),
          nodes: z
            .array(z.object({ id: z.string(), label: z.string() }))
            .optional(),
          edges: z
            .array(z.object({ from: z.string(), to: z.string() }))
            .optional(),
        },
        async (input) => {
          const result = visualizationSchema.safeParse(input);
          return result.success
            ? { content: [{ type: "text", text: VISUALIZATION_OK }] }
            : {
                isError: true,
                content: [
                  {
                    type: "text",
                    text: `Invalid visualization: ${result.error.issues[0]?.message ?? "invalid data"}`,
                  },
                ],
              };
        },
        { annotations: { readOnlyHint: true, openWorldHint: false } },
      ),
    ],
  });
