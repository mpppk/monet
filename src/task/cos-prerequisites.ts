/**
 * 前提タスクの判定。自動委任・手動で始める提案の表示・担当の前提待ちで、同じ判定を使う。
 * DB だけを読むので、サーバとは別のプロセス（monet mcp）でも使える。
 */
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import {
  chats,
  cosDelegations as jobs,
  queuedMessages,
  taskChecklistItems,
  tasks,
} from "../db/schema.ts";
import { readAuto } from "./cos-auto-entries.ts";
import { type Proposal, revisionOf, sourceOf } from "./cos-delegations.ts";
import { answerStateOf } from "./cos-start.ts";

type Job = typeof jobs.$inferSelect;
export type WaitingJob = Job & {
  taskId: string;
  chatId: string;
  proposal: Proposal & { waiting: NonNullable<Proposal["waiting"]> };
};

/** 満たされていない前提。完了を待っているだけなら、画面から担当を開けるようにタスクも持つ。 */
export type Unmet = {
  text: string;
  task?: { taskId: string; name: string };
  /** 待っても満たされない。 */
  cycle?: true;
};

/** 理由に並べる前提の数。 */
const MAX_REASONS = 5;
/** 前提の全体が満たされていない理由。満たされていれば null。total は前提の件数。 */
export const unmetText = (unmet: readonly Unmet[], total: number) => {
  const [first] = unmet;
  if (!first) return null;
  if (total === 1) return first.text;
  const texts = unmet.slice(0, MAX_REASONS).map(({ text }) => text);
  const rest = unmet.length - texts.length;
  return `前提${total}件中${unmet.length}件が未完了（${texts.join("、")}${rest > 0 ? `、ほか${rest}件` : ""}）`;
};

/** まだ送信していない提案。 */
export const pendingJobs = (db: Db, env: string): Job[] =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        eq(jobs.environmentId, env),
        eq(jobs.dismissed, false),
        isNull(jobs.chatId),
      ),
    )
    .orderBy(jobs.createdAt)
    .all()
    .filter((j) => sourceOf(db, j.sourceId) === env);

/** 送信したあとで、担当が前提の完了を待っている依頼。env を省くと、すべての環境。 */
export const waitingJobs = (db: Db, env?: string): WaitingJob[] =>
  db
    .select()
    .from(jobs)
    .where(
      and(
        env === undefined ? undefined : eq(jobs.environmentId, env),
        eq(jobs.dismissed, false),
        isNotNull(jobs.chatId),
        isNotNull(jobs.taskId),
        sql`json_extract(${jobs.proposal}, '$.waiting') IS NOT NULL`,
      ),
    )
    .orderBy(jobs.createdAt)
    .all()
    .filter(
      (j): j is WaitingJob => sourceOf(db, j.sourceId) === j.environmentId,
    );

/** CoS が登録した開始を、確認待ちに戻す理由（#1254）。 */
export const cancelledStart = (db: Db, row: Job, start: string) => {
  if (!row.proposal.start) return null;
  if (start !== "requested") return "毎回確認する設定に変わったため";
  const state = answerStateOf(db, row.sourceId, row.proposal.start.questionId);
  if (state === "unsaved") return "登録した回答を保存できなかったため";
  return state === "cancelled"
    ? "登録した回答が最後まで終わらなかったため"
    : null;
};

/** 環境の今の状態で、前提タスクが満たされているかを調べる。 */
export const inspectPrerequisites = (db: Db, env: string) => {
  const { start, entries } = readAuto(db, env);
  const known = db
    .select()
    .from(tasks)
    .where(eq(tasks.environmentId, env))
    .all();
  const list = known.filter((t) => !t.archivedAt);
  const selected = (entries.length ? pendingJobs(db, env) : []).flatMap(
    (row) => {
      // 登録のあとで内容が変わった提案は、待機中として扱わない
      const entry = entries.find(
        (e) => e.id === row.id && e.revision === revisionOf(row.proposal),
      );
      return entry && !cancelledStart(db, row, start)
        ? [{ row, after: entry.after, worktree: entry.worktree }]
        : [];
    },
  );
  const resuming = waitingJobs(db, env);
  const edges = [
    ...selected,
    ...resuming.map((row) => ({ row, after: row.proposal.waiting.after })),
  ];
  const busy = db
    .selectDistinct({
      id: chats.id,
      cwd: chats.cwd,
      env: tasks.environmentId,
      task: chats.taskId,
      status: chats.status,
      queued: isNotNull(queuedMessages.id),
      paused: chats.queuePaused,
    })
    .from(chats)
    .leftJoin(tasks, eq(tasks.id, chats.taskId))
    .leftJoin(queuedMessages, eq(queuedMessages.chatId, chats.id))
    .where(or(ne(chats.status, "idle"), isNotNull(queuedMessages.id)))
    .all();
  // 作業場所を使っている会話。止まった予約も、再開すると同じ場所で動くので含める。
  const active = busy.filter((c) => c.status !== "error" || c.queued);
  const now = Date.now();

  /** 完了したあとでアーカイブしたタスクは、済んだ前提として扱う。 */
  const finished = (id: string) =>
    known.some((t) => t.id === id && t.archivedAt && t.status === "done");
  function blocked(id: string, prerequisite: boolean): Unmet | null {
    if (prerequisite && finished(id)) return null;
    const task = list.find((t) => t.id === id);
    if (!task) return { text: "タスクが見つかりません" };
    if (task.status === "on_hold") return { text: `${task.name} は保留中` };
    if (task.snoozedUntil && task.snoozedUntil.getTime() > now)
      return { text: `${task.name} はスヌーズ中` };
    if (busy.some((c) => c.task === id && c.status === "error"))
      return { text: `${task.name} の会話でエラーが発生しました` };
    if (task.status === "needs_review")
      return { text: `${task.name} は確認待ち` };
    // 委任先が「完了」でも始める。送信か予約を受け付けたときに act が「進行中」に戻す（#1290）
    if (!prerequisite) return null;
    if (task.status !== "done" || active.some((c) => c.task === id))
      return {
        text: `${task.name} の完了待ち`,
        task: { taskId: id, name: task.name },
      };
    if (
      db
        .select()
        .from(taskChecklistItems)
        .where(
          and(
            eq(taskChecklistItems.taskId, id),
            eq(taskChecklistItems.done, false),
          ),
        )
        .get()
    )
      return { text: `${task.name} のチェック項目が未完了` };
    return null;
  }
  /** 前提のうち、満たされていないもの。指定した順に返す。target は、これから始める委任先のタスク。 */
  function unmet(ids: readonly string[], target: string | null): Unmet[] {
    // 前提が多くても、同じタスクは一度だけ調べる
    const checked = new Map<string, Unmet | null>();
    const path = new Set<string>();
    const inspect = (id: string): Unmet | null => {
      if (id === target || path.has(id))
        return { text: "前提タスクの依存が循環しています", cycle: true };
      const known = checked.get(id);
      if (known !== undefined) return known;
      path.add(id);
      const result = chained(id) ?? blocked(id, true);
      path.delete(id);
      checked.set(id, result);
      return result;
    };
    // 前提のタスク自身が、別の前提を待っているとき
    const chained = (id: string): Unmet | null => {
      let found: Unmet | null = null;
      for (const { row, after } of edges) {
        if (row.taskId !== id) continue;
        if (row.error) found ??= { text: "前提の委任に失敗しました" };
        // 循環は待っても満たされないので、ほかの理由があっても最後まで調べて優先する
        for (const next of after) {
          const error = inspect(next);
          if (error?.cycle) return error;
          found ??= error;
        }
      }
      return found;
    };
    return ids.flatMap((id) => inspect(id) ?? []);
  }
  return {
    list,
    known,
    finished,
    selected,
    resuming,
    busy,
    active,
    blocked,
    unmet,
  };
};
