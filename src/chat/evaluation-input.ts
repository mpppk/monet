import { z } from "zod";
import type { EvaluationSnapshot } from "./evaluation-cases.ts";

export const toolMatchMode = z.enum(["exact", "name", "fields"]);
export type ToolMatchMode = z.infer<typeof toolMatchMode>;

export const toolMatchFields = z
  .array(z.string().trim().min(1).max(200))
  .max(50);

/** 照合設定を正規化する（既定の exact は省略し、name では matchFields を落とす）。 */
export const normalizeToolMatch = (
  match: ToolMatchMode | undefined,
  matchFields: readonly string[] | undefined,
): { match?: ToolMatchMode; matchFields?: string[] } => {
  if (!match || match === "exact") return {};
  if (match === "name") return { match: "name" };
  const fields = [
    ...new Set((matchFields ?? []).map((f) => f.trim()).filter(Boolean)),
  ];
  return { match: "fields", matchFields: fields };
};

const validateMatch = (
  value: {
    input?: unknown;
    match?: ToolMatchMode;
    matchFields?: string[];
  },
  ctx: z.RefinementCtx,
) => {
  const mode = value.match ?? "exact";
  if (mode !== "name" && value.input === undefined) {
    ctx.addIssue({
      code: "custom",
      path: ["input"],
      message: "入力 JSON を指定してください。",
    });
  }
  if (mode === "fields" && !value.matchFields?.length) {
    ctx.addIssue({
      code: "custom",
      path: ["matchFields"],
      message: "照合する項目を 1 つ以上指定してください。",
    });
  }
};

export const toolRequirement = z
  .object({
    name: z.string().trim().min(1).max(200),
    input: z.json().optional(),
    match: toolMatchMode.optional(),
    matchFields: toolMatchFields.optional(),
  })
  .superRefine(validateMatch);

export const toolRequirements = z.array(toolRequirement).max(50);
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
      z
        .object({
          toolName: z.string().trim().min(1),
          input: z.json().optional(),
          output: z.json(),
          match: toolMatchMode.optional(),
          matchFields: toolMatchFields.optional(),
        })
        .superRefine(validateMatch),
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
  const normalizedTools = tools?.map(
    ({ toolName, input: toolInput, output, match, matchFields }) => ({
      toolName,
      ...(toolInput === undefined ? {} : { input: toolInput }),
      output,
      ...normalizeToolMatch(match, matchFields),
    }),
  );
  const originalAnswer = snapshot.originalAnswer.map((m) => ({
    ...m,
    text: omitAnswer ? "" : m.text,
    tools: normalizedTools ? [] : m.tools,
  }));
  if (normalizedTools?.length)
    originalAnswer.push({
      role: "assistant",
      text: "",
      tools: normalizedTools,
    });
  const previous =
    history?.map((m) => ({ ...m, tools: [] })) ??
    snapshot.history.map((m) => (normalizedTools ? { ...m, tools: [] } : m));
  const customToolNames = normalizedTools
    ? [...new Set(normalizedTools.map((t) => t.toolName))]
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
    ...(history || normalizedTools ? { manual: true } : {}),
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
