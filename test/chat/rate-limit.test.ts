import { describe, expect, test } from "bun:test";
import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";
import {
  normalizeCodexRateLimits,
  normalizeRateLimit,
} from "../../src/chat/rate-limit.ts";

describe("normalizeRateLimit（#116）", () => {
  test("実機の unifiedWindows から、枠ごとの利用率とリセット時刻（ミリ秒）を取り出す", () => {
    const info = {
      status: "allowed",
      resetsAt: 1795494000,
      rateLimitType: "five_hour",
      overageStatus: "rejected",
      unifiedWindows: {
        five_hour: {
          utilization: 0.62,
          resetsAt: 1795494000,
          status: "allowed",
        },
        seven_day: {
          utilization: 0.67,
          resetsAt: 1795633200,
          status: "allowed_warning",
        },
        broken: "x",
      },
    } as unknown as SDKRateLimitInfo;
    expect(normalizeRateLimit(info, 123)).toEqual({
      observedAt: 123,
      status: "allowed",
      rateLimitType: "five_hour",
      resetsAt: 1795494000_000,
      windows: [
        {
          type: "five_hour",
          utilization: 0.62,
          resetsAt: 1795494000_000,
          status: "allowed",
        },
        {
          type: "seven_day",
          utilization: 0.67,
          resetsAt: 1795633200_000,
          status: "allowed_warning",
        },
      ],
    });
  });

  test("unifiedWindows が無ければ、型にある 1 つの枠を使う", () => {
    const snapshot = normalizeRateLimit(
      {
        status: "rejected",
        resetsAt: 1795494000,
        rateLimitType: "seven_day_opus",
        utilization: 1,
      },
      0,
    );
    expect(snapshot.status).toBe("rejected");
    expect(snapshot.windows).toEqual([
      {
        type: "seven_day_opus",
        utilization: 1,
        resetsAt: 1795494000_000,
        status: "rejected",
      },
    ]);
  });

  test("枠の情報が無ければ windows は空", () => {
    expect(normalizeRateLimit({ status: "allowed" }, 0)).toEqual({
      observedAt: 0,
      status: "allowed",
      rateLimitType: null,
      resetsAt: null,
      windows: [],
    });
  });
});

describe("normalizeCodexRateLimits（#549）", () => {
  test("primary・secondary の利用率・時間幅・リセット時刻を取り出す", () => {
    const snapshot = normalizeCodexRateLimits(
      {
        rateLimits: {
          limitId: "codex",
          primary: {
            usedPercent: 25,
            windowDurationMins: 300,
            resetsAt: 1795494000,
          },
          secondary: {
            usedPercent: 84,
            windowDurationMins: 10080,
            resetsAt: 1795633200,
          },
        },
      },
      1000,
    );
    expect(snapshot).toEqual({
      observedAt: 1000,
      status: "allowed_warning",
      rateLimitType: "five_hour",
      resetsAt: 1795494000_000,
      windows: [
        {
          type: "five_hour",
          windowDurationMins: 300,
          utilization: 0.25,
          resetsAt: 1795494000_000,
          status: "allowed",
        },
        {
          type: "seven_day",
          windowDurationMins: 10080,
          utilization: 0.84,
          resetsAt: 1795633200_000,
          status: "allowed_warning",
        },
      ],
    });
  });

  test("primary が週間枠のみ（secondary: null）や任意の時間幅でもそのまま保持する", () => {
    const weeklyOnly = normalizeCodexRateLimits(
      {
        ordinaryUsageAllowed: false,
        rateLimits: {
          primary: {
            usedPercent: 100,
            windowDurationMins: 10080,
            resetsAt: 1795633200,
          },
          secondary: null,
        },
      },
      2000,
    );
    expect(weeklyOnly).toEqual({
      observedAt: 2000,
      status: "rejected",
      rateLimitType: "seven_day",
      resetsAt: 1795633200_000,
      windows: [
        {
          type: "seven_day",
          windowDurationMins: 10080,
          utilization: 1,
          resetsAt: 1795633200_000,
          status: "rejected",
        },
      ],
    });

    const custom = normalizeCodexRateLimits(
      {
        rateLimits: {
          primary: {
            usedPercent: 42,
            windowDurationMins: 90,
            resetsAt: 1795494000,
          },
        },
      },
      3000,
    );
    expect(custom?.windows[0]).toMatchObject({
      type: "mins_90",
      windowDurationMins: 90,
      utilization: 0.42,
    });
  });

  test("枠が 1 つも無い場合は null を返す", () => {
    expect(normalizeCodexRateLimits({ rateLimits: {} }, 0)).toBeNull();
    expect(normalizeCodexRateLimits(null, 0)).toBeNull();
  });
});
