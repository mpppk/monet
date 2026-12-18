import { z } from "zod";
import type { EvaluationSnapshot } from "./evaluation-cases.ts";

export const MAX_CASE_CHARACTERS = 100_000;
export const selectionSchema = z.object({
  turns: z.array(z.number().int().positive()).default([]),
  tools: z.array(z.number().int().positive()).default([]),
  answerTools: z.array(z.number().int().positive()).optional(),
});

export function selectEvaluationContent(
  snapshot: EvaluationSnapshot,
  selection: z.input<typeof selectionSchema> = {},
) {
  const turns = new Set(selection.turns);
  const tools = new Set(selection.tools);
  const answerTools = selection.answerTools && new Set(selection.answerTools);
  const historyOptions: {
    number: number;
    text: string;
    tools: { number: number; name: string }[];
  }[] = [];
  const answerOptions: { number: number; name: string }[] = [];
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
    const selected = message.tools.filter((tool) => {
      turn.tools.push({ number: ++call, name: tool.toolName });
      return tools.has(call);
    });
    return turns.has(turn.number) ? [{ ...message, tools: selected }] : [];
  });
  const originalAnswer = snapshot.originalAnswer.map((message) => ({
    ...message,
    tools: message.tools.filter((tool) => {
      answerOptions.push({
        number: answerOptions.length + 1,
        name: tool.toolName,
      });
      return !answerTools || answerTools.has(answerOptions.length);
    }),
  }));
  return {
    snapshot: { ...snapshot, history, originalAnswer },
    historyOptions,
    answerOptions,
  };
}
