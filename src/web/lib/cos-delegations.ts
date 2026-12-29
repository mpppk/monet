import type { Delegation } from "./conversation-graph.ts";
import type { ApiClient } from "./orpc.ts";

export type CosRow = Awaited<ReturnType<ApiClient["cos"]["list"]>>[number];

const RUNNING = ["生成中", "承認待ち", "入力待ち", "予約中"];
/** 見出しに出す順。気付いてほしいものを先に並べる。 */
const LABELS = ["エラー", "中断", "進行中", "回答終了"] as const;
export type CosCount = { label: (typeof LABELS)[number]; count: number };

const countBy = (rows: readonly CosRow[]): CosCount[] =>
  LABELS.map((label) => ({
    label,
    count: rows.filter(({ report }) =>
      label === "進行中"
        ? report && RUNNING.includes(report.state)
        : report?.state === label,
    ).length,
  }));

/**
 * 依頼を、これから判断するもの（未送信）と開始済みアクション（送信済み）に分ける（#1224）。
 * 表示だけの絞り込みで、追跡の対象（グラフ・見回り・cos_tasks）には影響しない。
 */
export const splitCosRows = (rows: readonly CosRow[]) => {
  const sent = rows.filter((row) => row.chatId);
  // 同じ担当への追加指示では、最新の依頼にだけ現在の結果を表示する。
  const latest = sent.filter(
    (row, index) =>
      sent.findIndex((item) => item.chatId === row.chatId) === index,
  );
  // 回答の終了は仕事の完了ではないので、タスクの状態だけで外す。
  const delegated = sent.filter((row) => row.taskStatus !== "done");
  return {
    proposals: rows.filter((row) => !row.chatId),
    delegated,
    latest,
    /** 完了したタスクの担当も含めた、動いている担当の数。 */
    active: countBy(latest).find((item) => item.label === "進行中")?.count ?? 0,
    counts: countBy(latest.filter((row) => delegated.includes(row))).filter(
      (item) => item.count > 0,
    ),
  };
};

/** 分岐・経路グラフに出す担当。タスクが完了した依頼も含める。 */
export const graphDelegations = (rows: readonly CosRow[]): Delegation[] =>
  rows.flatMap((row) =>
    row.chatId && row.report
      ? [
          {
            sourceId: row.sourceId,
            chatId: row.chatId,
            state: row.report.state,
            task: row.taskName || "タスク",
            worker: row.chatName || row.proposal.title,
          },
        ]
      : [],
  );
