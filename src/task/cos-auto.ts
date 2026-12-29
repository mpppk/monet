import { realpathSync } from "node:fs";
import { resolve, sep } from "node:path";
import { Result } from "@praha/byethrow";
import { and, eq, isNotNull, isNull, like, ne, or } from "drizzle-orm";
import * as z from "zod";
import type { Db } from "../db/index.ts";
import type { PreferencesRepository } from "../db/preferences-repository.ts";
import type { RateLimitRepository } from "../db/rate-limit-repository.ts";
import {
  appState,
  chats,
  environments,
  cosDelegations as jobs,
  queuedMessages,
  taskChecklistItems,
  tasks,
} from "../db/schema.ts";
import {
  AUTO_KEY_PREFIX,
  autoConfig,
  type CosSettings,
  type cosSettingsInput,
  readAuto,
  saveAuto,
} from "./cos-auto-entries.ts";
import {
  cancelStart,
  type createCosDelegations,
  holdStart,
  revisionOf,
  sourceOf,
  startBlocker,
  workersOfTask,
} from "./cos-delegations.ts";
import { answerStateOf } from "./cos-start.ts";
import { plannedWorktree } from "./git-worktree.ts";

export const autoChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stop") }),
  z.object({ kind: z.literal("remove"), requestId: z.string().uuid() }),
  z.object({
    kind: z.literal("add"),
    requestId: z.string().uuid(),
    after: z.string().min(1).nullable(),
    worktree: z.boolean().default(false),
    /** 画面で確認した提案の版。 */
    revision: z.number().int().nonnegative().default(0),
  }),
]);
/** 既存の担当への依頼を、その担当自身の一時停止中の予約が止めているときの待機理由。 */
const PAUSED_QUEUE = "委任先の予約が一時停止中";
/** 始められない理由。前提タスクの完了待ちは、画面から担当を開けるようにタスクの ID も持つ。 */
type Unmet = string | { taskId: string; name: string };
const unmetText = (why: Unmet | null) =>
  why === null || typeof why === "string" ? why : `${why.name} の完了待ち`;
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
  /** CoS が登録した開始を、確認待ちに戻す理由（#1254）。 */
  function cancelled(row: typeof jobs.$inferSelect, start: string) {
    if (!row.proposal.start) return null;
    if (start !== "requested") return "毎回確認する設定に変わったため";
    const state = answerStateOf(
      db,
      row.sourceId,
      row.proposal.start.questionId,
    );
    if (state === "unsaved") return "登録した回答を保存できなかったため";
    return state === "cancelled"
      ? "登録した回答が最後まで終わらなかったため"
      : null;
  }
  /** 起動したときに呼ぶ。前のサーバが落ちて途中で終わった回答は、もう続かない。 */
  function recover() {
    for (const { key } of db
      .select({ key: appState.key })
      .from(appState)
      .where(like(appState.key, `${AUTO_KEY_PREFIX}%`))
      .all())
      holdCancelled(key.slice(AUTO_KEY_PREFIX.length), true);
  }
  function holdCancelled(env: string, restarted = false) {
    db.transaction(
      (tx) => {
        const { entries, start } = readAuto(tx, env);
        if (!entries.length) return;
        for (const row of pending(env)) {
          if (!entries.some((e) => e.id === row.id)) continue;
          const reason =
            cancelled(row, start) ??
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
  function pending(env: string) {
    return db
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
  }
  function candidates(env: string) {
    return db
      .select()
      .from(tasks)
      .where(and(eq(tasks.environmentId, env), isNull(tasks.archivedAt)))
      .all();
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
        const value = readAuto(tx, env),
          rows = pending(env);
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
        if (change.kind === "stop") value.entries = [];
        else {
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
            const list = candidates(env);
            if (
              row.error ||
              (row.taskId && !list.some((t) => t.id === row.taskId)) ||
              (change.after &&
                (change.after === row.taskId ||
                  !list.some((t) => t.id === change.after)))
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
              after: change.after,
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
    const { limit, worktree, start, entries } = readAuto(db, env);
    const list = candidates(env);
    const selected = (entries.length ? pending(env) : []).flatMap((row) => {
      // 登録のあとで内容が変わった提案は、待機中として扱わない
      const entry = entries.find(
        (e) => e.id === row.id && e.revision === revisionOf(row.proposal),
      );
      return entry && !cancelled(row, start)
        ? [{ row, after: entry.after, worktree: entry.worktree }]
        : [];
    });
    const root =
      db.select().from(environments).where(eq(environments.id, env)).get()
        ?.directories[0] ?? cwd;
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
    // 同時実行の枠を使っている会話。止まった予約だけの会話は、再開するまで動かないので数えない。
    const occupying = active.filter(
      (c) =>
        c.status === "running" ||
        c.status === "awaiting_approval" ||
        (c.queued && !c.paused),
    );
    const now = Date.now();
    function blocked(id: string, prerequisite: boolean): Unmet | null {
      const task = list.find((t) => t.id === id);
      if (!task) return "タスクが見つかりません";
      if (task.status === "on_hold") return task.name + " は保留中";
      if (task.snoozedUntil && task.snoozedUntil.getTime() > now)
        return task.name + " はスヌーズ中";
      if (busy.some((c) => c.task === id && c.status === "error"))
        return task.name + " の担当が失敗しました";
      if (task.status === "needs_review") return task.name + " は確認待ち";
      // 委任先が「完了」でも始める。送信か予約を受け付けたときに act が「進行中」に戻す（#1290）
      if (!prerequisite) return null;
      if (task.status !== "done" || active.some((c) => c.task === id))
        return { taskId: id, name: task.name };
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
        return task.name + " のチェック項目が未完了";
      return null;
    }
    // 前提タスク id が満たされていない理由。target は、これから始める委任先のタスク。
    function unmet(
      id: string,
      target: string | null,
      seen = new Set<string>(),
    ): Unmet | null {
      if (id === target || seen.has(id))
        return "前提タスクの依存が循環しています";
      seen.add(id);
      for (const next of selected) {
        if (next.row.taskId !== id) continue;
        if (next.row.error) return "前提の委任に失敗しました";
        if (next.after) {
          const error = unmet(next.after, target, seen);
          if (error) return error;
        }
      }
      seen.delete(id);
      return blocked(id, true);
    }
    function reason({
      row,
      after,
      worktree,
    }: (typeof selected)[number]): Unmet | null {
      if (row.error)
        return "開始失敗。自動委任を解除すると、手動で再試行できます";
      // 止める・やり直す時間を残すため、登録した回答が終わるまで始めない
      if (
        row.proposal.start &&
        answerStateOf(db, row.sourceId, row.proposal.start.questionId) !==
          "done"
      )
        return "CoS の回答が終わるのを待っています";
      if (after) {
        const error = unmet(after, row.taskId);
        if (error) return error;
      }
      if (row.taskId) {
        const error = blocked(row.taskId, false);
        if (error) return error;
      }
      const target = row.proposal.chat_id
        ? db
            .select()
            .from(chats)
            .where(eq(chats.id, row.proposal.chat_id))
            .get()
        : null;
      if (
        row.proposal.chat_id &&
        (!target ||
          target.taskId !== row.taskId ||
          target.archivedAt ||
          target.branchArchivedAt)
      )
        return "委任先を確認してください";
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
        ([id, e]) => e === env && id !== row.id,
      ).length;
      if (occupying.filter((c) => c.env === env).length + others >= limit)
        return "同時実行の上限に達しています";
      // 新しい会話は、全体の上限に当たると始められない。失敗にせず、空くまで待つ。
      // 既存の担当への依頼は、予約として空きを待つので止めない。
      const reserved = [...creating.keys()].filter((id) => id !== row.id);
      if (!target && !hasCapacity(reserved.length))
        return "monet 全体の同時生成の上限に達しています";
      const path =
        target?.cwd ??
        row.proposal.workspace?.path ??
        (worktree ? plannedWorktree(root, row.id) : root);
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
    const waiting = selected.map((item) => {
      const why = reason(item);
      return {
        id: item.row.id,
        after: item.after,
        worktree: item.worktree,
        creating: creating.has(item.row.id),
        reason: unmetText(why),
        /** 完了を待っている前提タスクと、その担当の会話。ほかの理由で待っているときは null。 */
        prerequisite:
          why !== null && typeof why !== "string"
            ? { ...why, chats: workersOfTask(db, env, why.taskId) }
            : null,
        /** 予約を再開すれば待機が進む担当の会話。ほかの理由で待っているときは null。 */
        pausedChatId:
          why === PAUSED_QUEUE ? (item.row.proposal.chat_id ?? null) : null,
      };
    });
    // 手動で開始する提案でも、同じ判定で前提が未完了だと示せるようにする
    const choices = list.map(({ id, name }) => ({
      id,
      name,
      unmet: unmetText(unmet(id, null)),
    }));
    return { worktree, choices, waiting };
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
      for (const job of pending(key.slice(AUTO_KEY_PREFIX.length))) {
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
    return Promise.all(started);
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
