import { agentSwitchIn } from "../../chat/agent-switch.ts";
import type {
  ChatMessageMetadata,
  ChatUIMessage,
} from "../../chat/chat-service.ts";
import type { PromptCacheObservation } from "../../provider/map-stream.ts";
import type { ProviderPromptCacheObservation } from "../../provider/prompt-cache.ts";

/**
 * プロンプトキャッシュの推定（#103）。
 *
 * - `active`: 期限（エポックミリ秒）が分かる。過ぎていれば期限切れ
 * - `unknown`: キャッシュを観測できない・TTL を決められない（reason に理由）
 * - `none`: まだ回答が無い（何も出さない）
 */
export type PromptCacheEstimate =
  | {
      state: "active";
      expiresAt: number;
      ttlSeconds: number;
      source?: ProviderPromptCacheObservation["source"];
    }
  | { state: "unknown"; reason: string }
  | { state: "none" };

const TTL_5M = 5 * 60;
const TTL_1H = 60 * 60;
/**
 * Codex のキャッシュの残り時間の目安（#682）。Codex は期限を返さないので、最後のリクエストから数える。
 * ChatGPT でサインインした Codex で、最初のターンから 1・6・16・31・61 分後に再開すると、
 * どれも最初のターンの分がキャッシュから読まれた（2026-12-12 の実測）。ただし保持時間は保証されない。
 * OpenAI の資料では、GPT-5.6 以降の既定の最短の保持時間は 30 分（読み込むたびに延び、それより長く
 * 残ることもある）なので、長く見積もりすぎないよう、その最短の 30 分にする。
 */
const TTL_CODEX_ESTIMATE = 30 * 60;

const activeAnswers = (messages: readonly ChatUIMessage[]) =>
  messages
    .slice(
      messages.findLastIndex(
        (message) => agentSwitchIn(message) !== undefined,
      ) + 1,
    )
    .filter((message) => message.role === "assistant");

type Ttl = number | "mixed" | undefined;

/** 書き込みの内訳から TTL を決める。書き込みが無ければ undefined。 */
const ttlOfWrite = (cache: PromptCacheObservation): Ttl => {
  const has5m = cache.cacheWrite5mTokens > 0;
  const has1h = cache.cacheWrite1hTokens > 0;
  if (has5m && has1h) return "mixed";
  if (has1h) return TTL_1H;
  if (has5m) return TTL_5M;
  return undefined;
};

/**
 * 会話の回答から、プロンプトキャッシュの期限を見積もる。
 *
 * 最後のモデルリクエストの開始時刻に TTL を足す。読み込みだけのリクエストは、
 * それより前に書き込んだときの TTL で延長されたものとみなす。
 * 中断などで観測が無い回答は飛ばす（より古いリクエストを使うので、長めには見積もらない）。
 *
 * @param model 次に送るときのモデル。最後の回答と違えばキャッシュは使えない
 */
export const estimatePromptCache = (
  messages: readonly ChatUIMessage[],
  model: string,
): PromptCacheEstimate => {
  const answers = activeAnswers(messages);
  if (answers.length === 0) return { state: "none" };
  return estimateFromObservations(
    answers.flatMap((m) => {
      const cache = promptCacheOf(m.metadata);
      return cache === undefined ? [] : [{ cache, model: m.metadata?.model }];
    }),
    model,
  );
};

export const promptCacheOf = (metadata?: ChatMessageMetadata | null) =>
  metadata?.promptCache ?? metadata?.claudeCode?.promptCache;

/** 回答 1 件分の、キャッシュの観測値と、その回答のモデル。 */
export type PromptCacheObserved = {
  cache: PromptCacheObservation | ProviderPromptCacheObservation;
  model: string | undefined;
};

/**
 * 観測値（会話の古い順）から期限を見積もる。メッセージを読まずに済むよう、サーバでも使う（左ペインの印。#515）。
 * 回答があることは呼び出し側で確かめる。
 */
export const estimateFromObservations = (
  observed: readonly PromptCacheObserved[],
  model: string,
): Exclude<PromptCacheEstimate, { state: "none" }> => {
  const last = observed.at(-1);
  if (last === undefined) {
    return {
      state: "unknown",
      reason: "この会話ではキャッシュの情報を取得できていません。",
    };
  }
  if (last.model !== undefined && last.model !== model) {
    return {
      state: "unknown",
      reason: "モデルを変えたため、次の送信ではキャッシュを使えません。",
    };
  }
  const { cache } = last;
  if ("source" in cache) {
    if (
      cache.source === "codex" &&
      ((cache.cacheReadTokens ?? 0) > 0 || (cache.cacheWriteTokens ?? 0) > 0)
    ) {
      return {
        state: "active",
        source: "codex",
        expiresAt: cache.observedAt + TTL_CODEX_ESTIMATE * 1000,
        ttlSeconds: TTL_CODEX_ESTIMATE,
      };
    }
    if (cache.source === "copilot" && cache.expiresAt !== undefined) {
      return {
        state: "active",
        source: "copilot",
        expiresAt: cache.expiresAt,
        ttlSeconds: Math.max(1, (cache.expiresAt - cache.observedAt) / 1000),
      };
    }
    return {
      state: "unknown",
      reason:
        cache.source === "copilot"
          ? // Claude・GPT 系のモデルは期限を返すが、Gemini・Grok などは返さない（2026-12-12 の実測）
            "最後のリクエストのキャッシュ期限が GitHub Copilot から返されませんでした（Gemini・Grok などのモデルは期限を返しません）。"
          : "最後のリクエストでキャッシュの読み込み・書き込みを確認できませんでした。",
    };
  }
  if (
    cache.cacheReadTokens +
      cache.cacheWrite5mTokens +
      cache.cacheWrite1hTokens ===
    0
  ) {
    return {
      state: "unknown",
      reason: "最後のリクエストではキャッシュが使われていません。",
    };
  }
  let ttl = ttlOfWrite(cache);
  if (ttl === undefined) {
    // 読み込みだけ。前に書き込んだときの TTL で延長されたとみなす
    for (const earlier of observed.slice(0, -1).reverse()) {
      if ("source" in earlier.cache) break;
      ttl = ttlOfWrite(earlier.cache);
      if (ttl !== undefined) break;
    }
  }
  if (ttl === "mixed") {
    return {
      state: "unknown",
      reason:
        "TTL の異なるキャッシュが混在しているため、残り時間を決められません。",
    };
  }
  if (ttl === undefined) {
    return {
      state: "unknown",
      reason: "キャッシュの TTL を確認できません。",
    };
  }
  return {
    state: "active",
    expiresAt: cache.requestStartedAt + ttl * 1000,
    ttlSeconds: ttl,
  };
};

/** 残り時間を「m:ss」で表す（1 時間以上は「h:mm:ss」）。 */
export const formatRemaining = (ms: number): string => {
  const total = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

/** セッション詳細に出す、最後のリクエストのキャッシュの内訳の 1 行（#516）。 */
export type PromptCacheBreakdownRow = {
  label: string;
  tokens: number;
  /** 書き込みの TTL（「TTL 1 時間」など）。 */
  note?: string;
};

/**
 * 会話の最後のモデルリクエストの、プロンプトキャッシュの内訳（#516）。
 *
 * - `observed`: 最後に観測できた回答の読み込み・書き込み・キャッシュなし
 * - `unknown`: 回答はあるが、キャッシュの情報を取得できていない
 * - `none`: まだ回答が無い（何も出さない）
 */
export type PromptCacheBreakdown =
  | { state: "observed"; rows: PromptCacheBreakdownRow[] }
  | { state: "unknown" }
  | { state: "none" };

export const promptCacheBreakdown = (
  messages: readonly ChatUIMessage[],
): PromptCacheBreakdown => {
  const answers = activeAnswers(messages);
  if (answers.length === 0) return { state: "none" };
  const cache = answers
    .map((m) => promptCacheOf(m.metadata))
    .findLast((observed) => observed !== undefined);
  if (cache === undefined) return { state: "unknown" };
  if ("source" in cache) {
    const rows: PromptCacheBreakdownRow[] = [];
    if (cache.cacheReadTokens !== undefined)
      rows.push({ label: "読み込み", tokens: cache.cacheReadTokens });
    if (cache.cacheWriteTokens !== undefined)
      rows.push({ label: "書き込み", tokens: cache.cacheWriteTokens });
    if (cache.uncachedInputTokens !== undefined)
      rows.push({ label: "キャッシュなし", tokens: cache.uncachedInputTokens });
    return rows.length === 0
      ? { state: "unknown" }
      : { state: "observed", rows };
  }
  const rows: PromptCacheBreakdownRow[] = [
    { label: "読み込み", tokens: cache.cacheReadTokens },
  ];
  const { cacheWrite5mTokens: write5m, cacheWrite1hTokens: write1h } = cache;
  if (write5m > 0 && write5m === write1h) {
    // 書き込みの TTL の内訳が無かったとき（両方に同じ値が入る）
    rows.push({ label: "書き込み", tokens: write5m, note: "TTL 不明" });
  } else if (write5m > 0 && write1h > 0) {
    rows.push(
      { label: "書き込み", tokens: write5m, note: "TTL 5 分" },
      { label: "書き込み", tokens: write1h, note: "TTL 1 時間" },
    );
  } else if (write1h > 0) {
    rows.push({ label: "書き込み", tokens: write1h, note: "TTL 1 時間" });
  } else if (write5m > 0) {
    rows.push({ label: "書き込み", tokens: write5m, note: "TTL 5 分" });
  } else {
    rows.push({ label: "書き込み", tokens: 0 });
  }
  if (cache.uncachedInputTokens !== undefined) {
    rows.push({ label: "キャッシュなし", tokens: cache.uncachedInputTokens });
  }
  return { state: "observed", rows };
};
