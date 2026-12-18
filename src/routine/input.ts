import * as z from "zod";
import {
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  ROUTINE_FREQUENCIES,
  ROUTINE_MODES,
  validLocalStart,
  validTimeZone,
} from "./schedule.ts";

export const routineIntervalMinutes = z
  .number()
  .int()
  .min(MIN_INTERVAL_MINUTES)
  .max(MAX_INTERVAL_MINUTES)
  .nullish();

export const routineScheduleBase = z.object({
  frequency: z.enum(ROUTINE_FREQUENCIES),
  localStart: z
    .string()
    .refine(validLocalStart, "有効な実行日時を指定してください。"),
  timeZone: z
    .string()
    .trim()
    .max(120)
    .refine(validTimeZone, "有効なタイムゾーンを指定してください。"),
  intervalMinutes: routineIntervalMinutes,
  weekdays: z
    .array(z.number().int().min(1).max(7))
    .min(1)
    .max(7)
    .transform((days) => [...new Set(days)].sort((a, b) => a - b))
    .nullish()
    .describe(
      "通常の毎日・間隔指定で実行する曜日。月曜=1〜日曜=7、null は全曜日",
    ),
  activeHours: z
    .array(z.number().int().min(0).max(23))
    .min(1)
    .max(24)
    .transform((hours) => [...new Set(hours)].sort((a, b) => a - b))
    .nullish(),
});

export const routineScheduleInput = routineScheduleBase.refine(
  (value) =>
    value.frequency !== "interval" ||
    (value.intervalMinutes !== null && value.intervalMinutes !== undefined),
  {
    message: `繰り返し間隔は ${MIN_INTERVAL_MINUTES} 分以上 ${MAX_INTERVAL_MINUTES} 分以下で指定してください。`,
    path: ["intervalMinutes"],
  },
);

export const routineInput = routineScheduleBase.extend({
  name: z.string().trim().min(1).max(200),
  continueThread: z
    .boolean()
    .optional()
    .describe("同じスレッドで続ける。既定は毎回新しいスレッド"),
  prompt: z.string().trim().min(1).max(60_000),
  environmentId: z.string().min(1).nullable(),
  model: z.string().trim().min(1).max(200),
  targetChatId: z.string().min(1).nullish(),
  mode: z.enum(ROUTINE_MODES).optional(),
  maxRuns: z.number().int().min(1).max(1000).nullish(),
  expiresAt: z.number().int().positive().nullish(),
});
