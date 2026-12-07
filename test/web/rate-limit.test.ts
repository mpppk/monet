import { describe, expect, test } from "bun:test";
import type { RateLimitSnapshot } from "../../src/chat/rate-limit.ts";
import {
  describeAgentRateLimit,
  describeFiveHourRateLimit,
  describeRateLimit,
} from "../../src/web/lib/rate-limit.ts";

const HOUR = 60 * 60 * 1000;
const now = new Date(2026, 10, 24, 12, 0).getTime();

const snapshot = (
  overrides: Partial<RateLimitSnapshot> = {},
): RateLimitSnapshot => ({
  observedAt: now - 60_000,
  status: "allowed",
  rateLimitType: "five_hour",
  resetsAt: now + 2 * HOUR,
  windows: [
    {
      type: "five_hour",
      utilization: 0.62,
      resetsAt: now + 2 * HOUR,
      status: "allowed",
    },
    {
      type: "seven_day",
      utilization: 0.4,
      resetsAt: now + 72 * HOUR,
      status: "allowed",
    },
  ],
  ...overrides,
});

describe("describeRateLimit（#116）", () => {
  test("いちばん使っている枠と、そのリセット時刻を出す", () => {
    const view = describeRateLimit(snapshot(), now);
    expect(view).toEqual({
      label: "5 時間枠 62%・14:00 にリセット",
      short: "62%",
      tone: "normal",
      details: [
        "5 時間枠: 62%（14:00 にリセット）",
        "7 日間枠: 40%（11/27 12:00 にリセット）",
        "最終確認 11:59。回答のたびに更新します。",
      ],
    });
  });

  test("80% 以上や allowed_warning なら注意、rejected なら上限", () => {
    const high = snapshot();
    if (high.windows[1]) high.windows[1].utilization = 0.85;
    expect(describeRateLimit(high, now)).toMatchObject({
      label: "7 日間枠 85%・11/27 12:00 にリセット",
      tone: "warning",
    });
    expect(
      describeRateLimit(snapshot({ status: "rejected" }), now),
    ).toMatchObject({
      label: "利用上限（14:00 にリセット）",
      short: "上限",
      tone: "danger",
    });
  });

  test("リセット時刻を過ぎた枠は古いので使わない", () => {
    const view = describeRateLimit(
      snapshot({ status: "rejected" }),
      now + 3 * HOUR,
    );
    expect(view.tone).toBe("normal");
    expect(view.label).toBe("7 日間枠 40%・11/27 12:00 にリセット");
    expect(view.details[0]).toBe("5 時間枠: リセット済み");
    expect(describeRateLimit(snapshot(), now + 100 * HOUR).label).toBe(
      "利用枠 リセット済み",
    );
  });
});

describe("describeFiveHourRateLimit（#278）", () => {
  test("週間の枠もあれば、5 時間枠の利用率とリセット時刻（HH:mm）を出す", () => {
    const view = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "five_hour",
            utilization: 0.57,
            resetsAt: new Date(2026, 10, 24, 17, 0).getTime(),
            status: "allowed",
          },
          {
            type: "seven_day",
            utilization: 0.4,
            resetsAt: now + 72 * HOUR,
            status: "allowed",
          },
        ],
      }),
      now,
    );
    expect(view.short).toBe("57% 17:00");
    expect(view.label).toBe("5 時間枠 57%・17:00 にリセット");
    expect(view.tone).toBe("normal");
    // 詳細には週間の枠も含む
    expect(view.details).toContain("7 日間枠: 40%（11/27 12:00 にリセット）");
  });

  test("時は 2 桁にそろえる", () => {
    const view = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "five_hour",
            utilization: 0.05,
            resetsAt: new Date(2026, 10, 24, 15, 5).getTime(),
            status: "allowed",
          },
        ],
      }),
      new Date(2026, 10, 24, 11, 0).getTime(),
    );
    expect(view.short).toBe("5% 15:05");
    expect(
      describeFiveHourRateLimit(
        snapshot({
          windows: [
            {
              type: "five_hour",
              utilization: 0.1,
              resetsAt: new Date(2026, 10, 25, 9, 30).getTime(),
              status: "allowed",
            },
          ],
        }),
        now,
      ).short,
    ).toBe("10% 09:30");
  });

  test("5 時間枠の値や時刻が取れていなければ「—」にする", () => {
    const missing = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "seven_day",
            utilization: 0.4,
            resetsAt: now + 72 * HOUR,
            status: "allowed",
          },
        ],
      }),
      now,
    );
    expect(missing.short).toBe("— —");
    expect(missing.label).toBe("5 時間枠 利用率不明・リセット時刻不明");
    const noReset = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "five_hour",
            utilization: 0.3,
            resetsAt: null,
            status: "allowed",
          },
        ],
      }),
      now,
    );
    expect(noReset.short).toBe("30% —");
    // リセット時刻を過ぎた値は古いので出さない
    const expired = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "five_hour",
            utilization: 0.9,
            resetsAt: now - HOUR,
            status: "allowed",
          },
        ],
      }),
      now,
    );
    expect(expired.short).toBe("— —");
  });

  test("どれかの枠が上限に近ければ注意し、上限に達していれば赤にする", () => {
    const warning = describeFiveHourRateLimit(
      snapshot({
        windows: [
          {
            type: "five_hour",
            utilization: 0.3,
            resetsAt: now + 2 * HOUR,
            status: "allowed",
          },
          {
            type: "seven_day",
            utilization: 0.9,
            resetsAt: now + 72 * HOUR,
            status: "allowed_warning",
          },
        ],
      }),
      now,
    );
    expect(warning.tone).toBe("warning");
    const rejected = describeFiveHourRateLimit(
      snapshot({ status: "rejected", resetsAt: now + HOUR }),
      now,
    );
    expect(rejected.tone).toBe("danger");
    expect(rejected.short).toBe("62% 14:00");
  });
});

describe("describeAgentRateLimit（#549）", () => {
  test("Claude Code ではサービス名付きで 5 時間枠を表示する", () => {
    const view = describeAgentRateLimit(snapshot(), now, "claude-code");
    expect(view.short).toBe("62% 14:00");
    expect(view.details[0]).toBe("サービス: Claude Code");
  });

  test("Codex では App Server の応答の時間幅（1 時間・7 日間・90 分など）に従って表示する", () => {
    const oneHour = describeAgentRateLimit(
      {
        observedAt: now - 10_000,
        status: "allowed",
        rateLimitType: "mins_60",
        resetsAt: now + 30 * 60 * 1000,
        windows: [
          {
            type: "mins_60",
            windowDurationMins: 60,
            utilization: 0.35,
            resetsAt: new Date(2026, 10, 24, 12, 30).getTime(),
            status: "allowed",
          },
          {
            type: "mins_90",
            windowDurationMins: 90,
            utilization: 0.5,
            resetsAt: new Date(2026, 10, 24, 13, 0).getTime(),
            status: "allowed",
          },
        ],
      },
      now,
      "codex",
    );
    expect(oneHour.short).toBe("35% 12:30");
    expect(oneHour.label).toBe("Codex 1 時間枠 35%・12:30 にリセット");
    expect(oneHour.details[0]).toBe("サービス: Codex");
    expect(oneHour.details).toContain("1 時間枠: 35%（12:30 にリセット）");
    expect(oneHour.details).toContain("90 分枠: 50%（13:00 にリセット）");

    // 週間枠のみ（primary が 7 日間枠）の場合は日付付きリセット時刻になる
    const weeklyOnly = describeAgentRateLimit(
      {
        observedAt: now,
        status: "allowed",
        rateLimitType: "seven_day",
        resetsAt: now + 72 * HOUR,
        windows: [
          {
            type: "seven_day",
            windowDurationMins: 10080,
            utilization: 0.4,
            resetsAt: now + 72 * HOUR,
            status: "allowed",
          },
        ],
      },
      now,
      "codex",
    );
    expect(weeklyOnly.short).toBe("40% 11/27 12:00");
    expect(weeklyOnly.label).toBe("Codex 7 日間枠 40%・11/27 12:00 にリセット");
  });
});
