/**
 * CoS から依頼を受けた担当が、前提タスクの完了を待つことを登録するツール。
 * 担当の回答が終わっただけでは「前提待ち」か「作業の終わり」かを見分けられないため、担当に明示させる。
 * 登録は依頼（cos_delegations）に残り、全部の前提が完了したら cos-auto.ts が同じ会話に続きを一度だけ送る。
 */
import { and, desc, eq } from "drizzle-orm";
import * as z from "zod";
import type { TurnOrigin } from "../chat/chat-service.ts";
import type { Db } from "../db/index.ts";
import { cosDelegations as jobs, tasks } from "../db/schema.ts";
import {
  destination,
  endWaiting,
  prerequisiteProblem,
  recordOutcome,
  sourceOf,
} from "./cos-delegations.ts";
import { inspectPrerequisites, unmetText } from "./cos-prerequisites.ts";
import { MAX_PREREQUISITES, toIds } from "./prerequisite-ids.ts";

export const WAIT_TOOL_NAME = "wait_for_prerequisites";
export const WAIT_TOOL_DESCRIPTION =
  "CoS から受けた依頼を、同じ環境のほかのタスクの完了を待たないと進められないときに、前提待ちとして登録する。待つタスクを task_ids にすべて列挙し（このタスク自身は除く）、登録したら回答を終える。全部が「完了」になると、monet がこの会話に続きを一度だけ送る。利用者の判断・承認・質問への答えを待つためには使わない。もう一度呼ぶと一覧を置き換え、空の task_ids で取り消す。";
export const waitSchema = z.object({
  task_ids: z
    .array(z.string().trim().min(1))
    .max(MAX_PREREQUISITES)
    .describe("完了を待つタスクの task_id（list_tasks で確かめる）"),
  note: z
    .string()
    .trim()
    .min(1)
    .max(500)
    .optional()
    .describe("再開したときに続ける作業（続きの送信に添える）"),
});

/** このツールを渡す会話か。最初の回答では依頼に会話の ID がまだ無いので、タスクで見る。 */
export const isDelegatedTask = (db: Db, taskId: string) =>
  db
    .select({ id: jobs.id })
    .from(jobs)
    .where(and(eq(jobs.taskId, taskId), eq(jobs.dismissed, false)))
    .get() !== undefined;

const names = (db: Db, env: string, ids: readonly string[]) =>
  ids
    .map((id) => {
      const task = db
        .select({ name: tasks.name })
        .from(tasks)
        .where(and(eq(tasks.environmentId, env), eq(tasks.id, id)))
        .get();
      return `「${task?.name ?? "見つからないタスク"}」`;
    })
    .join("、");

/** 承認のカードに添える、待つタスクの説明。 */
export const describeWait = (
  db: Db,
  taskId: string,
  input: Record<string, unknown>,
) => {
  const env = db
    .select()
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .get()?.environmentId;
  const parsed = waitSchema.safeParse(input);
  if (!env || !parsed.success) return "待つタスクを確認できません。";
  const ids = toIds(parsed.data.task_ids).filter((id) => id !== taskId);
  return ids.length
    ? `次のタスクがすべて完了したら、この会話に続きを自動で送ります: ${names(db, env, ids)}`
    : "前提待ちを取り消します。";
};

const reply = (text: string, isError = false) => ({
  content: [{ type: "text" as const, text }],
  ...(isError ? { isError } : {}),
});

export const waitForPrerequisites = (
  db: Db,
  chatId: string,
  turn: Pick<TurnOrigin, "questionId"> | undefined,
  input: z.output<typeof waitSchema>,
) =>
  db.transaction(
    (tx) => {
      const sent = tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.chatId, chatId), eq(jobs.dismissed, false)))
        .orderBy(desc(jobs.createdAt))
        .all();
      // 同じ担当に複数の依頼があれば、今答えている依頼に付ける
      const row =
        sent.find((j) => j.proposal.messageId === turn?.questionId) ??
        sent.find((j) => j.proposal.waiting) ??
        sent[0];
      const env = row && sourceOf(tx, row.sourceId);
      if (
        !row?.taskId ||
        !turn ||
        env !== row.environmentId ||
        !destination(tx, env, row.taskId, chatId)
      )
        return reply(
          "この会話は CoS から依頼を受けた担当ではないため、前提待ちを登録できません。待っていることを回答に書いてください。",
          true,
        );
      const { taskId } = row;
      const after = toIds(input.task_ids).filter((id) => id !== taskId);
      if (!after.length && input.task_ids.length)
        return reply(
          "このタスク自身の完了は待てません。先に終わる必要がある、ほかのタスクを指定してください。",
          true,
        );
      // 会話に残す前提待ちは 1 つだけにする
      const clear = (reason: string) => {
        const waiting = sent.filter((j) => j.proposal.waiting);
        for (const j of waiting) endWaiting(tx, j, reason, true);
        return waiting.length > 0;
      };
      if (!after.length)
        return reply(
          clear("担当が取り消したため")
            ? "前提待ちを取り消しました。自動では続きを送りません。"
            : "登録済みの前提待ちはありません。",
        );
      const problem = prerequisiteProblem(
        tx,
        env,
        after,
        ({ status }) => status === "done",
        "list_tasks",
      );
      if (problem) return reply(problem, true);
      const state = inspectPrerequisites(tx, env);
      const unmet = state.unmet(after, taskId);
      const cycle = unmet.find((item) => item.cycle);
      if (cycle)
        return reply(
          `${cycle.text}（互いに完了を待つため、いつまでも再開しません）。登録していません。待つタスクを見直してください。`,
          true,
        );
      if (!unmet.length) {
        clear("前提がすべて完了しているため");
        return reply(
          "指定した前提タスクはすべて完了しています。待たずに、このまま続けてください。",
        );
      }
      const summary = unmetText(unmet, after.length) ?? "";
      const replaced = sent.filter(
        (j) =>
          j.id !== row.id && j.proposal.waiting && !j.proposal.waiting.error,
      );
      for (const j of sent)
        if (j.id !== row.id && j.proposal.waiting)
          endWaiting(tx, j, "担当が別の依頼で前提待ちを登録し直したため", true);
      const waiting = {
        id: crypto.randomUUID(),
        after,
        questionId: turn.questionId,
        ...(input.note ? { note: input.note } : {}),
      };
      tx.update(jobs)
        .set({ proposal: { ...row.proposal, waiting } })
        .where(eq(jobs.id, row.id))
        .run();
      recordOutcome(
        tx,
        row,
        taskId,
        { kind: "waiting", reason: summary, chatId, key: waiting.id },
        true,
      );
      // 保留・要確認は利用者の判断なので、前提がそろっても再開しない
      const held = state.blocked(taskId, false);
      return reply(
        [
          `前提待ちを登録しました（${summary}）。全部が完了し、同時実行数・利用枠・作業場所の条件がそろうと、この会話に続きが一度だけ送られます。ここで回答を終えてください。`,
          ...(replaced.length
            ? [
                `この会話の前提待ちは1つだけのため、先に登録していた依頼${replaced.map((j) => `「${j.proposal.title}」（待っていたタスク: ${names(tx, env, j.proposal.waiting?.after ?? [])}）`).join("、")}の前提待ちは終えました。そちらも続きが必要なら、両方の待つタスクをまとめて登録し直してください。`,
              ]
            : []),
          ...(held
            ? [
                `ただし、${held.text}のため、その間は再開しません。前提を待つためにあなたがこの状態にしたのなら、update_task で「進行中」に戻してください。利用者が変えたのなら、そのままにしてください。`,
              ]
            : []),
        ].join("\n"),
      );
    },
    { behavior: "immediate" },
  );
