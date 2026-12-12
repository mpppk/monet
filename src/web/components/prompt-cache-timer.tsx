import { Timer } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { ChatUIMessage } from "../../chat/chat-service.ts";
import type { AgentId } from "../../db/schema.ts";
import { estimatePromptCache, formatRemaining } from "../lib/prompt-cache.ts";

const MINUTE_MS = 60_000;

const NOTE =
  "直近のリクエストの開始時刻と TTL から見積もった目安です。次の送信でキャッシュが使われることは保証されません。";

/** プロンプトキャッシュの推定残り時間（#103）。期限は時刻で持ち、毎秒数え直す。 */
export const PromptCacheTimer = ({
  agent,
  messages,
  model,
  busy,
  autoCompacting,
  autoCompactionStartsAt,
}: {
  agent: AgentId;
  messages: ChatUIMessage[];
  model: string;
  busy: boolean;
  autoCompacting: boolean;
  autoCompactionStartsAt: number | undefined;
}) => {
  const estimate = useMemo(
    () => estimatePromptCache(messages, model),
    [messages, model],
  );
  const [now, setNow] = useState(() => Date.now());
  const counting =
    (estimate.state === "active" && !busy) ||
    autoCompactionStartsAt !== undefined;
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [counting]);

  const untilCompaction =
    autoCompactionStartsAt === undefined ? 0 : autoCompactionStartsAt - now;
  const compactionLabel = autoCompacting
    ? "自動コンパクション中"
    : untilCompaction > 0 && untilCompaction < 5 * MINUTE_MS
      ? `あと${Math.ceil(untilCompaction / MINUTE_MS)}分で自動コンパクションが開始されます`
      : undefined;
  const compactionStatus =
    compactionLabel === undefined ? null : (
      <span className="text-muted-foreground text-xs">{compactionLabel}</span>
    );

  if (busy || estimate.state === "none") return compactionStatus;
  // 画面には時計アイコンと残り時間（または状態）だけを出し、
  // 何のタイマーかはツールチップと読み上げで伝える（#184）
  const label =
    estimate.state === "unknown"
      ? "不明"
      : estimate.expiresAt > now
        ? formatRemaining(estimate.expiresAt - now)
        : "期限切れ";
  const spoken =
    estimate.state === "unknown"
      ? "プロンプトキャッシュの残り時間: 不明"
      : estimate.expiresAt > now
        ? `プロンプトキャッシュの残り時間: 約 ${label}`
        : "プロンプトキャッシュ: 期限切れ";
  const title =
    estimate.state === "unknown"
      ? `${spoken}\n${estimate.reason}${agent === "claude-code" ? `\n${NOTE}` : ""}`
      : estimate.source === "codex"
        ? `${spoken}\n最終リクエストから 30 分を目安に表示しています。Codex から期限は返されません。`
        : estimate.source === "copilot"
          ? `${spoken}\nGitHub Copilot が報告した期限（${new Date(estimate.expiresAt).toLocaleTimeString()} まで）`
          : `${spoken}\nTTL ${estimate.ttlSeconds >= 3600 ? "1 時間" : "5 分"}（${new Date(
              estimate.expiresAt,
            ).toLocaleTimeString()} まで）\n${NOTE}`;
  return (
    <span className="flex flex-wrap items-center gap-x-2">
      <span
        className="flex shrink-0 items-center gap-1 text-muted-foreground text-xs"
        title={title}
        role="img"
        aria-label={spoken}
        data-testid="prompt-cache"
      >
        <Timer className="size-3.5" aria-hidden="true" />
        <span aria-hidden="true">{label}</span>
      </span>
      {compactionStatus}
    </span>
  );
};
