import * as z from "zod";
import {
  ROUTINE_FREQUENCIES,
  validLocalStart,
  validTimeZone,
} from "./schedule.ts";

export const routineScheduleInput = z.object({
  frequency: z.enum(ROUTINE_FREQUENCIES),
  localStart: z
    .string()
    .refine(validLocalStart, "有効な実行日時を指定してください。"),
  timeZone: z
    .string()
    .trim()
    .max(120)
    .refine(validTimeZone, "有効なタイムゾーンを指定してください。"),
  activeHours: z
    .array(z.number().int().min(0).max(23))
    .min(1)
    .max(24)
    .transform((hours) => [...new Set(hours)].sort((a, b) => a - b))
    .nullish(),
});

export const routineInput = routineScheduleInput.extend({
  name: z.string().trim().min(1).max(200),
  continueThread: z
    .boolean()
    .optional()
    .describe("同じスレッドで続ける。既定は毎回新しいスレッド"),
  prompt: z.string().trim().min(1).max(60_000),
  environmentId: z.string().min(1).nullable(),
  model: z.string().trim().min(1).max(200),
});
