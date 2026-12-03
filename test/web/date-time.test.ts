import { describe, expect, test } from "bun:test";
import {
  formatStartAt,
  formatStartTime,
  formatSuggestedTime,
  parseLocalDateTimeInput,
  toLocalDateTimeInput,
} from "../../src/web/lib/date-time.ts";

describe("日時の入力と表示（#443）", () => {
  test("入力欄の値（ローカル時刻）と日時を相互に変換する", () => {
    const date = new Date(2026, 11, 11, 13, 5);
    expect(toLocalDateTimeInput(date)).toBe("2026-12-11T13:05");
    expect(parseLocalDateTimeInput("2026-12-11T13:05")).toEqual(date);
    expect(parseLocalDateTimeInput("")).toBeUndefined();
    expect(parseLocalDateTimeInput("2026-12-11")).toBeUndefined();
    expect(parseLocalDateTimeInput("2026-02-30T10:00")).toBeUndefined();
  });

  test("開始日時を曜日付きで表示する", () => {
    expect(formatStartAt(new Date(2026, 11, 11, 13, 0))).toBe(
      "2026/12/11（金）13:00",
    );
  });

  test("左ペインの開始時刻は、今日なら時刻だけ、今年なら日付も、別の年は年も出す", () => {
    const now = new Date(2026, 11, 11, 8, 0);
    expect(formatStartTime(new Date(2026, 11, 11, 9, 30), now)).toBe("09:30");
    expect(formatStartTime(new Date(2026, 11, 12, 9, 30), now)).toBe(
      "12/12 09:30",
    );
    expect(formatStartTime(new Date(2027, 0, 5, 9, 30), now)).toBe(
      "2027/1/5 09:30",
    );
  });
});

test("スヌーズの候補の日時は曜日を付け、今年でなければ年も付ける（#445）", () => {
  const now = new Date(2026, 11, 3, 10, 0);
  expect(formatSuggestedTime(new Date(2026, 11, 11, 13, 0), now)).toBe(
    "12/11（金）13:00",
  );
  expect(formatSuggestedTime(new Date(2027, 0, 8, 9, 30), now)).toBe(
    "2027/1/8（金）09:30",
  );
});
