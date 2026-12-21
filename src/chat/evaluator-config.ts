import { z } from "zod";
import { toolRequirements } from "./evaluation-input.ts";
export const evaluatorConfig = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000),
  enabled: z.boolean(),
  rule: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("judge"),
      instruction: z.string().trim().min(1).max(5000),
    }),
    z.object({
      kind: z.literal("contains"),
      text: z.string().min(1).max(5000),
    }),
    z.object({
      kind: z.literal("json"),
      keys: z.array(z.string().min(1).max(200)).max(100),
    }),
    z.object({
      kind: z.literal("tools"),
      requirements: toolRequirements.min(1),
    }),
  ]),
});
export type EvaluatorConfig = z.infer<typeof evaluatorConfig>;
export type Evaluator = {
  id: string;
  version: number;
  config: EvaluatorConfig;
};
export type EvaluatorGrade = {
  evaluator: Evaluator;
  judge?: { agent: string; model: string };
  passed: boolean;
  reason: string;
  rescored: boolean;
  at: number;
};
