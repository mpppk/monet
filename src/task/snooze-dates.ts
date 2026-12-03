/**
 * スヌーズの終了日時の候補（#445）のうち、サーバと画面の両方で使う部分。
 * AI が読み取った日時の記述（年・月・日・時・分・曜日）を、ローカル時刻の日時にする。
 * 日付は利用者のローカル時刻で決めたいので、画面で呼ぶ（サーバは読み取った記述だけを保存する）。
 */
import type { SnoozeReadDate } from "../db/schema.ts";

/** 候補の最大数。 */
export const MAX_SNOOZE_SUGGESTIONS = 6;
/** もとになった記述の最大の長さ。 */
export const MAX_SOURCE_LENGTH = 60;

export const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;

const truncate = (value: string, max: number): string => {
  const chars = [...value];
  return chars.length <= max ? value : `${chars.slice(0, max).join("")}…`;
};

/** AI が読み取った日時の記述（1 件）。 */
export type ReadDate = SnoozeReadDate;

/** スヌーズの終了日時の候補（1 件）。 */
export type SnoozeSuggestion = {
  /** 日時（ローカル時刻で決めたもの）。 */
  at: Date;
  /** もとになった記述。 */
  source: string;
};

const intIn = (value: unknown, min: number, max: number): number | undefined =>
  typeof value === "number" &&
  Number.isInteger(value) &&
  value >= min &&
  value <= max
    ? value
    : undefined;

/** モデルの出力から日時の記述を取り出す。読めなければ undefined（前の候補を残す）。 */
export const parseReadDates = (output: string): ReadDate[] | undefined => {
  const json = /\{[\s\S]*\}/.exec(output)?.[0];
  if (json === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  const dates =
    typeof parsed === "object" && parsed !== null
      ? (parsed as { dates?: unknown }).dates
      : undefined;
  if (!Array.isArray(dates)) return undefined;
  const result: ReadDate[] = [];
  for (const item of dates) {
    if (typeof item !== "object" || item === null) continue;
    const raw = item as Record<string, unknown>;
    const month = intIn(raw.month, 1, 12);
    const day = intIn(raw.day, 1, 31);
    const source =
      typeof raw.source === "string"
        ? raw.source.trim().replace(/\s+/g, " ")
        : "";
    if (month === undefined || day === undefined || source === "") continue;
    const hour = raw.hour === null ? null : (intIn(raw.hour, 0, 23) ?? null);
    result.push({
      source: truncate(source, MAX_SOURCE_LENGTH),
      year: raw.year === null ? null : (intIn(raw.year, 1970, 9999) ?? null),
      month,
      day,
      hour,
      minute:
        hour === null || raw.minute === null
          ? null
          : (intIn(raw.minute, 0, 59) ?? null),
      weekday:
        typeof raw.weekday === "string" &&
        (WEEKDAYS as readonly string[]).includes(raw.weekday)
          ? raw.weekday
          : null,
    });
  }
  return result;
};

/** その年月日の日時（ローカル時刻）。日付として無い（2/30 など）なら undefined。 */
const localDate = (
  year: number,
  { month, day, hour, minute }: ReadDate,
): Date | undefined => {
  const date = new Date(year, month - 1, day, hour ?? 0, minute ?? 0);
  return date.getMonth() === month - 1 && date.getDate() === day
    ? date
    : undefined;
};

/**
 * 読み取った日時の記述を、スヌーズの終了日時の候補にする（#445）。
 * - 年のない日付は、今日以降でいちばん近い日（今日より前なら来年）
 * - 曜日が書いてあれば日付と合うか確かめ、合わなければ候補にしない
 * - 時刻が無ければ、その日の 0:00
 * - 過ぎた日時は除き、同じ日時は 1 つにして、早い順に並べる
 */
export const resolveSnoozeSuggestions = (
  dates: readonly ReadDate[],
  now: Date,
): SnoozeSuggestion[] => {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const resolved = new Map<number, SnoozeSuggestion>();
  for (const read of dates) {
    let date: Date | undefined;
    if (read.year !== null) {
      date = localDate(read.year, read);
    } else {
      // 今日以降でいちばん近い日（日付で比べる。今日の過ぎた時刻は、あとで過ぎた日時として除く）
      const thisYear = localDate(now.getFullYear(), read);
      date =
        thisYear !== undefined &&
        new Date(now.getFullYear(), read.month - 1, read.day) >= today
          ? thisYear
          : localDate(now.getFullYear() + 1, read);
    }
    if (date === undefined) continue;
    if (read.weekday !== null && WEEKDAYS[date.getDay()] !== read.weekday) {
      continue;
    }
    if (date.getTime() <= now.getTime()) continue;
    if (!resolved.has(date.getTime())) {
      resolved.set(date.getTime(), { at: date, source: read.source });
    }
  }
  return [...resolved.entries()]
    .sort(([a], [b]) => a - b)
    .slice(0, MAX_SNOOZE_SUGGESTIONS)
    .map(([, suggestion]) => suggestion);
};
