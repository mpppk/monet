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
import { type createCosDelegations, sourceOf } from "./cos-delegations.ts";
import { plannedWorktree } from "./git-worktree.ts";

export const autoChange = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("stop") }),
  z.object({ kind: z.literal("remove"), requestId: z.string().uuid() }),
  z.object({
    kind: z.literal("add"),
    requestId: z.string().uuid(),
    after: z.string().min(1).nullable(),
    worktree: z.boolean().default(false),
  }),
]);
/** 環境の設定で変える、CoS の委任の設定。 */
export const cosSettingsSchema = z.object({
  /** 自動委任の同時実行数。手動の開始には効かない。 */
  limit: z.number().int().min(1).max(4),
  /** 新しい担当に委任するとき、Git worktree を既定で使う。 */
  worktree: z.boolean(),
});
export type CosSettings = z.infer<typeof cosSettingsSchema>;
export const DEFAULT_COS_SETTINGS: CosSettings = { limit: 1, worktree: false };
const keyOf = (env: string) => "cos-auto:" + env;
// worktree の項目が無い保存済みの値は、オフとして引き継ぐ。
const config = z.object({
  limit: cosSettingsSchema.shape.limit,
  worktree: z.boolean().default(false),
  entries: z.array(
    z.object({
      id: z.string(),
      after: z.string().nullable(),
      worktree: z.boolean().default(false),
    }),
  ),
});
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
) {
  // worktree を作っている依頼 ID と環境。同時実行数に数え、二重に作らない。
  const creating = new Map<string, string>();
  function write(tx: Db, env: string, value: z.infer<typeof config>) {
    const record = { key: keyOf(env), value, updatedAt: new Date() };
    tx.insert(appState)
      .values(record)
      .onConflictDoUpdate({ target: appState.key, set: record })
      .run();
  }
  function read(env: string): z.infer<typeof config> {
    const saved = config.safeParse(
      db
        .select()
        .from(appState)
        .where(eq(appState.key, keyOf(env)))
        .get()?.value,
    );
    return saved.success
      ? saved.data
      : { ...DEFAULT_COS_SETTINGS, entries: [] };
  }
  function settings(env: string): CosSettings {
    const { limit, worktree } = read(env);
    return { limit, worktree };
  }
  function saveSettings(env: string, value: CosSettings) {
    db.transaction((tx) => write(tx, env, { ...read(env), ...value }), {
      behavior: "immediate",
    });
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
  function configure(source: string, change: z.infer<typeof autoChange>) {
    return db.transaction(
      (tx) => {
        const env = sourceOf(tx, source);
        if (!env) return false;
        const value = read(env),
          rows = pending(env);
        value.entries = value.entries.filter((e) =>
          rows.some((j) => j.id === e.id),
        );
        if (change.kind === "stop") value.entries = [];
        else {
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
              (change.after && !list.some((t) => t.id === change.after))
            )
              return false;
            value.entries.push({
              id: row.id,
              after: change.after,
              // 既存の担当は今の作業場所のまま続け、作成済みの worktree はそのまま使う
              worktree:
                !row.proposal.chat_id &&
                (change.worktree || !!row.proposal.workspace),
            });
          }
        }
        write(tx, env, value);
        return true;
      },
      { behavior: "immediate" },
    );
  }
  function status(source: string) {
    const env = sourceOf(db, source);
    if (!env) return null;
    const { limit, worktree, entries } = read(env);
    const list = candidates(env);
    const choices = list.map(({ id, name }) => ({ id, name }));
    const selected = (entries.length ? pending(env) : []).flatMap((row) => {
      const entry = entries.find((e) => e.id === row.id);
      return entry
        ? [{ row, after: entry.after, worktree: entry.worktree }]
        : [];
    });
    if (!selected.length) return { worktree, choices, waiting: [] };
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
      })
      .from(chats)
      .leftJoin(tasks, eq(tasks.id, chats.taskId))
      .leftJoin(queuedMessages, eq(queuedMessages.chatId, chats.id))
      .where(or(ne(chats.status, "idle"), isNotNull(queuedMessages.id)))
      .all();
    const active = busy.filter((c) => c.status !== "error" || c.queued);
    const now = Date.now();
    function blocked(id: string, prerequisite: boolean) {
      const task = list.find((t) => t.id === id);
      if (!task) return "タスクが見つかりません";
      if (task.status === "on_hold") return task.name + " は保留中";
      if (task.snoozedUntil && task.snoozedUntil.getTime() > now)
        return task.name + " はスヌーズ中";
      if (busy.some((c) => c.task === id && c.status === "error"))
        return task.name + " の担当が失敗しました";
      if (task.status === "needs_review") return task.name + " は確認待ち";
      if (!prerequisite)
        return task.status === "done" ? "委任先は完了済み" : null;
      if (task.status !== "done" || active.some((c) => c.task === id))
        return task.name + " の完了待ち";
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
    function reason({ row, after, worktree }: (typeof selected)[number]) {
      if (row.error)
        return "開始失敗。自動委任を解除すると、手動で再試行できます";
      const seen = new Set<string>();
      function depends(id: string): string | null {
        if (id === row.taskId || seen.has(id))
          return "前提タスクの依存が循環しています";
        seen.add(id);
        for (const next of selected) {
          if (next.row.taskId !== id) continue;
          if (next.row.error) return "前提の委任に失敗しました";
          if (next.after) {
            const error = depends(next.after);
            if (error) return error;
          }
        }
        seen.delete(id);
        return blocked(id, true);
      }
      if (after) {
        const error = depends(after);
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
      if (active.filter((c) => c.env === env).length + others >= limit)
        return "同時実行の上限に達しています";
      const path =
        target?.cwd ??
        row.proposal.workspace?.path ??
        (worktree ? plannedWorktree(root, row.id) : root);
      if (active.some((c) => overlaps(c.cwd, path)))
        return "作業場所が重なるため待機中";
      return null;
    }
    const waiting = selected.map((item) => ({
      id: item.row.id,
      after: item.after,
      worktree: item.worktree,
      creating: creating.has(item.row.id),
      reason: reason(item),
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
      .where(like(appState.key, "cos-auto:%"))
      .all();
    for (const { key, value } of settings) {
      const saved = config.safeParse(value);
      if (!saved.success || !saved.data.entries.length) continue;
      const ids = new Set(saved.data.entries.map((entry) => entry.id));
      for (const job of pending(key.slice("cos-auto:".length))) {
        if (job.error || !ids.has(job.id) || creating.has(job.id)) continue;
        const ready = (worktree: boolean) =>
          status(job.sourceId)?.waiting.some(
            (w) => w.id === job.id && !w.reason && w.worktree === worktree,
          ) === true;
        if (ready(false))
          service.act(job.sourceId, job.id, false, () => ready(false));
        else if (ready(true)) {
          if (job.proposal.workspace)
            service.act(job.sourceId, job.id, false, () => ready(true));
          else {
            creating.set(job.id, job.environmentId);
            started.push(
              startInWorktree(job.sourceId, job.id, () => ready(true)),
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
    ready: () => boolean,
  ) {
    try {
      const prepared = await service.prepareLatest(sourceId, id);
      service.act(sourceId, id, false, ready, prepared);
    } catch (error) {
      console.warn("自動委任を開始できませんでした", error);
    } finally {
      creating.delete(id);
    }
  }
  return { configure, settings, saveSettings, status, poll };
}
