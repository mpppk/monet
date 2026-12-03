/**
 * 使用量の画面（#489）の期間と表示。今日は、ブラウザの時刻での今日の 0 時から。
 */
export const USAGE_PERIODS = [
  { value: "today", label: "今日" },
  { value: "7d", label: "過去 7 日" },
  { value: "30d", label: "過去 30 日" },
  { value: "90d", label: "過去 90 日" },
] as const;

export type UsagePeriod = (typeof USAGE_PERIODS)[number]["value"];

const DAY_MS = 24 * 60 * 60 * 1000;

/** 期間の始まり（ミリ秒）。 */
export const usagePeriodStart = (period: UsagePeriod, now: Date): number => {
  if (period === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return start.getTime();
  }
  const days = period === "7d" ? 7 : period === "30d" ? 30 : 90;
  return now.getTime() - days * DAY_MS;
};

/** トークン数（3 桁区切り）。 */
export const formatTokens = (value: number): string =>
  value.toLocaleString("ja-JP");

/**
 * 費用の目安。分からない回があれば「一部不明」と添え、すべて分からなければ「—」。
 * 1 セント未満も見えるよう、4 桁まで出す。
 */
export const formatUsageCost = (sums: {
  calls: number;
  costUsd: number;
  costUnknownCalls: number;
}): string => {
  if (sums.calls > 0 && sums.costUnknownCalls === sums.calls) return "—";
  const cost = `$${sums.costUsd.toFixed(4)}`;
  return sums.costUnknownCalls > 0 ? `${cost}（一部不明）` : cost;
};
