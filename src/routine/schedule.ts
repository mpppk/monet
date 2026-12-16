export const ROUTINE_FREQUENCIES = [
  "once",
  "interval",
  "half_hourly",
  "hourly",
  "daily",
  "weekly",
] as const;

export const ROUTINE_MODES = ["normal", "watch"] as const;

export type RoutineFrequency = (typeof ROUTINE_FREQUENCIES)[number];
export type RoutineMode = (typeof ROUTINE_MODES)[number];

export const MIN_INTERVAL_MINUTES = 5;
export const MAX_INTERVAL_MINUTES = 1440;
export const DEFAULT_WATCH_MAX_RUNS = 50;
export const DEFAULT_WATCH_DURATION_MINUTES = 24 * 60;

const MINUTE_MS = 60_000;
const SHORT_INTERVALS = {
  half_hourly: 30 * MINUTE_MS,
  hourly: 60 * MINUTE_MS,
} as const;

export type RoutineSchedule = {
  frequency: RoutineFrequency;
  localStart: string;
  timeZone: string;
  intervalMinutes?: number | null | undefined;
  activeHours?: readonly number[] | null | undefined;
};

export const hasHourlyInterval = (frequency: RoutineSchedule["frequency"]) =>
  frequency === "interval" ||
  frequency === "half_hourly" ||
  frequency === "hourly";

export const validLocalStart = (value: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return false;
  try {
    Temporal.PlainDateTime.from(value);
    return true;
  } catch {
    return false;
  }
};

export const validTimeZone = (value: string): boolean => {
  try {
    new Intl.DateTimeFormat("ja-JP", { timeZone: value });
    return !/^[+-]/.test(value);
  } catch {
    return false;
  }
};

/** epoch ミリ秒を、指定タイムゾーンの `YYYY-MM-DDTHH:mm` 文字列にする。 */
export const formatLocalStart = (epochMs: number, timeZone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(epochMs)
    .toZonedDateTimeISO(timeZone)
    .toPlainDateTime()
    .toString()
    .slice(0, 16);

/** 相対分数（delay_minutes 等）を現在時刻より確実に未来の `YYYY-MM-DDTHH:mm` に丸める。 */
export const localStartAfterMinutes = (
  now: number,
  minutes: number,
  timeZone: string,
): string => {
  const target = Math.ceil((now + minutes * MINUTE_MS) / MINUTE_MS) * MINUTE_MS;
  const adjusted = target <= now ? now + MINUTE_MS : target;
  return formatLocalStart(adjusted, timeZone);
};

/** ISO 8601 または `YYYY-MM-DDTHH:mm`（timeZone 基準）の期限文字列を epoch ms に変換する。 */
export const parseExpiresAt = (
  value: string,
  timeZone: string,
): number | null => {
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (validLocalStart(trimmed)) {
    try {
      return Temporal.PlainDateTime.from(trimmed).toZonedDateTime(timeZone)
        .epochMilliseconds;
    } catch {
      return null;
    }
  }
  const parsed = Date.parse(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
};

const intervalMsOf = (
  frequency: RoutineFrequency,
  intervalMinutes: number | null | undefined,
): number | null => {
  if (frequency === "half_hourly" || frequency === "hourly") {
    return SHORT_INTERVALS[frequency];
  }
  if (frequency === "interval") {
    if (
      intervalMinutes == null ||
      !Number.isInteger(intervalMinutes) ||
      intervalMinutes < MIN_INTERVAL_MINUTES ||
      intervalMinutes > MAX_INTERVAL_MINUTES
    ) {
      return null;
    }
    return intervalMinutes * MINUTE_MS;
  }
  return null;
};

/** 指定時刻の直後に来る予定。日次・週次は現地時刻を保ち、短い間隔は開始からの経過時間で数える。 */
export const nextRoutineOccurrence = (
  {
    frequency,
    localStart,
    timeZone,
    intervalMinutes,
    activeHours,
  }: RoutineSchedule,
  after: number,
): number | null => {
  const first = Temporal.PlainDateTime.from(localStart);
  const timeOf = (value: Temporal.PlainDateTime) =>
    value.toZonedDateTime(timeZone).epochMilliseconds;
  const firstAt = timeOf(first);
  if (hasHourlyInterval(frequency)) {
    const interval = intervalMsOf(frequency, intervalMinutes);
    if (interval === null) return null;
    let candidate =
      firstAt +
      Math.max(0, Math.floor((after - firstAt) / interval) + 1) * interval;
    if (activeHours == null || activeHours.length === 24) return candidate;
    if (activeHours.length === 0) return null;
    while (
      !activeHours.includes(
        Temporal.Instant.fromEpochMilliseconds(candidate).toZonedDateTimeISO(
          timeZone,
        ).hour,
      )
    ) {
      candidate += interval;
    }
    return candidate;
  }
  if (firstAt > after) return firstAt;
  if (frequency === "once") return null;

  const afterDate = Temporal.Instant.fromEpochMilliseconds(after)
    .toZonedDateTimeISO(timeZone)
    .toPlainDate();
  const days = first.toPlainDate().until(afterDate).days;
  const interval = frequency === "daily" ? 1 : 7;
  const candidate = first.add({ days: Math.floor(days / interval) * interval });
  const candidateAt = timeOf(candidate);
  return candidateAt > after
    ? candidateAt
    : timeOf(candidate.add({ days: interval }));
};
