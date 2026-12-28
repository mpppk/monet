import { ChevronDown, ChevronRight } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import type { AgentId } from "../../db/schema.ts";
import {
  CONVERSATION_USAGE_KINDS,
  USAGE_KIND_LABELS,
} from "../../usage/kinds.ts";
import type { ApiClient } from "../lib/orpc.ts";
import {
  formatTokens,
  formatUsageCost,
  USAGE_PERIODS,
  type UsagePeriod,
  usagePeriodStart,
} from "../lib/usage-period.ts";
import { AGENT_NAMES } from "./agent-picker.tsx";
import { Button } from "./ui/button.tsx";
import { Dialog, DialogFooter } from "./ui/dialog.tsx";
import { HelpTooltip } from "./ui/help-tooltip.tsx";

type SummaryRow = Awaited<
  ReturnType<ApiClient["usage"]["summary"]>
>["rows"][number];
type BreakdownRow = Awaited<
  ReturnType<ApiClient["usage"]["breakdown"]>
>["rows"][number];

type Sums = Pick<
  SummaryRow,
  | "calls"
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "cacheCreationTokens"
  | "costUsd"
  | "costUnknownCalls"
>;

const keyOf = (row: SummaryRow) =>
  JSON.stringify([row.kind, row.model, row.agent, row.cache]);

/** 処理の名前。会話の回答は、キャッシュの読み込みあり・なしを添える。 */
const cacheLabelOf = (row: SummaryRow) =>
  CONVERSATION_USAGE_KINDS.includes(row.kind)
    ? `キャッシュの読み込み${row.cache === "read" ? "あり" : "なし"}`
    : undefined;

const kindLabelOf = (row: SummaryRow) => {
  const label = USAGE_KIND_LABELS[row.kind];
  const cache = cacheLabelOf(row);
  return cache === undefined ? label : `${label}（${cache}）`;
};

/** モデル名。Claude Code 以外の AI は、AI の名前を添える。 */
const modelLabelOf = (row: { model: string; agent: string }) =>
  row.agent === "claude-code"
    ? row.model
    : `${row.model}（${AGENT_NAMES[row.agent as AgentId] ?? row.agent}）`;

const total = (rows: readonly Sums[]): Sums =>
  rows.reduce<Sums>(
    (sum, row) => ({
      calls: sum.calls + row.calls,
      inputTokens: sum.inputTokens + row.inputTokens,
      outputTokens: sum.outputTokens + row.outputTokens,
      cacheReadTokens: sum.cacheReadTokens + row.cacheReadTokens,
      cacheCreationTokens: sum.cacheCreationTokens + row.cacheCreationTokens,
      costUsd: Math.round((sum.costUsd + row.costUsd) * 1e9) / 1e9,
      costUnknownCalls: sum.costUnknownCalls + row.costUnknownCalls,
    }),
    {
      calls: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheCreationTokens: 0,
      costUsd: 0,
      costUnknownCalls: 0,
    },
  );

/** 数の列（回数・トークン・費用の目安）。 */
const NumberCells = ({ sums }: { sums: Sums }) => (
  <>
    <td className="px-2 py-1.5 text-right tabular-nums">{sums.calls}</td>
    <td className="px-2 py-1.5 text-right tabular-nums">
      {formatTokens(sums.inputTokens)}
    </td>
    <td className="px-2 py-1.5 text-right tabular-nums">
      {formatTokens(sums.outputTokens)}
    </td>
    <td className="px-2 py-1.5 text-right tabular-nums">
      {formatTokens(sums.cacheReadTokens)}
    </td>
    <td className="px-2 py-1.5 text-right tabular-nums">
      {formatTokens(sums.cacheCreationTokens)}
    </td>
    <td className="px-2 py-1.5 text-right tabular-nums">
      {formatUsageCost(sums)}
    </td>
  </>
);

/** 内訳の行の名前（タスク・会話）。削除したものは、そうと分かるように出す。 */
const breakdownLabelOf = (row: BreakdownRow) => {
  const task =
    row.taskId === null ? "タスクなし" : (row.taskName ?? "削除したタスク");
  if (row.chatId === null) return task;
  const chat =
    row.chatTitle === null
      ? "削除した会話"
      : row.chatTitle === ""
        ? "無題の会話"
        : row.chatTitle;
  return `${task} / ${chat}`;
};

/** 集計の 1 行を開いたときの、タスク・会話ごとの内訳。 */
const Breakdown = ({
  api,
  since,
  row,
}: {
  api: ApiClient;
  since: number;
  row: SummaryRow;
}) => {
  const [rows, setRows] = useState<BreakdownRow[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    api.usage
      .breakdown({
        since,
        kind: row.kind,
        model: row.model,
        agent: row.agent,
        cache: row.cache,
      })
      .then(
        (result) => {
          if (!cancelled) setRows(result.rows);
        },
        (cause: unknown) => {
          if (!cancelled) {
            setError(
              `内訳を読み込めませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
            );
          }
        },
      );
    return () => {
      cancelled = true;
    };
  }, [api, since, row]);
  if (error !== undefined || rows === undefined) {
    return (
      <tr>
        <td
          colSpan={8}
          className="px-2 py-1.5 pl-8 text-muted-foreground text-xs"
          role={error === undefined ? "status" : "alert"}
        >
          {error ?? "内訳を読み込み中…"}
        </td>
      </tr>
    );
  }
  return rows.map((item) => (
    <tr
      key={JSON.stringify([item.taskId, item.chatId])}
      className="bg-muted/30 text-muted-foreground text-xs"
    >
      <td colSpan={2} className="max-w-0 truncate px-2 py-1.5 pl-8">
        <span title={breakdownLabelOf(item)}>{breakdownLabelOf(item)}</span>
      </td>
      <NumberCells sums={item} />
    </tr>
  ));
};

/**
 * 処理の種類・モデルごとのトークン使用量（#489）。期間を選び、行を開くとタスク・会話ごとの内訳を見られる。
 */
type ToolGroups = Awaited<ReturnType<ApiClient["usage"]["tools"]>>;
const originLabels = {
  task: "タスク",
  routine: "ルーティン",
  unassigned: "未所属",
};

const ToolUsage = ({ api, since }: { api: ApiClient; since: number }) => {
  const [groups, setGroups] = useState<ToolGroups>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let active = true;
    api.usage
      .tools({ since })
      .then((data) => {
        if (active) setGroups(data);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [api, since]);
  if (failed)
    return <p role="alert">ツールの使用状況を読み込めませんでした。</p>;
  if (!groups) return <p role="status">集計中…</p>;
  if (groups.length === 0) return <p>この期間に回答のある会話はありません。</p>;
  return (
    <div className="min-h-0 space-y-5 overflow-auto">
      {groups.map((group) => (
        <section key={group.origin} className="space-y-2">
          <h3 className="font-semibold text-sm">
            {originLabels[group.origin]}{" "}
            <span className="font-normal text-muted-foreground">
              （{group.total} 会話）
            </span>
          </h3>
          {group.tools.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              ツールの呼び出しはありません。
            </p>
          ) : (
            <div className="overflow-auto rounded-lg border">
              <table className="w-full text-right text-sm tabular-nums">
                <thead className="whitespace-nowrap bg-muted text-muted-foreground">
                  <tr>
                    {[
                      "ツール",
                      "使用した会話",
                      "使用率",
                      "呼び出し",
                      "ToolSearch で読み込み",
                    ].map((label) => (
                      <th
                        key={label}
                        scope="col"
                        className="px-3 py-2 font-medium first:text-left"
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {group.tools.map((tool) => (
                    <tr key={tool.name} className="border-t">
                      <th
                        scope="row"
                        className="wrap-anywhere px-3 py-2 text-left font-mono font-normal"
                      >
                        {tool.name}
                      </th>
                      <td className="px-3">{tool.used}</td>
                      <td className="px-3">
                        {((tool.used / group.total) * 100).toFixed(1)}%
                      </td>
                      <td className="px-3">{tool.calls}</td>
                      <td className="px-3">{tool.loads}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {group.unknown > 0 && (
            <p className="text-muted-foreground text-xs">
              ツール名の記録がない読み込み {group.unknown}{" "}
              件は、ツールごとの回数から除いています。
            </p>
          )}
        </section>
      ))}
    </div>
  );
};

export const UsageDialog = ({
  open,
  onClose,
  api,
}: {
  open: boolean;
  onClose: () => void;
  api: ApiClient;
}) => {
  const [showTools, setShowTools] = useState(false);
  const [period, setPeriod] = useState<UsagePeriod>("7d");
  const [since, setSince] = useState(() => usagePeriodStart("7d", new Date()));
  const [rows, setRows] = useState<SummaryRow[]>();
  const [error, setError] = useState<string>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  // 開くたび・期間を変えるたびに、今の時刻から数え直す
  useEffect(() => {
    if (!open) return;
    setSince(usagePeriodStart(period, new Date()));
  }, [open, period]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setRows(undefined);
    setError(undefined);
    setExpanded(new Set());
    api.usage.summary({ since }).then(
      (result) => {
        if (!cancelled) setRows(result.rows);
      },
      (cause: unknown) => {
        if (!cancelled) {
          setError(
            `使用量を読み込めませんでした: ${cause instanceof Error ? cause.message : String(cause)}`,
          );
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, open, since]);

  const toggle = (key: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(key)) next.add(key);
      return next;
    });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title="使用量"
      help="Claude などを呼んだときのトークンの使用量を、処理の種類・モデルごとに出します。費用はサブスクリプションでは実際の請求ではなく、SDK が返す目安です。"
      className="max-w-5xl"
    >
      <label className="flex items-center gap-2 text-sm">
        期間
        <select
          className="rounded-md border bg-background px-2 py-1"
          value={period}
          onChange={(event) => setPeriod(event.target.value as UsagePeriod)}
        >
          {USAGE_PERIODS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <div className="flex items-center gap-1">
        <Button
          variant={!showTools ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={!showTools}
          onClick={() => setShowTools(false)}
        >
          トークン
        </Button>
        <Button
          variant={showTools ? "secondary" : "ghost"}
          size="sm"
          aria-pressed={showTools}
          onClick={() => setShowTools(true)}
        >
          ツール
        </Button>
        <HelpTooltip label="ツールの使用率">
          期間内に回答がある会話のうち、そのツールを呼び出した会話の割合です。分岐で引き継いだ履歴は除きます。ToolSearch
          で読み込んだだけでは使用に含めません。集計はこの端末のデータベース内で行います。
        </HelpTooltip>
      </div>
      {showTools ? (
        open && <ToolUsage key={since} api={api} since={since} />
      ) : error !== undefined ? (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      ) : rows === undefined ? (
        <p role="status" className="text-muted-foreground text-sm">
          読み込み中…
        </p>
      ) : rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          この期間の記録はありません。記録は、この機能が入ったあとの呼び出しから残ります。
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full table-fixed border-collapse text-sm">
            <caption className="sr-only">
              処理の種類・モデルごとの使用量
            </caption>
            <colgroup>
              <col className="w-[30%]" />
              <col className="w-[16%]" />
              <col className="w-[6%]" />
              <col className="w-[9%]" />
              <col className="w-[9%]" />
              <col className="w-[11%]" />
              <col className="w-[10%]" />
              <col className="w-[9%]" />
            </colgroup>
            <thead>
              <tr className="border-b text-muted-foreground text-xs">
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  処理
                </th>
                <th scope="col" className="px-2 py-1.5 text-left font-medium">
                  モデル
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  回数
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  入力
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  出力
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  キャッシュ読み込み
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  キャッシュ作成
                </th>
                <th scope="col" className="px-2 py-1.5 text-right font-medium">
                  費用の目安
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const key = keyOf(row);
                const open = expanded.has(key);
                const label = kindLabelOf(row);
                return (
                  <Fragment key={key}>
                    <tr className="border-b">
                      <th
                        scope="row"
                        className="px-1 py-1 text-left font-normal"
                      >
                        <button
                          type="button"
                          className="flex w-full min-w-0 items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-accent"
                          aria-expanded={open}
                          aria-label={`${label}・${modelLabelOf(row)}の内訳`}
                          onClick={() => toggle(key)}
                        >
                          {open ? (
                            <ChevronDown
                              className="size-3.5 shrink-0"
                              aria-hidden
                            />
                          ) : (
                            <ChevronRight
                              className="size-3.5 shrink-0"
                              aria-hidden
                            />
                          )}
                          {/* キャッシュの読み込みの有無は、名前の下に小さく出す（列の幅に収める） */}
                          <span className="flex min-w-0 flex-col" title={label}>
                            <span className="truncate">
                              {USAGE_KIND_LABELS[row.kind]}
                            </span>
                            {cacheLabelOf(row) !== undefined && (
                              <span className="truncate text-muted-foreground text-xs">
                                {cacheLabelOf(row)}
                              </span>
                            )}
                          </span>
                        </button>
                      </th>
                      <td
                        className="truncate px-2 py-1.5"
                        title={modelLabelOf(row)}
                      >
                        {modelLabelOf(row)}
                      </td>
                      <NumberCells sums={row} />
                    </tr>
                    {open && <Breakdown api={api} since={since} row={row} />}
                  </Fragment>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="font-medium">
                <th scope="row" colSpan={2} className="px-2 py-1.5 text-left">
                  合計
                </th>
                <NumberCells sums={total(rows)} />
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={onClose}>
          閉じる
        </Button>
      </DialogFooter>
    </Dialog>
  );
};
