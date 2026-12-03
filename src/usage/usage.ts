/**
 * 使用量の計算と集計（#489）。DB や SDK に触れない純粋な関数。
 */
import type { UsageAmount } from "../db/schema.ts";
import {
  CONVERSATION_USAGE_KINDS,
  isUsageKind,
  USAGE_KINDS,
  type UsageKind,
} from "./kinds.ts";

/** 使用量の数え方。 */
export type UsageTotals = Record<string, UsageAmount>;

const FIELDS = [
  "inputTokens",
  "outputTokens",
  "cacheReadTokens",
  "cacheCreationTokens",
] as const;

const isEmpty = (amount: UsageAmount) =>
  FIELDS.every((field) => amount[field] === 0) && !amount.costUsd;

/**
 * SDK の累計（resume・fork したセッションは元のセッションからの累計）から、今回の呼び出しの分を求める。
 * base は resume・fork した時点の累計。base より減っている（/clear などで数え直した）モデルは、
 * 今回の累計をそのまま今回の分とみなす。使っていないモデルは除く。
 */
export const usageSince = (
  current: UsageTotals,
  base: UsageTotals | undefined,
): UsageTotals => {
  const entries: [string, UsageAmount][] = [];
  for (const [model, now] of Object.entries(current)) {
    const before = base?.[model];
    const reset =
      before === undefined ||
      FIELDS.some((field) => now[field] < before[field]) ||
      (now.costUsd ?? 0) < (before.costUsd ?? 0);
    const amount: UsageAmount = reset
      ? now
      : {
          inputTokens: now.inputTokens - before.inputTokens,
          outputTokens: now.outputTokens - before.outputTokens,
          cacheReadTokens: now.cacheReadTokens - before.cacheReadTokens,
          cacheCreationTokens:
            now.cacheCreationTokens - before.cacheCreationTokens,
          costUsd:
            now.costUsd === null || before.costUsd === null
              ? null
              : roundCost(now.costUsd - before.costUsd),
        };
    if (!isEmpty(amount)) entries.push([model, amount]);
  }
  return Object.fromEntries(entries);
};

/** 浮動小数点の引き算の端数（0.30000000000000004 など）を丸める。 */
const roundCost = (value: number) => Math.round(value * 1e9) / 1e9;

/** 会話の回答の、キャッシュの読み込みの有無。会話以外の処理は null。 */
export type UsageCacheState = "read" | "none" | null;

export type UsageSums = {
  /** 呼び出しの回数。 */
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheCreationTokens: number;
  /** 費用の目安の合計（分かった分だけ）。 */
  costUsd: number;
  /** 費用の目安が分からなかった回数。 */
  costUnknownCalls: number;
};

export type UsageSummaryRow = UsageSums & {
  kind: UsageKind;
  model: string;
  agent: string;
  cache: UsageCacheState;
};

/** 集計に使う、記録の 1 件。 */
export type UsageRecordInput = {
  kind: string;
  agent: string;
  taskId: string | null;
  chatId: string | null;
  models: UsageTotals;
};

const emptySums = (): UsageSums => ({
  calls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheCreationTokens: 0,
  costUsd: 0,
  costUnknownCalls: 0,
});

const add = (sums: UsageSums, amount: UsageAmount) => {
  sums.calls += 1;
  sums.inputTokens += amount.inputTokens;
  sums.outputTokens += amount.outputTokens;
  sums.cacheReadTokens += amount.cacheReadTokens;
  sums.cacheCreationTokens += amount.cacheCreationTokens;
  if (amount.costUsd === null) sums.costUnknownCalls += 1;
  else sums.costUsd = roundCost(sums.costUsd + amount.costUsd);
};

/**
 * 会話の回答は、キャッシュの読み込みがあった回答かで分ける。回答の中で Claude Code が別のモデルを
 * 呼んだ分（タイトルの生成など）も、その回答の側に入れる。
 */
export const cacheStateOf = (
  kind: UsageKind,
  models: UsageTotals,
): UsageCacheState =>
  CONVERSATION_USAGE_KINDS.includes(kind)
    ? Object.values(models).some((amount) => amount.cacheReadTokens > 0)
      ? "read"
      : "none"
    : null;

/** 記録の、モデルごとの使用量を 1 件ずつ取り出す（知らない種類は除く）。 */
const entriesOf = function* (records: Iterable<UsageRecordInput>) {
  for (const record of records) {
    if (!isUsageKind(record.kind)) continue;
    const kind = record.kind;
    const cache = cacheStateOf(kind, record.models);
    for (const [model, amount] of Object.entries(record.models)) {
      yield { record, kind, model, amount, cache };
    }
  }
};

/**
 * 処理の種類・モデル（・AI・キャッシュの読み込みの有無）ごとに集計する。並びは処理の種類の順、
 * 同じ種類の中は費用の目安の大きい順（同じなら入力と出力のトークンの多い順）。
 */
export const summarizeUsage = (
  records: Iterable<UsageRecordInput>,
): UsageSummaryRow[] => {
  const rows = new Map<string, UsageSummaryRow>();
  for (const { record, kind, model, amount, cache } of entriesOf(records)) {
    const key = JSON.stringify([kind, model, record.agent, cache]);
    let row = rows.get(key);
    if (row === undefined) {
      row = { kind, model, agent: record.agent, cache, ...emptySums() };
      rows.set(key, row);
    }
    add(row, amount);
  }
  const order = (kind: UsageKind) => USAGE_KINDS.indexOf(kind);
  const cacheOrder = (cache: UsageCacheState) =>
    cache === "read" ? 0 : cache === "none" ? 1 : 2;
  return [...rows.values()].sort(
    (a, b) =>
      order(a.kind) - order(b.kind) ||
      b.costUsd - a.costUsd ||
      b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens) ||
      a.model.localeCompare(b.model) ||
      cacheOrder(a.cache) - cacheOrder(b.cache),
  );
};

export type UsageRowKey = {
  kind: UsageKind;
  model: string;
  agent: string;
  cache: UsageCacheState;
};

export type UsageBreakdownRow = UsageSums & {
  taskId: string | null;
  chatId: string | null;
};

/**
 * 集計の 1 行の、タスク・会話ごとの内訳。会話の無い処理（推奨アクションなど）は、タスクごとにまとめる。
 * 費用の目安の大きい順。
 */
export const breakdownUsage = (
  records: Iterable<UsageRecordInput>,
  row: UsageRowKey,
): UsageBreakdownRow[] => {
  const groups = new Map<string, UsageBreakdownRow>();
  for (const { record, kind, model, amount, cache } of entriesOf(records)) {
    if (
      kind !== row.kind ||
      model !== row.model ||
      record.agent !== row.agent ||
      cache !== row.cache
    ) {
      continue;
    }
    const key = JSON.stringify([record.taskId, record.chatId]);
    let group = groups.get(key);
    if (group === undefined) {
      group = {
        taskId: record.taskId,
        chatId: record.chatId,
        ...emptySums(),
      };
      groups.set(key, group);
    }
    add(group, amount);
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.costUsd - a.costUsd ||
      b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens),
  );
};
