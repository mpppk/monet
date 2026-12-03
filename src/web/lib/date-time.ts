/**
 * 日時の入力欄（`<input type="datetime-local">`）と表示の変換（#443）。
 * 入力欄の値はブラウザのタイムゾーンの「YYYY-MM-DDTHH:mm」。
 */

/** 日時を、入力欄の値（ローカル時刻の YYYY-MM-DDTHH:mm）にする。 */
export const toLocalDateTimeInput = (date: Date): string =>
  new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);

/** 入力欄の値を日時にする。空・不正な値なら undefined。 */
export const parseLocalDateTimeInput = (value: string): Date | undefined => {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  // 存在しない日付（2 月 30 日など）は繰り上がるので、戻して同じ値になるかで確かめる
  return toLocalDateTimeInput(date) === value ? date : undefined;
};

const WEEKDAYS = ["日", "月", "火", "水", "木", "金", "土"] as const;
const pad = (value: number) => String(value).padStart(2, "0");

/** 開始日時の表示（例: 2026/12/11（金）13:00）。 */
export const formatStartAt = (value: Date | string): string => {
  const date = new Date(value);
  return `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}（${WEEKDAYS[date.getDay()]}）${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

/** その日の 0:00（ローカル時刻）。 */
export const startOfDay = (date: Date): Date =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** 同じ日（ローカル時刻）か。 */
export const isSameDay = (a: Date, b: Date): boolean =>
  startOfDay(a).getTime() === startOfDay(b).getTime();

/**
 * 左ペインの各タスクに出す開始時刻（#443）。今日なら時刻だけ、今年ならその日付と時刻、
 * それ以外は年も付ける。
 */
export const formatStartTime = (
  value: Date | string,
  now: Date = new Date(),
): string => {
  const date = new Date(value);
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (isSameDay(date, now)) return time;
  const day = `${date.getMonth() + 1}/${date.getDate()}`;
  return date.getFullYear() === now.getFullYear()
    ? `${day} ${time}`
    : `${date.getFullYear()}/${day} ${time}`;
};

/**
 * スヌーズの候補（#445）に出す日時。曜日を付け、今年でなければ年も付ける
 * （例: 12/11（金）13:00、2027/1/8（金）9:30）。
 */
export const formatSuggestedTime = (
  value: Date | string,
  now: Date = new Date(),
): string => {
  const date = new Date(value);
  const day = `${date.getMonth() + 1}/${date.getDate()}（${WEEKDAYS[date.getDay()]}）${pad(date.getHours())}:${pad(date.getMinutes())}`;
  return date.getFullYear() === now.getFullYear()
    ? day
    : `${date.getFullYear()}/${day}`;
};
