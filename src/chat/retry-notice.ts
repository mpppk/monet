export type RetryNotice = {
  message: string;
  attempt?: number;
  maximum?: number;
  retryAt?: number;
};

/** Claude の api_retry と Codex の willRetry 通知。通知にない上限や待ち時間は推測しない。 */
export function retryNotice(
  raw: unknown,
  now = Date.now(),
): RetryNotice | undefined {
  if (!raw || typeof raw !== "object") return;
  const value = raw as Record<string, unknown>;
  if (value.type !== "system" || value.subtype !== "api_retry") return;
  const status =
    typeof value.error_status === "number" ? `HTTP ${value.error_status} ` : "";
  const message = typeof value.error === "string" ? value.error.trim() : "";
  const match = message.match(
    /(?:reconnecting|retrying)\.*\s*(\d+)\s*\/\s*(\d+)/i,
  );
  const details =
    typeof value.details === "string"
      ? value.details.replace(/, url: .*/i, "").trim()
      : "";
  const reason = [
    message.replace(/^(?:reconnecting|retrying)\.*\s*\d+\s*\/\s*\d+[: ]*/i, ""),
    details,
  ]
    .filter(Boolean)
    .join("\n");
  const attempt = value.attempt ?? (match ? Number(match[1]) : undefined);
  const maximum = value.max_retries ?? (match ? Number(match[2]) : undefined);
  const delay = value.retry_delay_ms;
  return {
    message: status + (reason || "AI への接続に失敗しました。"),
    ...(typeof attempt === "number" && attempt > 0 ? { attempt } : {}),
    ...(typeof maximum === "number" && maximum > 0 ? { maximum } : {}),
    ...(typeof delay === "number" && delay >= 0 && Number.isFinite(now + delay)
      ? { retryAt: now + delay }
      : {}),
  };
}
