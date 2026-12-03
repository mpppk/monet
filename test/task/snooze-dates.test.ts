import { describe, expect, test } from "bun:test";
import {
  MAX_SNOOZE_SUGGESTIONS,
  parseReadDates,
  type ReadDate,
  resolveSnoozeSuggestions,
} from "../../src/task/snooze-dates.ts";

/** ローカル時刻の 2026-12-03（木）10:00 に見ている。 */
const NOW = new Date(2026, 11, 3, 10, 0);

const read = (overrides: Partial<ReadDate>): ReadDate => ({
  source: "予定",
  year: null,
  month: 12,
  day: 11,
  hour: 13,
  minute: 0,
  weekday: null,
  ...overrides,
});

describe("resolveSnoozeSuggestions（#445）", () => {
  test("時間帯の開始と終了を、もとの記述と一緒に早い順の候補にする", () => {
    const source = "最終面接 12/11（金）13:00〜14:00";
    expect(
      resolveSnoozeSuggestions(
        [
          read({ source, hour: 14, weekday: "金" }),
          read({ source, hour: 13, weekday: "金" }),
        ],
        NOW,
      ),
    ).toEqual([
      { at: new Date(2026, 11, 11, 13, 0), source },
      { at: new Date(2026, 11, 11, 14, 0), source },
    ]);
  });

  test("年のない日付は今日以降でいちばん近い日として読む（過ぎた日付は来年）", () => {
    expect(
      resolveSnoozeSuggestions(
        [read({ month: 1, day: 8, hour: 9, minute: 30 })],
        NOW,
      ),
    ).toEqual([{ at: new Date(2027, 0, 8, 9, 30), source: "予定" }]);
    // 今日の、まだ過ぎていない時刻は今日のまま
    expect(resolveSnoozeSuggestions([read({ day: 3, hour: 15 })], NOW)).toEqual(
      [{ at: new Date(2026, 11, 3, 15, 0), source: "予定" }],
    );
  });

  test("曜日が日付と合わなければ候補にしない", () => {
    expect(resolveSnoozeSuggestions([read({ weekday: "木" })], NOW)).toEqual(
      [],
    );
  });

  test("過ぎた日時・無い日付は候補にせず、同じ日時は 1 つにする", () => {
    expect(
      resolveSnoozeSuggestions(
        [
          read({ year: 2026, month: 12, day: 1 }),
          read({ day: 3, hour: 9 }),
          read({ year: 2027, month: 2, day: 30 }),
          read({ source: "1 つ目" }),
          read({ source: "2 つ目" }),
        ],
        NOW,
      ),
    ).toEqual([{ at: new Date(2026, 11, 11, 13, 0), source: "1 つ目" }]);
  });

  test("時刻が無ければその日の 0:00。候補は最大数まで", () => {
    expect(
      resolveSnoozeSuggestions([read({ hour: null, minute: null })], NOW),
    ).toEqual([{ at: new Date(2026, 11, 11, 0, 0), source: "予定" }]);
    const many = Array.from({ length: MAX_SNOOZE_SUGGESTIONS + 2 }, (_, i) =>
      read({ day: 10 + i }),
    );
    expect(resolveSnoozeSuggestions(many, NOW)).toHaveLength(
      MAX_SNOOZE_SUGGESTIONS,
    );
  });
});

describe("parseReadDates（#445）", () => {
  test("JSON の前後の文章を許し、形の合わない項目を除く", () => {
    expect(
      parseReadDates(
        `読み取りました:\n${JSON.stringify({
          dates: [
            {
              source: " 最終面接   12/11 ",
              year: null,
              month: 12,
              day: 11,
              hour: 13,
              minute: 0,
              weekday: "金",
            },
            { source: "月が無い", day: 1 },
            { source: "時刻なし", month: 1, day: 2, hour: null, minute: 5 },
            { source: "曜日が変", month: 1, day: 3, weekday: "Fri" },
          ],
        })}`,
      ),
    ).toEqual([
      {
        source: "最終面接 12/11",
        year: null,
        month: 12,
        day: 11,
        hour: 13,
        minute: 0,
        weekday: "金",
      },
      {
        source: "時刻なし",
        year: null,
        month: 1,
        day: 2,
        hour: null,
        minute: null,
        weekday: null,
      },
      {
        source: "曜日が変",
        year: null,
        month: 1,
        day: 3,
        hour: null,
        minute: null,
        weekday: null,
      },
    ]);
  });

  test("読めない出力は undefined", () => {
    expect(parseReadDates("日時はありません")).toBeUndefined();
    expect(parseReadDates('{"dates": "x"}')).toBeUndefined();
  });
});
