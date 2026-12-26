import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
} from "drizzle-orm";
import { cosChatId } from "../chat/cos.ts";
import {
  DEFAULT_WATCH_DURATION_MINUTES,
  DEFAULT_WATCH_MAX_RUNS,
  isRoutineDay,
  MIN_INTERVAL_MINUTES,
  nextRoutineOccurrence,
  type RoutineMode,
} from "../routine/schedule.ts";
import { DatabaseError } from "./chat-repository.ts";
import type { Db } from "./index.ts";
import {
  chats,
  messages,
  type RoutineRow,
  type RoutineSnapshot,
  routineRuns,
  routines,
} from "./schema.ts";

export class RoutineStateError extends ErrorFactory({
  name: "RoutineStateError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

type RoutineInput = Omit<
  RoutineRow,
  | "id"
  | "enabled"
  | "nextRunAt"
  | "weekdays"
  | "activeHours"
  | "continueThread"
  | "targetChatId"
  | "mode"
  | "intervalMinutes"
  | "maxRuns"
  | "expiresAt"
  | "runCount"
> & {
  continueThread?: boolean | undefined;
  weekdays?: number[] | null | undefined;
  activeHours?: number[] | null | undefined;
  targetChatId?: string | null | undefined;
  mode?: RoutineMode | undefined;
  intervalMinutes?: number | null | undefined;
  maxRuns?: number | null | undefined;
  expiresAt?: number | null | undefined;
};
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type TerminalStatus = "skipped" | "succeeded" | "failed" | "interrupted";

const run = <T>(action: () => T): Result.Result<T, DatabaseError> =>
  Result.try({ try: action, catch: (cause) => new DatabaseError({ cause }) });

const invalidCos = (
  mode: RoutineMode,
  target: string | null,
  env: string | null,
) =>
  (mode === "patrol" || target?.startsWith("cos-")) &&
  (!env || target !== cosChatId(env));
const inactive = (detail: string) =>
  Result.fail(new RoutineStateError({ detail }));

const isRunning = (tx: Tx, routineId: string) =>
  tx
    .select({ id: routineRuns.id })
    .from(routineRuns)
    .where(
      and(
        eq(routineRuns.routineId, routineId),
        eq(routineRuns.status, "running"),
      ),
    )
    .get() !== undefined;

const settingsOf = ({
  name,
  continueThread,
  prompt,
  timeZone,
  environmentId,
  model,
  targetChatId,
  mode,
  intervalMinutes,
  maxRuns,
  expiresAt,
}: RoutineRow): RoutineSnapshot => ({
  name,
  continueThread,
  prompt,
  timeZone,
  environmentId,
  model,
  targetChatId,
  mode,
  intervalMinutes,
  maxRuns,
  expiresAt,
});

const pendingManual = (id: string) =>
  and(
    eq(routineRuns.id, id),
    eq(routineRuns.manual, true),
    eq(routineRuns.status, "running"),
    isNull(routineRuns.ownerPid),
  );
const reserveManual = (
  tx: Tx,
  input: Pick<
    typeof routineRuns.$inferInsert,
    "routineId" | "scheduledAt" | "createdAt" | "ownerPid" | "settings"
  >,
) => {
  if (isRunning(tx, input.routineId))
    return inactive("前回の実行が終わっていません。");
  return Result.succeed(
    tx
      .insert(routineRuns)
      .values({
        ...input,
        id: crypto.randomUUID(),
        manual: true,
        status: "running",
      })
      .returning()
      .get(),
  );
};

export const createRoutineRepository = (db: Db) => ({
  list: () =>
    run(() => db.select().from(routines).orderBy(asc(routines.name)).all()),

  delete: (id: string) =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            if (isRunning(tx, id))
              return inactive(
                "実行中のルーティンは削除できません。実行が終わってから削除してください。",
              );
            const deleted = tx
              .delete(routines)
              .where(eq(routines.id, id))
              .returning()
              .get();
            return deleted
              ? Result.succeed(deleted)
              : inactive("ルーティンが見つかりません。");
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((result) => result),
    ),

  get: (id: string) =>
    run(() => db.select().from(routines).where(eq(routines.id, id)).get()),

  /**
   * ルーティン自身が作成した専用スレッドかどうかを判定する。
   * 既存スレッドに紐づけたルーティン（`routines.target_chat_id = chatId`）は除外し、
   * 元スレッドの所属元やツール構成を上書きしない（#852）。
   */
  hasRun: (id: string) =>
    run(
      () =>
        db
          .select({ id: routineRuns.id })
          .from(routineRuns)
          .innerJoin(routines, eq(routineRuns.routineId, routines.id))
          .where(
            and(
              eq(routineRuns.chatId, id),
              or(isNull(routines.targetChatId), ne(routines.targetChatId, id)),
            ),
          )
          .get() !== undefined,
    ),

  disable: (id: string) =>
    run(() =>
      db
        .update(routines)
        .set({ enabled: false, nextRunAt: null })
        .where(eq(routines.id, id))
        .returning()
        .get(),
    ),

  disableByTargetChat: (chatIds: readonly string[]) =>
    chatIds.length === 0
      ? Result.succeed(0)
      : run(
          () =>
            db
              .update(routines)
              .set({ enabled: false, nextRunAt: null })
              .where(
                and(
                  eq(routines.enabled, true),
                  inArray(routines.targetChatId, [...chatIds]),
                ),
              )
              .returning({ id: routines.id })
              .all().length,
        ),

  incrementRunCount: (id: string) =>
    run(() =>
      db
        .update(routines)
        .set({ runCount: sql`${routines.runCount} + 1` })
        .where(eq(routines.id, id))
        .returning()
        .get(),
    ),

  expiredWatches: (now: number) =>
    run(() =>
      db
        .select()
        .from(routines)
        .where(
          and(
            eq(routines.enabled, true),
            eq(routines.mode, "watch"),
            isNotNull(routines.expiresAt),
            lte(routines.expiresAt, now),
          ),
        )
        .orderBy(asc(routines.expiresAt))
        .all(),
    ),

  // 最新の実行先が削除済みでも、さらに昔の会話には戻らない。
  lastDestination: (routineId: string) =>
    run(() =>
      db
        .select({ chat: chats, settings: routineRuns.settings })
        .from(routineRuns)
        .leftJoin(chats, eq(routineRuns.chatId, chats.id))
        .where(
          and(
            eq(routineRuns.routineId, routineId),
            isNotNull(routineRuns.chatId),
          ),
        )
        .orderBy(desc(routineRuns.createdAt), desc(sql`routine_runs.rowid`))
        .limit(1)
        .get(),
    ),
  linkChat: (id: string, chatId: string) =>
    run(() =>
      db
        .update(routineRuns)
        .set({ chatId })
        .where(eq(routineRuns.id, id))
        .run(),
    ),

  history: (routineId: string) =>
    run(() =>
      db
        .select({
          run: routineRuns,
          chatId: chats.id,
          chatStatus: chats.status,
          // 移行前の履歴は実行 ID と質問 ID が異なる。
          questionId: messages.id,
        })
        .from(routineRuns)
        .leftJoin(chats, eq(chats.id, routineRuns.chatId))
        .leftJoin(
          messages,
          and(
            eq(messages.chatId, chats.id),
            eq(messages.role, "user"),
            eq(messages.seq, 0),
          ),
        )
        .where(eq(routineRuns.routineId, routineId))
        .orderBy(
          desc(routineRuns.createdAt),
          desc(routineRuns.scheduledAt),
          desc(routineRuns.manual),
        )
        .all(),
    ),

  create: (input: RoutineInput, now: number) => {
    const mode: RoutineMode = input.mode ?? "normal";
    const targetChatId = input.targetChatId ?? null;
    if (invalidCos(mode, targetChatId, input.environmentId))
      return inactive("対象環境のCoSを指定してください。");
    const intervalMinutes =
      input.frequency === "interval" ? (input.intervalMinutes ?? null) : null;
    if (
      input.frequency === "interval" &&
      (intervalMinutes === null || intervalMinutes < MIN_INTERVAL_MINUTES)
    ) {
      return inactive(
        `繰り返し間隔は ${MIN_INTERVAL_MINUTES} 分以上で指定してください。`,
      );
    }
    if (mode === "watch" && targetChatId === null) {
      return inactive(
        "監視モードでは紐づけ先のスレッド（targetChatId）が必要です。",
      );
    }
    const maxRuns =
      mode === "watch"
        ? (input.maxRuns ?? DEFAULT_WATCH_MAX_RUNS)
        : (input.maxRuns ?? null);
    const expiresAt =
      mode === "watch"
        ? (input.expiresAt ?? now + DEFAULT_WATCH_DURATION_MINUTES * 60_000)
        : (input.expiresAt ?? null);
    if (expiresAt !== null && expiresAt <= now) {
      return inactive("監視期限は未来の日時を指定してください。");
    }
    const nextRunAt = nextRoutineOccurrence({ ...input, intervalMinutes }, now);
    if (nextRunAt === null)
      return inactive("実行日時を未来に設定してください。");
    return run(() =>
      db
        .insert(routines)
        .values({
          ...input,
          id: crypto.randomUUID(),
          targetChatId,
          mode,
          intervalMinutes,
          maxRuns,
          expiresAt,
          runCount: 0,
          nextRunAt,
        })
        .returning()
        .get(),
    );
  },

  update: (
    id: string,
    input: Partial<RoutineInput> & { enabled?: boolean | undefined },
    now: number,
  ) =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const current = tx
              .select()
              .from(routines)
              .where(eq(routines.id, id))
              .get();
            if (current === undefined)
              return inactive("ルーティンが見つかりません。");
            const nextFrequency = input.frequency ?? current.frequency;
            const nextIntervalMinutes =
              nextFrequency === "interval"
                ? input.intervalMinutes !== undefined
                  ? input.intervalMinutes
                  : current.intervalMinutes
                : null;
            if (
              nextFrequency === "interval" &&
              (nextIntervalMinutes === null ||
                nextIntervalMinutes < MIN_INTERVAL_MINUTES)
            ) {
              return inactive(
                `繰り返し間隔は ${MIN_INTERVAL_MINUTES} 分以上で指定してください。`,
              );
            }
            const next = {
              ...current,
              ...input,
              intervalMinutes: nextIntervalMinutes,
            };
            if (invalidCos(next.mode, next.targetChatId, next.environmentId))
              return inactive("対象環境のCoSを指定してください。");
            if (next.mode === "watch" && next.targetChatId === null) {
              return inactive(
                "監視モードでは紐づけ先のスレッド（targetChatId）が必要です。",
              );
            }
            const reEnabling = next.enabled && !current.enabled;
            if (
              next.enabled &&
              next.expiresAt !== null &&
              next.expiresAt <= now
            ) {
              return inactive("監視期限は未来の日時を指定してください。");
            }
            const scheduleChanged =
              next.frequency !== current.frequency ||
              next.localStart !== current.localStart ||
              next.timeZone !== current.timeZone ||
              next.intervalMinutes !== current.intervalMinutes ||
              next.mode !== current.mode ||
              JSON.stringify(next.weekdays) !==
                JSON.stringify(current.weekdays) ||
              JSON.stringify(next.activeHours) !==
                JSON.stringify(current.activeHours);
            const needsSchedule = scheduleChanged || reEnabling;
            const nextRunAt = next.enabled
              ? needsSchedule
                ? nextRoutineOccurrence(next, now)
                : current.nextRunAt
              : null;
            if (next.enabled && needsSchedule && nextRunAt === null) {
              return inactive("実行日時を未来に設定してください。");
            }
            const resetRunCount =
              reEnabling &&
              next.mode === "watch" &&
              next.maxRuns !== null &&
              current.runCount >= next.maxRuns;
            return Result.succeed(
              tx
                .update(routines)
                .set({
                  ...input,
                  intervalMinutes: nextIntervalMinutes,
                  nextRunAt,
                  ...(resetRunCount ? { runCount: 0 } : {}),
                })
                .where(eq(routines.id, id))
                .returning()
                .get(),
            );
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((result) => result),
    ),

  due: (now: number) =>
    run(() =>
      db
        .select()
        .from(routines)
        .where(and(eq(routines.enabled, true), lte(routines.nextRunAt, now)))
        .orderBy(asc(routines.nextRunAt))
        .all(),
    ),

  /** 予定を進め、実行の確保またはスキップを同じトランザクションで記録する。 */
  reserve: (
    { id, nextRunAt }: RoutineRow,
    now: number,
    ownerPid: number,
    missed: boolean,
  ) =>
    run(() =>
      db.transaction(
        (tx) => {
          if (nextRunAt === null) return undefined;
          const current = tx
            .select()
            .from(routines)
            .where(eq(routines.id, id))
            .get();
          if (
            current === undefined ||
            !current.enabled ||
            current.nextRunAt !== nextRunAt
          )
            return undefined;
          // 次の予定も過ぎている間は履歴だけ残す。判定と予定の更新を同じロック内で行う。
          const following = nextRoutineOccurrence(current, nextRunAt);
          const skipOlder = following !== null && following <= now;
          tx.update(routines)
            .set({ nextRunAt: following })
            .where(eq(routines.id, id))
            .run();
          const detail =
            skipOlder || !isRoutineDay(current, now)
              ? "予定時刻に monet が停止中、または端末がスリープ中でした。"
              : isRunning(tx, id)
                ? "前回の実行が終わっていません。"
                : null;
          return tx
            .insert(routineRuns)
            .values({
              id: crypto.randomUUID(),
              routineId: id,
              scheduledAt: nextRunAt,
              createdAt: now,
              manual: false,
              status: detail === null ? "running" : "skipped",
              detail,
              ownerPid: detail === null ? ownerPid : null,
              settings:
                missed && detail === null
                  ? { ...settingsOf(current), catchUp: true }
                  : settingsOf(current),
            })
            .onConflictDoNothing()
            .returning()
            .get();
        },
        { behavior: "immediate" },
      ),
    ),

  runNow: (id: string, now: number, ownerPid: number | null) =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const routine = tx
              .select()
              .from(routines)
              .where(eq(routines.id, id))
              .get();
            if (routine === undefined)
              return inactive("ルーティンが見つかりません。");
            return reserveManual(tx, {
              routineId: id,
              scheduledAt: now,
              createdAt: now,
              ownerPid,
              settings: settingsOf(routine),
            });
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((result) => result),
    ),

  retry: (id: string, now: number, ownerPid: number | null) =>
    Result.pipe(
      run(() =>
        db.transaction(
          (tx) => {
            const previous = tx
              .select()
              .from(routineRuns)
              .where(eq(routineRuns.id, id))
              .get();
            if (previous === undefined)
              return inactive("実行履歴が見つかりません。");
            if (
              previous.status === "running" ||
              previous.status === "succeeded"
            ) {
              return inactive("この実行履歴からは再実行できません。");
            }
            return reserveManual(tx, {
              routineId: previous.routineId,
              scheduledAt: previous.scheduledAt,
              createdAt: now,
              ownerPid,
              settings: previous.settings,
            });
          },
          { behavior: "immediate" },
        ),
      ),
      Result.andThen((result) => result),
    ),

  // stdio MCP の手動実行は所有者なしで予約する。複数の monet が動いても取得できるのは 1 つだけ。
  claimManual: (id: string, ownerPid: number) =>
    run(() =>
      db
        .update(routineRuns)
        .set({ ownerPid })
        .where(pendingManual(id))
        .returning()
        .get(),
    ),
  cancelPending: (id: string) =>
    run(() =>
      db
        .update(routineRuns)
        .set({
          status: "interrupted",
          detail: "起動中の monet が実行を受け取りませんでした。",
        })
        .where(pendingManual(id))
        .returning()
        .get(),
    ),
  active: () =>
    run(() =>
      db
        .select()
        .from(routineRuns)
        .where(eq(routineRuns.status, "running"))
        .all(),
    ),

  finish: (
    id: string,
    ownerPid: number,
    status: TerminalStatus,
    detail: string | null,
  ) =>
    run(() =>
      db.transaction(
        (tx) => {
          const saved = tx
            .update(routineRuns)
            .set({ status, detail, ownerPid: null })
            .where(
              and(
                eq(routineRuns.id, id),
                eq(routineRuns.status, "running"),
                eq(routineRuns.ownerPid, ownerPid),
              ),
            )
            .returning({ chatId: routineRuns.chatId })
            .get();
          if (saved?.chatId && status === "interrupted") {
            tx.update(chats)
              .set({ status: "idle" })
              .where(
                and(
                  eq(chats.id, saved.chatId),
                  inArray(chats.status, ["running", "awaiting_approval"]),
                ),
              )
              .run();
          }
        },
        { behavior: "immediate" },
      ),
    ),
});

export type RoutineRepository = ReturnType<typeof createRoutineRepository>;
