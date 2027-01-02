import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { placeVisualization } from "../wiki/relation-placement.ts";
import {
  VISUALIZATION_SERVER,
  VISUALIZATION_TOOL,
  visualizationOutput,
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
        "Show an inline visual only when the user explicitly asks for a chart, diagram, relation graph, or visualization. Give a brief introduction, call this tool, then explain the result. Use bar or line with categories, series {name, values}, and optional unit; flow with nodes {id, label} and edges {from, to}; or relation with nodes {id, label, x?, y?, group?, frame?, description?, evidence?, inferred?} and edges {id?, from, to, label?, group?, description?, evidence?, inferred?} for interactive relationship or architecture diagrams. In relation, items sharing a group name get the same color with a legend (at most 6 groups), nodes sharing a frame name are enclosed in one labeled box like a Mermaid subgraph, and description is shown in a side panel when the user clicks the item, so keep labels short and put details there. Omit x and y unless the user asks for specific positions; nodes and boxes are arranged automatically without overlapping. Do not invent values.",
        {
          kind: z.enum(["bar", "line", "flow", "relation"]),
          title: z.string(),
          categories: z.array(z.string()).optional(),
          series: z
            .array(z.object({ name: z.string(), values: z.array(z.number()) }))
            .optional(),
          unit: z.string().optional(),
          nodes: z
            .array(
              z.object({
                id: z.string(),
                label: z.string(),
                x: z.number().optional(),
                y: z.number().optional(),
                group: z.string().optional(),
                frame: z.string().optional(),
                description: z.string().optional(),
                evidence: z
                  .array(z.object({ noteId: z.string(), quote: z.string() }))
                  .optional(),
                inferred: z.boolean().optional(),
              }),
            )
            .optional(),
          edges: z
            .array(
              z.object({
                id: z.string().optional(),
                from: z.string(),
                to: z.string(),
                label: z.string().optional(),
                group: z.string().optional(),
                description: z.string().optional(),
                evidence: z
                  .array(z.object({ noteId: z.string(), quote: z.string() }))
                  .optional(),
                inferred: z.boolean().optional(),
              }),
            )
            .optional(),
        },
        async (input) => {
          const result = visualizationSchema.safeParse(input);
          return result.success
            ? {
                content: [
                  {
                    type: "text",
                    text: visualizationOutput(
                      result.data,
                      await placeVisualization(result.data),
                    ),
                  },
                ],
              }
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
