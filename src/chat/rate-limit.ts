import type { SDKRateLimitInfo } from "@anthropic-ai/claude-agent-sdk";

export type RateLimitStatus = "allowed" | "allowed_warning" | "rejected";

/** 利用枠の 1 つの窓（5 時間・7 日間など）。 */
export type RateLimitWindow = {
  /** five_hour / seven_day / seven_day_opus など。 */
  type: string;
  /** 枠の時間幅（分）。Codex のように応答で時間幅が返る場合に保持する（#549）。 */
  windowDurationMins?: number | null;
  /** 使った割合（0〜1）。分からなければ null。 */
  utilization: number | null;
  /** リセットされる時刻（エポックミリ秒）。分からなければ null。 */
  resetsAt: number | null;
  status: RateLimitStatus | null;
};

/** 最後に観測した利用枠（#116）。 */
export type RateLimitSnapshot = {
  /** 観測した時刻（エポックミリ秒）。 */
  observedAt: number;
  /** いちばん厳しい枠の状態（rate_limit_event の status）。 */
  status: RateLimitStatus;
  /** status の対象の枠。 */
  rateLimitType: string | null;
  resetsAt: number | null;
  windows: RateLimitWindow[];
};

const STATUSES: readonly string[] = ["allowed", "allowed_warning", "rejected"];

const statusOf = (value: unknown): RateLimitStatus | null =>
  typeof value === "string" && STATUSES.includes(value)
    ? (value as RateLimitStatus)
    : null;

const numberOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

/** 秒・ミリ秒のどちらで来ても、エポックミリ秒にする。 */
const toMs = (value: unknown): number | null => {
  const n = numberOf(value);
  if (n === null) return null;
  return n < 1e12 ? n * 1000 : n;
};

/**
 * rate_limit_event の情報を、表示に使う形にする。
 *
 * 実機では型に無い `unifiedWindows`（枠ごとの利用率とリセット時刻）も届く（docs/spikes/rate-limits.md）。
 * あればそれを使い、無ければ型にある 1 つの枠だけを使う。
 */
export const normalizeRateLimit = (
  info: SDKRateLimitInfo,
  observedAt: number,
): RateLimitSnapshot => {
  const unified = (info as { unifiedWindows?: unknown }).unifiedWindows;
  const windows: RateLimitWindow[] =
    typeof unified === "object" && unified !== null
      ? Object.entries(unified as Record<string, unknown>).flatMap(
          ([type, value]) => {
            if (typeof value !== "object" || value === null) return [];
            const w = value as Record<string, unknown>;
            return [
              {
                type,
                utilization: numberOf(w.utilization),
                resetsAt: toMs(w.resetsAt),
                status: statusOf(w.status),
              },
            ];
          },
        )
      : [];
  if (windows.length === 0 && info.rateLimitType !== undefined) {
    windows.push({
      type: info.rateLimitType,
      utilization: numberOf(info.utilization),
      resetsAt: toMs(info.resetsAt),
      status: statusOf(info.status),
    });
  }
  return {
    observedAt,
    status: statusOf(info.status) ?? "allowed",
    rateLimitType: info.rateLimitType ?? null,
    resetsAt: toMs(info.resetsAt),
    windows,
  };
};

const CODEX_WARNING_PERCENT = 80;

const codexWindowTypeOf = (
  slot: "primary" | "secondary",
  durationMins: number | null,
): string => {
  if (durationMins === 300) return "five_hour";
  if (durationMins === 10080) return "seven_day";
  return durationMins !== null && durationMins > 0
    ? `mins_${durationMins}`
    : slot;
};

const parseCodexWindow = (
  slot: "primary" | "secondary",
  raw: unknown,
): RateLimitWindow | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const usedPercent = numberOf(record.usedPercent);
  const rawDuration = numberOf(record.windowDurationMins);
  const durationMins =
    rawDuration !== null && rawDuration > 0 ? Math.round(rawDuration) : null;
  const resetsAt = toMs(record.resetsAt);
  if (usedPercent === null && resetsAt === null && durationMins === null) {
    return undefined;
  }
  const utilization =
    usedPercent === null ? null : Math.max(0, usedPercent) / 100;
  const status: RateLimitStatus | null =
    usedPercent === null
      ? null
      : usedPercent >= 100
        ? "rejected"
        : usedPercent >= CODEX_WARNING_PERCENT
          ? "allowed_warning"
          : "allowed";
  return {
    type: codexWindowTypeOf(slot, durationMins),
    windowDurationMins: durationMins,
    utilization,
    resetsAt,
    status,
  };
};

/**
 * Codex App Server の `account/rateLimits/read` の応答（または `account/rateLimits/updated` 通知）を、
 * 共通の RateLimitSnapshot に変換する（#549）。
 * 枠が 1 つも読めなければ null。
 */
export const normalizeCodexRateLimits = (
  raw: unknown,
  observedAt: number,
): RateLimitSnapshot | null => {
  if (typeof raw !== "object" || raw === null) return null;
  const root = raw as Record<string, unknown>;
  const bucket =
    typeof root.rateLimits === "object" && root.rateLimits !== null
      ? (root.rateLimits as Record<string, unknown>)
      : root;
  const windows = [
    parseCodexWindow("primary", bucket.primary),
    parseCodexWindow("secondary", bucket.secondary),
  ].filter((window): window is RateLimitWindow => window !== undefined);
  if (windows.length === 0) return null;

  const ordinaryDisallowed = root.ordinaryUsageAllowed === false;
  const rejectedWindow = windows.find((w) => w.status === "rejected");
  const warningWindow = windows.find((w) => w.status === "allowed_warning");
  const status: RateLimitStatus =
    ordinaryDisallowed || rejectedWindow !== undefined
      ? "rejected"
      : warningWindow !== undefined
        ? "allowed_warning"
        : "allowed";
  const focus = rejectedWindow ?? windows[0];
  return {
    observedAt,
    status,
    rateLimitType: focus?.type ?? null,
    resetsAt: focus?.resetsAt ?? null,
    windows,
  };
};
