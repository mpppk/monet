import { z } from "zod";
import type { EvaluationSnapshot } from "./evaluation-cases.ts";

export const toolRequirements = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(200),
      input: z.json(),
    }),
  )
  .max(50);
export type ToolRequirement = z.infer<typeof toolRequirements>[number];

export const customEvaluationInput = z.object({
  history: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        text: z.string().min(1),
      }),
    )
    .optional(),
  tools: z
    .array(
      z.object({
        toolName: z.string().trim().min(1),
        input: z.json(),
        output: z.json(),
      }),
    )
    .optional(),
  omitAnswer: z.boolean().optional(),
  conditions: z
    .object({
      agent: z.enum(["claude-code", "codex", "copilot"]),
      model: z.string().trim().min(1).max(200),
    })
    .optional(),
});

export function customizeEvaluation(
  snapshot: EvaluationSnapshot,
  input: z.infer<typeof customEvaluationInput>,
): EvaluationSnapshot {
  const { history, tools, omitAnswer, conditions } = input;
  const originalAnswer = snapshot.originalAnswer.map((m) => ({
    ...m,
    text: omitAnswer ? "" : m.text,
    tools: tools ? [] : m.tools,
  }));
  if (tools?.length)
    originalAnswer.push({ role: "assistant", text: "", tools });
  const previous =
    history?.map((m) => ({ ...m, tools: [] })) ??
    snapshot.history.map((m) => (tools ? { ...m, tools: [] } : m));
  const customToolNames = tools
    ? [...new Set(tools.map((t) => t.toolName))]
    : undefined;
  const toolDefinitions = customToolNames
    ? snapshot.context.toolDefinitions?.filter((def) =>
        customToolNames.includes(def.name),
      )
    : snapshot.context.toolDefinitions;
  return {
    ...snapshot,
    history: previous,
    originalAnswer,
    ...(history || tools ? { manual: true } : {}),
    context: {
      ...snapshot.context,
      ...conditions,
      ...(customToolNames ? { tools: customToolNames } : {}),
      ...(toolDefinitions?.length
        ? { toolDefinitions }
        : { toolDefinitions: undefined }),
    },
  };
}
