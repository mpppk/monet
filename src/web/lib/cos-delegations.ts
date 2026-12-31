import type { Delegation } from "./conversation-graph.ts";
import type { ApiClient } from "./orpc.ts";

export type CosRow = Awaited<ReturnType<ApiClient["cos"]["list"]>>[number];

const RUNNING = ["生成中", "承認待ち", "入力待ち", "予約中"];
/** 見出しに出す順。気付いてほしいものを先に並べる。 */
const LABELS = ["エラー", "中断", "進行中", "開始待ち", "回答終了"] as const;
export type CosCount = { label: (typeof LABELS)[number]; count: number };

/** 担当のどれかの依頼が、ルーティンで実行条件を確認しながら待っている会話。 */
const waitingChats = (rows: readonly CosRow[]) =>
  new Set(rows.flatMap((row) => (row.routineWait ? [row.chatId] : [])));

const countBy = (
  rows: readonly CosRow[],
  waiting: ReturnType<typeof waitingChats>,
): CosCount[] => {
  const states = rows.map(({ chatId, report }) =>
    waiting.has(chatId) ? "開始待ち" : report?.state,
  );
  return LABELS.map((label) => ({
    label,
    count: states.filter((state) =>
      label === "進行中"
        ? state !== undefined && RUNNING.includes(state)
        : state === label,
    ).length,
  }));
};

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
  const waiting = waitingChats(rows);
  // 回答の終了は仕事の完了ではないので、タスクの状態だけで外す。
  const delegated = sent.filter((row) => row.taskStatus !== "done");
  return {
    proposals: rows.filter((row) => !row.chatId),
    delegated,
    latest,
    /** 完了したタスクの担当も含めた、動いている担当の数。 */
    active:
      countBy(latest, waiting).find((item) => item.label === "進行中")?.count ??
      0,
    counts: countBy(
      latest.filter((row) => delegated.includes(row)),
      waiting,
    ).filter((item) => item.count > 0),
  };
};

/** 分岐・経路グラフに出す担当。タスクが完了した依頼も含める。 */
export const graphDelegations = (rows: readonly CosRow[]): Delegation[] => {
  const waiting = waitingChats(rows);
  return rows.flatMap((row) =>
    row.chatId && row.report
      ? [
          {
            sourceId: row.sourceId,
            chatId: row.chatId,
            state: waiting.has(row.chatId) ? "開始待ち" : row.report.state,
            task: row.taskName || "タスク",
            worker: row.chatName || row.proposal.title,
          },
        ]
      : [],
  );
};
