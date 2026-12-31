import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Result } from "@praha/byethrow";
import { and, desc, eq, like } from "drizzle-orm";
import * as z from "zod";
import type { Db } from "../db/index.ts";
import type { PreferencesRepository } from "../db/preferences-repository.ts";
import type { RateLimitRepository } from "../db/rate-limit-repository.ts";
import {
  appState,
  chats,
  environments,
  cosDelegations as jobs,
  messages,
  tasks,
} from "../db/schema.ts";
import {
  AUTO_KEY_PREFIX,
  autoConfig,
  type CosSettings,
  type cosSettingsInput,
  prerequisiteIds,
  readAuto,
  saveAuto,
} from "./cos-auto-entries.ts";
import {
  cancelStart,
  type createCosDelegations,
  endWaiting,
  holdStart,
  revisionOf,
  sourceOf,
  startBlocker,
  workersOfTask,
} from "./cos-delegations.ts";
import {
  cancelledStart,
  inspectPrerequisites,
  pendingJobs,
  type Unmet,
  unmetText,
  type WaitingJob,
  waitingJobs,
} from "./cos-prerequisites.ts";
import { answerEndOf, answerStateOf } from "./cos-start.ts";
import { plannedWorktree } from "./git-worktree.ts";
import { prerequisitesOf, toIds } from "./prerequisite-ids.ts";
import { openReplies, type QuestionCheck } from "./reply-inbox.ts";

export const autoChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stop") }),
  z.object({ kind: z.literal("remove"), requestId: z.string().uuid() }),
  z.object({
    kind: z.literal("add"),
    requestId: z.string().uuid(),
    after: prerequisiteIds,
    worktree: z.boolean().default(false),
    /** 画面で確認した提案の版。 */
    revision: z.number().int().nonnegative().default(0),
  }),
  /** 送信済みの依頼の、担当の前提待ちをやめる。waitId は画面で見ていた前提待ち。 */
  z.object({
    kind: z.literal("unwait"),
    requestId: z.string().uuid(),
    waitId: z.string().min(1),
  }),
]);
/** 既存の担当への依頼を、その担当自身の一時停止中の予約が止めているときの待機理由。 */
const PAUSED_QUEUE = "委任先の予約が一時停止中";
/** 担当の最後の回答から、利用者への質問を取り出し終えていないときの待機理由。 */
const CHECKING_QUESTIONS = "回答に質問が無いかを確認しています";
/** 質問の有無を確かめられなかったときの待機理由。質問が無いとは扱わない。 */
const UNVERIFIED_QUESTIONS =
  "回答に質問が無いかを確認できなかったため、再開を保留しています。時間をおいて自動で確認し直します";
function directory(path: string) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
function overlaps(a: string, b: string) {
  const x = directory(a),
    y = directory(b);
  return (
    x === y ||
    x.startsWith(resolve(y) + sep) ||
    y.startsWith(resolve(x) + sep) ||
    x === sep ||
    y === sep
  );
}

export function createCosAuto(
  db: Db,
  service: ReturnType<typeof createCosDelegations>,
  preferences: PreferencesRepository,
  limits: RateLimitRepository,
  cwd: string,
  /** アプリ全体で、新しい会話の生成を始める空きがあるか。reserved は、これから始める数。 */
  hasCapacity: (reserved: number) => boolean,
  /** 担当の最後の回答に、利用者への質問が無いかを確かめる。確かめ終わるまで、前提待ちの続きを送らない。 */
  questions: {
    state: (chatId: string) => QuestionCheck;
    check: (chatId: string) => void;
  } = {
    state: () => "checked",
    check: () => {},
  },
) {
  // worktree を作っている依頼 ID と環境。同時実行数に数え、二重に作らない。
  const creating = new Map<string, string>();
  function settings(env: string): CosSettings {
    const { limit, worktree, start, events, daily } = readAuto(db, env);
    return { limit, worktree, start, events, daily };
  }
  function saveSettings(env: string, value: z.infer<typeof cosSettingsInput>) {
    db.transaction(
      (tx) => {
        const current = readAuto(tx, env);
        saveAuto(tx, env, {
          ...current,
          ...value,
          start: value.start ?? current.start,
          daily: value.daily ?? current.daily,
        });
      },
      { behavior: "immediate" },
    );
    holdCancelled(env);
  }
  /** 起動したときに呼ぶ。前のサーバが落ちて途中で終わった回答は、もう続かない。 */
  function recover() {
    for (const { key } of db
      .select({ key: appState.key })
      .from(appState)
      .where(like(appState.key, `${AUTO_KEY_PREFIX}%`))
      .all())
      holdCancelled(key.slice(AUTO_KEY_PREFIX.length), true);
    endCancelledWaits(true);
  }
  /**
   * 担当の前提待ちを、続きを自動で送らずに終える理由。続けるなら null。
   * 利用者が担当を止めた・回答が失敗したあとや、仕事が終わったあとに、勝手に動かさない。
   */
  function waitEnd(row: WaitingJob, restarted: boolean) {
    const { questionId } = row.proposal.waiting;
    if (
      db.select().from(tasks).where(eq(tasks.id, row.taskId)).get()?.status ===
      "done"
    )
      return "タスクが完了したため";
    const latest = db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.chatId, row.chatId), eq(messages.role, "user")))
      .orderBy(desc(messages.seq))
      .get();
    for (const id of new Set([questionId, latest?.id ?? questionId])) {
      const state = answerEndOf(db, row.chatId, id);
      // 登録したあとの /compact などは、本文が無くても正常に終わっている
      if (state === "empty" && id !== questionId) continue;
      if (state === "unsaved") return "回答を保存できなかったため";
      if (
        state === "cancelled" ||
        state === "empty" ||
        (restarted && state === "answering")
      )
        return "回答が最後まで終わらなかったため";
    }
    return null;
  }
  function endCancelledWaits(restarted = false) {
    if (!waitingJobs(db).length) return;
    db.transaction(
      (tx) => {
        for (const row of waitingJobs(tx)) {
          const reason = waitEnd(row, restarted);
          if (reason) endWaiting(tx, row, reason, true);
        }
      },
      { behavior: "immediate" },
    );
  }
  function holdCancelled(env: string, restarted = false) {
    db.transaction(
      (tx) => {
        const { entries, start } = readAuto(tx, env);
        if (!entries.length) return;
        for (const row of pendingJobs(tx, env)) {
          if (!entries.some((e) => e.id === row.id)) continue;
          const reason =
            cancelledStart(tx, row, start) ??
            (restarted &&
            row.proposal.start &&
            answerStateOf(db, row.sourceId, row.proposal.start.questionId) ===
              "answering"
              ? "登録した回答が最後まで終わらなかったため"
              : null);
          if (reason) holdStart(tx, row.id, reason);
        }
      },
      { behavior: "immediate" },
    );
  }
  /** 登録できなければ false か、利用者に見せる理由を返す。 */
  function configure(
    source: string,
    change: z.input<typeof autoChange>,
  ): boolean | string {
    return db.transaction(
      (tx) => {
        const env = sourceOf(tx, source);
        if (!env) return false;
        if (change.kind === "unwait") {
          const row = waitingJobs(tx, env).find(
            (j) =>
              j.id === change.requestId &&
              j.sourceId === source &&
              j.proposal.waiting.id === change.waitId,
          );
          if (!row)
            return "前提待ちの状況が変わったため、取り消しませんでした。最新の表示を確認してください。";
          endWaiting(tx, row, "利用者が取り消したため", false);
          return true;
        }
        const value = readAuto(tx, env),
          rows = pendingJobs(tx, env);
        value.entries = value.entries.filter((e) =>
          rows.some((j) => j.id === e.id),
        );
        // CoS が登録した開始を利用者が取り消したら、同じ回答で登録し直させない（#1254）
        for (const row of rows)
          if (
            row.proposal.start &&
            (change.kind === "stop" ||
              (change.kind === "remove" &&
                change.requestId === row.id &&
                row.sourceId === source)) &&
            value.entries.some((e) => e.id === row.id)
          )
            tx.update(jobs)
              .set({ proposal: cancelStart(tx, row.sourceId, row.proposal) })
              .where(eq(jobs.id, row.id))
              .run();
        if (change.kind === "stop") {
          value.entries = [];
          for (const row of waitingJobs(tx, env))
            endWaiting(tx, row, "自動委任を全停止したため", false);
        } else {
          if (change.kind === "add") {
            const blocked = startBlocker(
              tx,
              source,
              change.requestId,
              change.revision ?? 0,
              "自動委任に登録",
            );
            if (blocked) return blocked;
          }
          const row = rows.find(
            (j) => j.id === change.requestId && j.sourceId === source,
          );
          if (!row) return false;
          value.entries = value.entries.filter((e) => e.id !== row.id);
          if (change.kind === "add") {
            const { list, finished } = inspectPrerequisites(tx, env);
            const after = prerequisiteIds.parse(change.after);
            const exists = (id: string) => list.some((t) => t.id === id);
            if (
              row.error ||
              (row.taskId && !exists(row.taskId)) ||
              after.some(
                (id) => id === row.taskId || !(exists(id) || finished(id)),
              )
            )
              return false;
            const {
              selectedAfter,
              selectedWorktree,
              start,
              startHeld,
              ...proposal
            } = row.proposal;
            const { revision } = proposal;
            value.entries.push({
              id: row.id,
              after,
              revision: revisionOf(row.proposal),
              // 既存の担当は今の作業場所のまま続け、作成済みの worktree はそのまま使う
              worktree:
                !proposal.chat_id &&
                (change.worktree === true || !!proposal.workspace),
            });
            // 利用者が確認して登録し直したので、解除の案内は片付ける
            if (
              revision?.autoReleased ||
              selectedAfter !== undefined ||
              selectedWorktree !== undefined ||
              start ||
              startHeld
            )
              tx.update(jobs)
                .set({
                  proposal: {
                    ...proposal,
                    ...(revision
                      ? { revision: { ...revision, autoReleased: false } }
                      : {}),
                  },
                })
                .where(eq(jobs.id, row.id))
                .run();
          }
        }
        saveAuto(tx, env, value);
        return true;
      },
      { behavior: "immediate" },
    );
  }
  function status(source: string) {
    const env = sourceOf(db, source);
    if (!env) return null;
    const { limit, worktree } = readAuto(db, env);
    const state = inspectPrerequisites(db, env);
    const { list, known, finished, selected, resuming, active } = state;
    const root =
      db.select().from(environments).where(eq(environments.id, env)).get()
        ?.directories[0] ?? cwd;
    // 同時実行の枠を使っている会話。止まった予約だけの会話は、再開するまで動かないので数えない。
    const occupying = active.filter(
      (c) =>
        c.status === "running" ||
        c.status === "awaiting_approval" ||
        (c.queued && !c.paused),
    );
    const now = Date.now();
    /** 利用枠・同時実行数・作業場所の都合で、今は送れない理由。target は送る先の既存の会話。 */
    function crowded(
      id: string,
      target: typeof chats.$inferSelect | undefined,
      path: string,
    ): string | null {
      const defaults = preferences.runDefaults();
      const agent =
        target?.agent ??
        (Result.isSuccess(defaults) ? defaults.value.agent : null);
      const snapshot = agent ? limits.latest(agent) : null;
      const quota =
        snapshot && Result.isSuccess(snapshot) ? snapshot.value : null;
      if (!quota || now - quota.observedAt > 30 * 60_000)
        return "利用枠が不明です。最新の利用枠を確認してください";
      if (
        quota.status === "rejected" ||
        quota.windows.some(
          (w) => w.status === "rejected" || (w.utilization ?? 0) >= 1,
        )
      )
        return "利用枠が不足しています";
      const others = [...creating].filter(
        ([other, e]) => e === env && other !== id,
      ).length;
      if (occupying.filter((c) => c.env === env).length + others >= limit)
        return "同時実行の上限に達しています";
      // 新しい会話は、全体の上限に当たると始められない。失敗にせず、空くまで待つ。
      // 既存の担当への依頼は、予約として空きを待つので止めない。
      const reserved = [...creating.keys()].filter((other) => other !== id);
      if (!target && !hasCapacity(reserved.length))
        return "monet 全体の同時生成の上限に達しています";
      // 委任先の予約が止まっているだけなら、委任先自身を作業場所の重複として扱わず、
      // ほかの会話が止めていないかを先に調べる。
      const paused = active.some(
        (c) => c.id === target?.id && c.status === "idle" && c.paused,
      );
      const rivals = paused
        ? active.filter((c) => c.id !== target?.id)
        : active;
      if (rivals.some((c) => overlaps(c.cwd, path)))
        return "作業場所が重なるため待機中";
      return paused ? PAUSED_QUEUE : null;
    }
    const chatOf = (id: string, taskId: string | null) => {
      const chat = db.select().from(chats).where(eq(chats.id, id)).get();
      return chat?.taskId === taskId &&
        !chat?.archivedAt &&
        !chat?.branchArchivedAt
        ? chat
        : undefined;
    };
    /** 前提を調べる前に分かる、始められない理由。 */
    function notYet(row: (typeof selected)[number]["row"]): string | null {
      if (row.error)
        return "開始失敗。自動委任を解除すると、手動で再試行できます";
      // 止める・やり直す時間を残すため、登録した回答が終わるまで始めない
      return row.proposal.start &&
        answerStateOf(db, row.sourceId, row.proposal.start.questionId) !==
          "done"
        ? "CoS の回答が終わるのを待っています"
        : null;
    }
    /** 前提が満たされたあとの、始められない理由。 */
    function reason({
      row,
      worktree,
    }: (typeof selected)[number]): string | null {
      const busyTask = row.taskId ? state.blocked(row.taskId, false) : null;
      if (busyTask) return busyTask.text;
      const { chat_id, workspace } = row.proposal;
      const target = chat_id ? chatOf(chat_id, row.taskId) : undefined;
      if (chat_id && !target) return "委任先を確認してください";
      return crowded(
        row.id,
        target,
        target?.cwd ??
          workspace?.path ??
          (worktree ? plannedWorktree(root, row.id) : root),
      );
    }
    /** 前提がそろったあとでも、待っている担当に続きを送れない理由。 */
    const replies = resuming.length ? openReplies(db, env) : undefined;
    function resumeReason(row: WaitingJob): string | null {
      const { error } = row.proposal.waiting;
      if (error)
        return `再開できませんでした。依頼先の会話を確認してください（${error}）`;
      const target = chatOf(row.chatId, row.taskId);
      if (!target) return "依頼先の会話を確認してください";
      if (target.status === "running" || target.status === "awaiting_approval")
        return "依頼先の会話の回答が終わるのを待っています";
      // 利用者の判断を待っている間は、前提がそろっても動かさない
      if (replies?.get(target.id)?.questions)
        return "依頼先の会話が利用者の回答を待っています";
      const check = questions.state(target.id);
      if (check !== "checked")
        return check === "failed" ? UNVERIFIED_QUESTIONS : CHECKING_QUESTIONS;
      const busyTask = state.blocked(row.taskId, false);
      if (busyTask) return busyTask.text;
      if (active.some((c) => c.id === target.id))
        return "依頼先の会話に予約が残っています";
      return crowded(row.id, target, target.cwd);
    }
    /** 満たされていない前提。完了を待っているものには、その担当の会話を付ける。 */
    const withWorkers = (unmet: readonly Unmet[]) =>
      unmet.map(({ text, task }) => ({
        text,
        task: task
          ? { ...task, chats: workersOfTask(db, env, task.taskId) }
          : null,
      }));
    const waiting = selected.map((item) => {
      const early = notYet(item.row);
      const unmet = early ? [] : state.unmet(item.after, item.row.taskId);
      const why = early ?? unmetText(unmet, item.after.length) ?? reason(item);
      return {
        id: item.row.id,
        after: item.after,
        worktree: item.worktree,
        creating: creating.has(item.row.id),
        reason: why,
        prerequisites: withWorkers(unmet),
        /** 予約を再開すれば待機が進む担当の会話。ほかの理由で待っているときは null。 */
        pausedChatId:
          why === PAUSED_QUEUE ? (item.row.proposal.chat_id ?? null) : null,
      };
    });
    /** 送信したあとで、担当が前提の完了を待っている依頼。 */
    const resumes = resuming.map((row) => {
      const { id: waitId, after, note } = row.proposal.waiting;
      const unmet = state.unmet(after, row.taskId);
      const why = unmetText(unmet, after.length) ?? resumeReason(row);
      return {
        id: row.id,
        waitId,
        after,
        note: note ?? null,
        /** 送れなかったため、もう自動では再開しない。 */
        failed: row.proposal.waiting.error !== undefined,
        reason: why,
        /** 依頼先の会話の質問の有無を確かめられず、再開を保留しているか。 */
        unverified: why === UNVERIFIED_QUESTIONS,
        prerequisites: withWorkers(unmet),
      };
    });
    // 手動で開始する提案でも、同じ判定で前提が未完了だと示せるようにする
    const named = (rows: typeof known, archived: boolean) =>
      rows.map(({ id, name }) => ({
        id,
        name,
        archived,
        unmet: unmetText(state.unmet([id], null), 1),
      }));
    // 完了してアーカイブした前提は、選び直しの候補には出さないが、名前を示せるように返す
    const referenced = new Set(
      pendingJobs(db, env).flatMap(({ id, proposal }) => [
        ...prerequisitesOf(proposal),
        ...toIds(proposal.selectedAfter),
        ...(selected.find(({ row }) => row.id === id)?.after ?? []),
      ]),
    );
    const choices = [
      ...named(list, false),
      ...named(
        known.filter(({ id }) => referenced.has(id) && finished(id)),
        true,
      ),
    ];
    return { worktree, choices, waiting, resumes };
  }
  // 同一の依頼IDについて、設定変更・前提の再確認と送信を act の書き込みロックで直列化する。
  // worktree を使う依頼は、作成のあとに条件をもう一度確かめ、保存と送信をまとめて行う。
  function poll(): Promise<unknown> {
    const started: Promise<void>[] = [];
    const settings = db
      .select()
      .from(appState)
      .where(like(appState.key, `${AUTO_KEY_PREFIX}%`))
      .all();
    for (const { key, value } of settings) {
      const saved = autoConfig.safeParse(value);
      if (!saved.success || !saved.data.entries.length) continue;
      holdCancelled(key.slice(AUTO_KEY_PREFIX.length));
      const revisions = new Map(
        saved.data.entries.map((entry) => [entry.id, entry.revision]),
      );
      for (const job of pendingJobs(db, key.slice(AUTO_KEY_PREFIX.length))) {
        const revision = revisions.get(job.id);
        if (job.error || revision === undefined || creating.has(job.id))
          continue;
        const ready = (worktree: boolean) =>
          status(job.sourceId)?.waiting.some(
            (w) => w.id === job.id && !w.reason && w.worktree === worktree,
          ) === true;
        const start = (worktree: boolean) =>
          service.act(job.sourceId, job.id, false, revision, () =>
            ready(worktree),
          );
        if (ready(false)) start(false);
        else if (ready(true)) {
          if (job.proposal.workspace) start(true);
          else {
            creating.set(job.id, job.environmentId);
            started.push(
              startInWorktree(job.sourceId, job.id, revision, () =>
                ready(true),
              ),
            );
          }
        }
      }
    }
    pollWaits();
    return Promise.all(started);
  }
  /** 前提がそろった担当に、続きを一度だけ送る。条件は、送信と同じ書き込みロックの中でもう一度確かめる。 */
  function pollWaits() {
    endCancelledWaits();
    for (const { id, sourceId, chatId, proposal } of waitingJobs(db)) {
      const { waiting } = proposal;
      if (waiting.error) continue;
      const found = () =>
        status(sourceId)?.resumes.find(
          (r) => r.id === id && r.waitId === waiting.id,
        );
      const ready = () => found()?.reason === null;
      // 再起動などで確かめ終えていなければ、ここから始める。失敗したものも確かめ直す
      const why = found()?.reason;
      if (why === CHECKING_QUESTIONS || why === UNVERIFIED_QUESTIONS)
        questions.check(chatId);
      if (ready()) service.resume(id, waiting.id, ready);
    }
  }
  async function startInWorktree(
    sourceId: string,
    id: string,
    revision: number,
    ready: () => boolean,
  ) {
    try {
      const prepared = await service.prepareLatest(sourceId, id);
      service.act(sourceId, id, false, revision, ready, prepared);
    } catch (error) {
      console.warn("自動委任を開始できませんでした", error);
    } finally {
      creating.delete(id);
    }
  }
  return { configure, settings, saveSettings, status, poll, recover };
}
