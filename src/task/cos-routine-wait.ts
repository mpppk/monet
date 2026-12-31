/**
 * CoS から依頼を受けた担当が、ルーティンで実行条件を確認しながら、作業の開始を待っているか。
 * 条件を確認する回答が終わるたびに「回答終了」になるので、通常の終了と区別して表示するために使う。
 * 表示だけに使い、担当の状態・タスクの状態・開始や取り消しの可否は変えない。
 *
 * 回答の文章やルーティンの名前・指示文からは推測せず、保存した ID の対応だけで判定する。
 * - ルーティンが有効で、次の確認の予定があり、担当の会話そのものを実行先にしている
 * - そのルーティンを、この依頼への回答の中で作っている
 * - 最後の質問が、この依頼かそのルーティンの確認（ほかの指示に答えたあとは、普通の回答の終了として扱う）
 * - タスクが「進行中」（要確認・保留は利用者を、完了は何も待っていない）
 */
import { and, asc, desc, eq, gt, inArray, isNotNull } from "drizzle-orm";
import type { Db } from "../db/index.ts";
import { messages, routineRuns, routines, type TaskRow } from "../db/schema.ts";
import { TASK_TOOL_NAMES } from "./tool-names.ts";

export type RoutineWait = {
  routineId: string;
  name: string;
  nextRunAt: number;
};

type ToolPart = {
  type?: unknown;
  toolName?: unknown;
  state?: unknown;
  output?: unknown;
};

/** ツールの結果にある routine_id。結果は、文字列・MCP の content・その JSON のどれでも届く。 */
const routineIdOf = (output: unknown): string | undefined => {
  if (typeof output === "string") {
    try {
      return routineIdOf(JSON.parse(output));
    } catch {
      return undefined;
    }
  }
  if (Array.isArray(output)) {
    for (const item of output) {
      const id = routineIdOf((item as { text?: unknown } | null)?.text);
      if (id !== undefined) return id;
    }
    return undefined;
  }
  if (typeof output !== "object" || output === null) return undefined;
  const { routine_id, content } = output as Record<string, unknown>;
  return typeof routine_id === "string" ? routine_id : routineIdOf(content);
};

/** 質問への回答の中で作ったルーティン。 */
const createdIn = (db: Db, chatId: string, questionId: string) => {
  const question = db
    .select({ seq: messages.seq })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.id, questionId)))
    .get();
  if (!question) return [];
  const next = db
    .select({ role: messages.role, parts: messages.parts })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), gt(messages.seq, question.seq)))
    .orderBy(asc(messages.seq))
    .all();
  const end = next.findIndex(({ role }) => role === "user");
  return (end < 0 ? next : next.slice(0, end)).flatMap(({ parts }) =>
    (parts as (ToolPart | null)[]).flatMap((part) => {
      if (
        part?.type !== "dynamic-tool" ||
        part.toolName !== TASK_TOOL_NAMES.createRoutine ||
        part.state !== "output-available"
      )
        return [];
      return routineIdOf(part.output) ?? [];
    }),
  );
};

/** 呼び出し側で、担当の回答が終わっていて予約も無いことを確かめておく。 */
export const routineWaitOf = (
  db: Db,
  {
    chatId,
    messageId,
    taskStatus,
  }: {
    chatId: string;
    /** 担当に送った依頼の質問の id。 */
    messageId: string | undefined;
    taskStatus: TaskRow["status"];
  },
  now = Date.now(),
): RoutineWait | null => {
  if (!messageId || taskStatus !== "in_progress") return null;
  const active = db
    .select()
    .from(routines)
    .where(
      and(
        eq(routines.targetChatId, chatId),
        eq(routines.enabled, true),
        isNotNull(routines.nextRunAt),
        // 毎日・毎週などの通常の実行は、定期の作業そのものと区別できないので含めない
        inArray(routines.mode, ["normal", "watch"]),
      ),
    )
    .orderBy(asc(routines.nextRunAt))
    .all()
    .filter(
      (routine) =>
        (routine.mode === "watch" ||
          routine.frequency === "interval" ||
          routine.frequency === "once") &&
        (routine.expiresAt === null || routine.expiresAt > now) &&
        (routine.mode !== "watch" ||
          routine.maxRuns === null ||
          routine.runCount < routine.maxRuns),
    );
  if (!active.length) return null;
  const question = db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
    .orderBy(desc(messages.seq))
    .get();
  if (!question) return null;
  // ルーティンの確認は、実行の id をそのまま質問の id にして送る
  const checkedBy =
    question.id === messageId
      ? undefined
      : db
          .select({ id: routineRuns.routineId })
          .from(routineRuns)
          .where(eq(routineRuns.id, question.id))
          .get()?.id;
  const candidates = active.filter(
    ({ id }) => question.id === messageId || id === checkedBy,
  );
  if (!candidates.length) return null;
  const created = createdIn(db, chatId, messageId);
  const found = candidates.find(({ id }) => created.includes(id));
  return found?.nextRunAt
    ? { routineId: found.id, name: found.name, nextRunAt: found.nextRunAt }
    : null;
};
