import { describe, expect, test } from "bun:test";
import {
  formatTokens,
  formatUsageCost,
  usagePeriodStart,
} from "../../src/web/lib/usage-period.ts";

describe("使用量の画面の期間と表示（#489）", () => {
  test("今日はブラウザの時刻の 0 時から、ほかは今から日数分さかのぼる", () => {
    const now = new Date(2026, 11, 3, 15, 30);
    expect(usagePeriodStart("today", now)).toBe(
      new Date(2026, 11, 3, 0, 0).getTime(),
    );
    const day = 24 * 60 * 60 * 1000;
    expect(usagePeriodStart("7d", now)).toBe(now.getTime() - 7 * day);
    expect(usagePeriodStart("30d", now)).toBe(now.getTime() - 30 * day);
    expect(usagePeriodStart("90d", now)).toBe(now.getTime() - 90 * day);
  });

  test("費用の目安は 4 桁まで。分からない回があれば添え、すべて分からなければ「—」", () => {
    expect(
      formatUsageCost({ calls: 2, costUsd: 0.12345, costUnknownCalls: 0 }),
    ).toBe("$0.1235");
    expect(
      formatUsageCost({ calls: 2, costUsd: 0.1, costUnknownCalls: 1 }),
    ).toBe("$0.1000（一部不明）");
    expect(formatUsageCost({ calls: 2, costUsd: 0, costUnknownCalls: 2 })).toBe(
      "—",
    );
    expect(formatTokens(1234567)).toBe("1,234,567");
  });
});
