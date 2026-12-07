/**
 * タスクの名前・進捗・関連リンクの入力検証。タスクの設定画面（oRPC）と、
 * Claude がタスクを更新するツール（#187）で同じものを使う。
 */
import * as z from "zod";
import { TASK_STATUSES } from "../db/schema.ts";
import { TASK_PRIORITIES } from "./priority.ts";

/** タスクの名前の上限（文字数）。 */
export const MAX_TASK_NAME_LENGTH = 100;

export const taskName = z.string().trim().min(1).max(MAX_TASK_NAME_LENGTH);

const DATE_ERROR = "実在する日付を YYYY-MM-DD 形式で指定してください。";

export const taskDueDate = z.iso
  .date({ error: DATE_ERROR })
  .refine((date) => !date.startsWith("0000-"), DATE_ERROR);

/** 進捗の項目。指定した項目だけを変える。 */
export const taskProgressFields = {
  status: z.enum(TASK_STATUSES).optional(),
  progressNote: z.string().max(20_000).optional(),
  /** ゴール（達成の条件）。Claude Code の `/goal` の条件の上限にそろえる（#198）。 */
  nextAction: z.string().trim().max(4000).optional(),
};

export const taskPriority = z.enum(TASK_PRIORITIES);

export const taskDescription = z.string();

export const taskUpdateFields = {
  ...taskProgressFields,
  dueDate: taskDueDate.nullable().optional(),
};

/** 関連リンクの入力。URL は http / https だけ。表示名は空なら null（URL を表示する）。 */
export const taskLinkInput = z.object({
  url: z
    .string()
    .trim()
    .max(2000)
    .url()
    .refine(
      (url) => URL.canParse(url) && /^https?:$/.test(new URL(url).protocol),
      "http または https の URL を入力してください。",
    ),
  label: z
    .string()
    .trim()
    .max(200)
    .nullable()
    .optional()
    .transform((label) => (label === "" || label === undefined ? null : label)),
});

/** チェック項目の本文の上限（文字数。#501）。 */
export const MAX_CHECKLIST_ITEM_LENGTH = 500;

/** チェック項目の本文（#501）。1 行にまとめ、前後の空白を除く。 */
export const checklistItemBody = z
  .string()
  .transform((body) => body.replace(/\s*\n\s*/g, " ").trim())
  .pipe(
    z
      .string()
      .min(1, "チェック項目の本文を入力してください。")
      .max(
        MAX_CHECKLIST_ITEM_LENGTH,
        `チェック項目は ${MAX_CHECKLIST_ITEM_LENGTH} 文字以内にしてください。`,
      ),
  );

/** 1 つのタスクに持てるチェック項目の数（#501）。 */
export const MAX_CHECKLIST_ITEMS = 200;

/** AI が文章欄を書いたときに記録する任意の名前。 */
export const taskEditedBy = z
  .string()
  .trim()
  .max(200)
  .optional()
  .describe(
    "説明・進捗メモ・ゴールを書いた名前（例: todo-sync）。変更した欄にだけ記録する",
  );
