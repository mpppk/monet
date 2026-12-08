export const ROUTINE_FREQUENCIES = ["once", "daily", "weekly"] as const;

export type RoutineSchedule = {
  frequency: (typeof ROUTINE_FREQUENCIES)[number];
  localStart: string;
  timeZone: string;
};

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

/** 指定時刻の直後に来る予定。繰り返しはタイムゾーンの現地時刻を保つ。 */
export const nextRoutineOccurrence = (
  { frequency, localStart, timeZone }: RoutineSchedule,
  after: number,
): number | null => {
  const first = Temporal.PlainDateTime.from(localStart);
  const timeOf = (value: Temporal.PlainDateTime) =>
    value.toZonedDateTime(timeZone).epochMilliseconds;
  const firstAt = timeOf(first);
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
