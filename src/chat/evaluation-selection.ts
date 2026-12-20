import { z } from "zod";
import type { EvaluationSnapshot, EvaluationTool } from "./evaluation-cases.ts";
import {
  normalizeToolMatch,
  type ToolMatchMode,
  toolMatchFields,
  toolMatchMode,
} from "./evaluation-input.ts";

export const MAX_CASE_CHARACTERS = 100_000;

export const toolMatchOverride = z
  .object({
    scope: z.enum(["history", "answer"]),
    number: z.number().int().positive(),
    match: toolMatchMode,
    matchFields: toolMatchFields.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.match === "fields" && !value.matchFields?.length) {
      ctx.addIssue({
        code: "custom",
        path: ["matchFields"],
        message: "照合する項目を 1 つ以上指定してください。",
      });
    }
  });

export const selectionSchema = z.object({
  turns: z.array(z.number().int().positive()).default([]),
  tools: z.array(z.number().int().positive()).default([]),
  answerTools: z.array(z.number().int().positive()).optional(),
  toolMatches: z.array(toolMatchOverride).max(200).optional(),
});

const inputKeysOf = (input: EvaluationTool["input"]): string[] => {
  if (!input || typeof input !== "object" || Array.isArray(input)) return [];
  return Object.keys(input).slice(0, 30);
};

export type EvaluationToolScopeOption = {
  number: number;
  name: string;
  match: ToolMatchMode;
  matchFields: string[];
  inputKeys: string[];
};

const applyToolMatch = (
  tool: EvaluationTool,
  override: z.infer<typeof toolMatchOverride> | undefined,
): EvaluationTool => {
  if (!override) return tool;
  const { match: _m, matchFields: _f, ...rest } = tool;
  return {
    ...rest,
    ...normalizeToolMatch(override.match, override.matchFields),
  };
};

export function selectEvaluationContent(
  snapshot: EvaluationSnapshot,
  selection: z.input<typeof selectionSchema> = {},
) {
  const turns = new Set(selection.turns);
  const tools = new Set(selection.tools);
  const answerTools = selection.answerTools && new Set(selection.answerTools);
  const matchMap = new Map(
    (selection.toolMatches ?? []).map((entry) => [
      `${entry.scope}:${entry.number}`,
      entry,
    ]),
  );
  const historyOptions: {
    number: number;
    text: string;
    tools: EvaluationToolScopeOption[];
  }[] = [];
  const answerOptions: EvaluationToolScopeOption[] = [];
  let call = 0;
  const history = snapshot.history.flatMap((message) => {
    if (message.role === "user" || !historyOptions.length)
      historyOptions.push({
        number: historyOptions.length + 1,
        text: message.text.slice(0, 120),
        tools: [],
      });
    const turn = historyOptions.at(-1);
    if (!turn) return [];
    const selected = message.tools.flatMap((tool) => {
      const number = ++call;
      turn.tools.push({
        number,
        name: tool.toolName,
        match: tool.match ?? "exact",
        matchFields: tool.matchFields ?? [],
        inputKeys: inputKeysOf(tool.input),
      });
      return tools.has(number)
        ? [applyToolMatch(tool, matchMap.get(`history:${number}`))]
        : [];
    });
    return turns.has(turn.number) ? [{ ...message, tools: selected }] : [];
  });
  const originalAnswer = snapshot.originalAnswer.map((message) => ({
    ...message,
    tools: message.tools.flatMap((tool) => {
      const number = answerOptions.length + 1;
      answerOptions.push({
        number,
        name: tool.toolName,
        match: tool.match ?? "exact",
        matchFields: tool.matchFields ?? [],
        inputKeys: inputKeysOf(tool.input),
      });
      return !answerTools || answerTools.has(number)
        ? [applyToolMatch(tool, matchMap.get(`answer:${number}`))]
        : [];
    }),
  }));
  return {
    snapshot: { ...snapshot, history, originalAnswer },
    historyOptions,
    answerOptions,
  };
}
