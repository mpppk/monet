export const ROUTINE_FREQUENCIES = [
  "once",
  "half_hourly",
  "hourly",
  "daily",
  "weekly",
] as const;

const MINUTE_MS = 60_000;
const SHORT_INTERVALS = { half_hourly: 30 * MINUTE_MS, hourly: 60 * MINUTE_MS };

export type RoutineSchedule = {
  frequency: (typeof ROUTINE_FREQUENCIES)[number];
  localStart: string;
  timeZone: string;
  activeHours?: readonly number[] | null | undefined;
};

export const hasHourlyInterval = (frequency: RoutineSchedule["frequency"]) =>
  frequency === "half_hourly" || frequency === "hourly";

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

/** 指定時刻の直後に来る予定。日次・週次は現地時刻を保ち、短い間隔は開始からの経過時間で数える。 */
export const nextRoutineOccurrence = (
  { frequency, localStart, timeZone, activeHours }: RoutineSchedule,
  after: number,
): number | null => {
  const first = Temporal.PlainDateTime.from(localStart);
  const timeOf = (value: Temporal.PlainDateTime) =>
    value.toZonedDateTime(timeZone).epochMilliseconds;
  const firstAt = timeOf(first);
  if (hasHourlyInterval(frequency)) {
    const interval = SHORT_INTERVALS[frequency];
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
