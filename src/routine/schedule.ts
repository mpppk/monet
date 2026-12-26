export const ROUTINE_FREQUENCIES = [
  "once",
  "interval",
  "half_hourly",
  "hourly",
  "daily",
  "weekly",
] as const;

export const ROUTINE_MODES = ["normal", "watch", "patrol"] as const;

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
  mode?: RoutineMode | undefined;
  weekdays?: readonly number[] | null | undefined;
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

const daysOf = (schedule: RoutineSchedule) =>
  schedule.mode !== "watch" &&
  (hasHourlyInterval(schedule.frequency) || schedule.frequency === "daily")
    ? schedule.weekdays
    : null;

export const isRoutineDay = (schedule: RoutineSchedule, at: number) => {
  const days = daysOf(schedule);
  return (
    days == null ||
    days.includes(
      Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(
        schedule.timeZone,
      ).dayOfWeek,
    )
  );
};

/** 指定時刻の直後に来る予定。日次・週次は現地時刻を保ち、短い間隔は開始からの経過時間で数える。 */
export const nextRoutineOccurrence = (
  schedule: RoutineSchedule,
  after: number,
): number | null => {
  const { frequency, localStart, timeZone, intervalMinutes, activeHours } =
    schedule;
  const weekdays = daysOf(schedule);
  if (weekdays?.length === 0) return null;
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
    if (!weekdays && (activeHours == null || activeHours.length === 24))
      return candidate;
    // 開始時刻を基準とする間隔を維持する。指定した曜日・時に到達できない組み合わせでも停止する。
    if (activeHours?.length === 0) return null;
    const limit = candidate + 7 * 24 * 60 * interval;
    while (candidate < limit) {
      const local =
        Temporal.Instant.fromEpochMilliseconds(candidate).toZonedDateTimeISO(
          timeZone,
        );
      if (
        (!weekdays || weekdays.includes(local.dayOfWeek)) &&
        (!activeHours || activeHours.includes(local.hour))
      )
        return candidate;
      const boundary =
        !weekdays || weekdays.includes(local.dayOfWeek)
          ? local
              .with({ minute: 0, second: 0, millisecond: 0 })
              .add({ hours: 1 })
          : local.add({ days: 1 }).startOfDay();
      candidate +=
        Math.max(
          1,
          Math.ceil((boundary.epochMilliseconds - candidate) / interval),
        ) * interval;
    }
    return null;
  }
  if (weekdays) {
    const today = Temporal.Instant.fromEpochMilliseconds(after)
      .toZonedDateTimeISO(timeZone)
      .toPlainDate();
    const delta = Math.max(0, first.toPlainDate().until(today).days);
    for (let d = delta; d <= delta + 7; d++) {
      const day = first.add({ days: d });
      const at = timeOf(day);
      if (at > after && isRoutineDay(schedule, at)) return at;
    }
    return null;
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
