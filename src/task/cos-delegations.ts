import { isDeepStrictEqual } from "node:util";
import { Result } from "@praha/byethrow";
import { and, desc, eq, isNull } from "drizzle-orm";
import * as z from "zod";
import { ASK_USER_QUESTION_TOOL } from "../chat/ask-user-question.ts";
import { isCos } from "../chat/cos.ts";
import { questionTextOf } from "../chat/quote.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import {
  type ChatRow,
  chats,
  environments,
  cosDelegations as jobs,
  messages,
  queuedMessages,
  taskChecklistItems,
  taskLinks,
  tasks,
  threadWorkSummaries,
} from "../db/schema.ts";
import type { TaskRepository } from "../db/task-repository.ts";
import {
  type Base,
  inspectWorktree,
  matchesWorktree,
  prepareWorktree,
  type Workspace,
  worktreeBase,
} from "./git-worktree.ts";
import { appendThreadNote } from "./thread-notes.ts";
import type { createThreadSubmit } from "./thread-requests.ts";

const field = z.string().trim().min(1).max(2000);
export const proposalSchema = z
  .object({
    task_id: z.string().min(1).optional(),
    new_task: z.string().trim().min(1).max(100).optional(),
    chat_id: z.string().min(1).optional(),
    title: z.string().trim().min(1).max(100),
    prompt: z.string().trim().min(1).max(12000),
    background: field,
    sources: field,
    completion: field,
    exclusions: field,
    after_task_id: z.string().min(1).optional(),
    after_reason: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type Proposal = z.infer<typeof proposalSchema> & {
  workspace?: Workspace;
};
export const scopeSchema = z
  .object({ task_id: z.string().min(1).optional() })
  .strict();
const missing = "この環境で利用できる依頼先が見つかりません。";
export const sourceOf = (db: Db, id: string) => {
  const row = db.select().from(chats).where(eq(chats.id, id)).get();
  return row && isCos(row) && !row.archivedAt && !row.branchArchivedAt
    ? row.environmentId
    : null;
};
const activeTask = (env: string) =>
  and(eq(tasks.environmentId, env), isNull(tasks.archivedAt));
const worker = and(
  isNull(chats.managesTaskId),
  isNull(chats.wikiPageId),
  isNull(chats.archivedAt),
  isNull(chats.branchArchivedAt),
);
const destination = (db: Db, env: string, taskId: string, chatId?: string) => {
  const task = db
    .select()
    .from(tasks)
    .where(and(activeTask(env), eq(tasks.id, taskId)))
    .get();
  if (!task) return;
  const chat = chatId
    ? db
        .select()
        .from(chats)
        .where(and(worker, eq(chats.taskId, taskId), eq(chats.id, chatId)))
        .get()
    : undefined;
  if (chatId && !chat) return;
  return { task, chat };
};

/** 前提タスクに指定できない理由。AI が直せるように、何が問題かを返す。 */
const prerequisiteError = (db: Db, env: string, p: Proposal) => {
  if (!p.after_task_id)
    return p.after_reason
      ? "after_reason は after_task_id と一緒に指定してください。"
      : null;
  if (p.after_task_id === p.task_id)
    return "提案先と同じタスクは前提タスクに指定できません。";
  const task = db
    .select({ archivedAt: tasks.archivedAt })
    .from(tasks)
    .where(and(eq(tasks.environmentId, env), eq(tasks.id, p.after_task_id)))
    .get();
  // 別の環境のタスクは、存在することも伝えない
  if (!task)
    return "前提タスクがこの環境に見つかりません。cos_tasks で返る task_id を指定してください。";
  return task.archivedAt
    ? "アーカイブ済みのタスクは前提タスクに指定できません。"
    : null;
};

// MCP には環境内の照会と下書きだけを公開する。送信は画面で確認された依頼 ID から行う。
export const cosTools = (db: Db, sourceId: string) => {
  // 文字列を返したら、AI に見せるエラーとして扱う
  const run = async (fn: (env: string) => object | string | undefined) => {
    const result = Result.try({
      try: () =>
        db.transaction((tx) => {
          const env = sourceOf(tx, sourceId);
          return env ? fn(env) : undefined;
        }),
      catch: () => missing,
    });
    const value =
      (Result.isSuccess(result) ? result.value : undefined) ?? missing;
    const isError = typeof value === "string";
    return {
      content: [
        {
          type: "text" as const,
          text: isError
            ? value
            : JSON.stringify(value).replaceAll("<", "\\u003c"),
        },
      ],
      isError,
    };
  };
  return {
    inspect: ({ task_id }: z.infer<typeof scopeSchema>) =>
      run((env) => {
        if (!task_id)
          return db
            .select({
              task_id: tasks.id,
              name: tasks.name,
              status: tasks.status,
              progress: tasks.progressNote,
              due: tasks.dueDate,
            })
            .from(tasks)
            .where(activeTask(env))
            .orderBy(desc(tasks.updatedAt))
            .all();
        const target = destination(db, env, task_id);
        if (!target) return;
        const threads = db
          .select({
            chat_id: chats.id,
            thread_id: chats.groupId,
            title: chats.title,
            status: chats.status,
            summary: threadWorkSummaries.summary,
          })
          .from(chats)
          .leftJoin(
            threadWorkSummaries,
            eq(chats.id, threadWorkSummaries.chatId),
          )
          .where(and(worker, eq(chats.taskId, task_id)))
          .orderBy(desc(chats.updatedAt))
          .all();
        return {
          name: target.task.name,
          status: target.task.status,
          description: target.task.description,
          progress: target.task.progressNote,
          links: db
            .select({ url: taskLinks.url, label: taskLinks.label })
            .from(taskLinks)
            .where(eq(taskLinks.taskId, task_id))
            .all(),
          checklist: db
            .select({
              body: taskChecklistItems.body,
              done: taskChecklistItems.done,
            })
            .from(taskChecklistItems)
            .where(eq(taskChecklistItems.taskId, task_id))
            .all(),
          delegations: db
            .select({
              proposal: jobs.proposal,
              chat_id: jobs.chatId,
              error: jobs.error,
            })
            .from(jobs)
            .where(
              and(
                eq(jobs.sourceId, sourceId),
                eq(jobs.taskId, task_id),
                eq(jobs.environmentId, env),
                eq(jobs.dismissed, false),
              ),
            )
            .orderBy(desc(jobs.createdAt))
            .limit(20)
            .all()
            .filter(
              (d) => !d.chat_id || threads.some((t) => t.chat_id === d.chat_id),
            )
            .map((d) => ({
              title: d.proposal.title,
              chat_id: d.chat_id,
              state: d.chat_id ? "送信済み" : d.error ? "開始失敗" : "確認待ち",
              ...(!d.chat_id && d.proposal.after_task_id
                ? {
                    after_task_id: d.proposal.after_task_id,
                    after_task_name:
                      destination(db, env, d.proposal.after_task_id)?.task
                        .name ?? "見つかりません（削除・アーカイブなど）",
                    after_reason: d.proposal.after_reason,
                  }
                : {}),
            })),
          threads: threads.map((t) => {
            const last = db
              .select({ parts: messages.parts })
              .from(messages)
              .where(
                and(
                  eq(messages.chatId, t.chat_id),
                  eq(messages.role, "assistant"),
                ),
              )
              .orderBy(desc(messages.seq))
              .get();
            return {
              ...t,
              answer: last
                ? questionTextOf(last.parts).slice(0, 800)
                : undefined,
            };
          }),
        };
      }),
    propose: (input: Proposal) =>
      run((env) => {
        const parsed = proposalSchema.safeParse(input);
        if (!parsed.success) return;
        const p = parsed.data;
        if (
          Boolean(p.task_id) === Boolean(p.new_task) ||
          (!p.task_id && p.chat_id)
        )
          return;
        if (p.task_id && !destination(db, env, p.task_id, p.chat_id)) return;
        const error = prerequisiteError(db, env, p);
        if (error) return error;
        const question = db
          .select({ id: messages.id })
          .from(messages)
          .where(and(eq(messages.chatId, sourceId), eq(messages.role, "user")))
          .orderBy(desc(messages.seq))
          .get();
        if (!question) return;
        const registered = {
          message: `推奨アクションに登録しました。開始は利用者が選びます。${
            p.after_task_id
              ? "前提タスクは初期値として表示します。利用者が自動委任を選ぶと完了を待ちますが、手動では未完了でも開始できます。"
              : ""
          }`,
        };
        // 生成中に worktree を付けて開始すると保存した提案が変わるので、それを除いて重複を確かめる
        const same = db
          .select({ proposal: jobs.proposal })
          .from(jobs)
          .where(
            and(eq(jobs.sourceId, sourceId), eq(jobs.questionId, question.id)),
          )
          .all()
          .some(({ proposal: { workspace: _, ...saved } }) =>
            isDeepStrictEqual(saved, p),
          );
        if (same) return registered;
        db.insert(jobs)
          .values({
            id: crypto.randomUUID(),
            sourceId,
            questionId: question.id,
            environmentId: env,
            proposal: p,
            taskId: p.task_id ?? null,
            createdAt: Date.now(),
          })
          .onConflictDoNothing()
          .run();
        return registered;
      }),
  };
};

// 通知の到着順には依存せず、担当の現在の状態と最新のターンを毎回読む。
function workerReport(
  db: Db,
  chat: ChatRow,
  pending: readonly { toolName: string }[],
) {
  const latest = db
    .select({
      id: messages.id,
      role: messages.role,
      parts: messages.parts,
      metadata: messages.metadata,
    })
    .from(messages)
    .where(eq(messages.chatId, chat.id))
    .orderBy(desc(messages.seq))
    .get();
  const queued = !!db
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(eq(queuedMessages.chatId, chat.id))
    .get();
  const answer =
    latest?.role === "assistant" ? questionTextOf(latest.parts) : "";
  const interrupted =
    (latest?.metadata as { aborted?: boolean } | null)?.aborted === true ||
    latest?.parts.some(
      (part) =>
        (part as { type?: string } | null)?.type === "data-sleep-interrupted",
    );
  const state =
    chat.status === "error"
      ? "エラー"
      : chat.status === "awaiting_approval"
        ? pending.some((item) => item.toolName === ASK_USER_QUESTION_TOOL)
          ? "入力待ち"
          : "承認待ち"
        : chat.status === "running"
          ? "生成中"
          : interrupted || latest?.role === "user"
            ? "中断"
            : latest
              ? "回答終了"
              : queued
                ? "予約中"
                : "入力待ち";
  // 最終回答の結論を優先し、見出しがないときには末尾の段落を使う。要約用の生成は行わない。
  const paragraphs = answer.split(/\n\s*\n/).filter(Boolean);
  const conclusion =
    paragraphs.findLast((line) =>
      /^(?:#+\s*)?(?:結論|まとめ|結果)/.test(line),
    ) ??
    paragraphs.at(-1) ??
    "";
  const excerpt = conclusion
    .replace(/^#+\s*/, "")
    .split(/(?<=[。！？])|\n/)
    .filter(Boolean)
    .slice(0, 2)
    .join("");
  return {
    state,
    queued,
    answer,
    answerId: latest?.role === "assistant" ? latest.id : null,
    summary: excerpt.length > 160 ? `${excerpt.slice(0, 159)}…` : excerpt,
  };
}

const oneLine = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
type Outcome =
  | { kind: "started"; chatId: string; queued: boolean }
  | { kind: "failed"; error: string }
  | { kind: "dismissed" };

/**
 * 推奨アクションの開始・見送り・開始失敗を、依頼元の CoS の会話に記録する（#1214）。
 * AI は起動せず、次に利用者が送るときに渡る。記録できなくても、担当への送信には影響させない。
 */
const recordOutcome = (
  db: Db,
  row: typeof jobs.$inferSelect,
  taskId: string | null,
  outcome: Outcome,
  automatic: boolean,
) => {
  const result = Result.pipe(
    Result.try({
      try: () =>
        taskId
          ? db
              .select({ name: tasks.name })
              .from(tasks)
              .where(eq(tasks.id, taskId))
              .get()?.name
          : undefined,
      catch: (cause) => new DatabaseError({ cause }),
    }),
    Result.andThen((name) => {
      const by = automatic ? "自動委任" : "手動";
      const label =
        outcome.kind === "started"
          ? `開始（${by}${outcome.queued ? "・予約" : ""}）`
          : outcome.kind === "failed"
            ? `開始失敗（${by}）`
            : "見送り";
      // まだ作っていないタスクを、既存のタスクと読み違えないようにする
      const taskLabel = name ? "タスク" : "新規タスク";
      const taskName = name ?? row.proposal.new_task;
      return appendThreadNote(
        db,
        row.sourceId,
        {
          kind: "note",
          title: "推奨アクションの記録",
          entries: [
            {
              key: `${row.id}:${outcome.kind}`,
              text: [
                `${label}: ${oneLine(row.proposal.title, 100)}`,
                ...(taskName
                  ? [`${taskLabel}「${oneLine(taskName, 100)}」`]
                  : []),
                ...(outcome.kind === "failed"
                  ? [`理由: ${oneLine(outcome.error, 200)}`]
                  : []),
              ].join(" / "),
              ...(taskId ? { taskId } : {}),
              ...(outcome.kind === "started" ? { chatId: outcome.chatId } : {}),
            },
          ],
          createdAt: new Date().toISOString(),
        },
        // 利用者が自分で押した操作は、未読として知らせない
        { unread: automatic },
      );
    }),
  );
  if (Result.isFailure(result))
    console.warn(
      "推奨アクションの実行を CoS の会話に記録できませんでした:",
      result.error,
    );
};

export const createCosDelegations = (
  db: Db,
  repository: TaskRepository,
  submit: ReturnType<typeof createThreadSubmit>,
  onCreated?: (id: string) => void,
) => {
  const forSource = (sourceId: string) =>
    and(
      eq(jobs.sourceId, sourceId),
      eq(jobs.environmentId, sourceOf(db, sourceId) ?? ""),
      eq(jobs.dismissed, false),
    );
  const job = (sourceId: string, id: string) =>
    db
      .select()
      .from(jobs)
      .where(and(forSource(sourceId), eq(jobs.id, id)))
      .get();
  const baseDirectory = (sourceId: string, id: string) => {
    const row = job(sourceId, id);
    if (
      !row ||
      row.chatId ||
      row.proposal.chat_id ||
      row.proposal.workspace ||
      (row.taskId && !destination(db, row.environmentId, row.taskId))
    )
      return;
    return db
      .select()
      .from(environments)
      .where(eq(environments.id, row.environmentId))
      .get()?.directories[0];
  };
  return {
    saveProgress: (sourceId: string, requestId: string, answerId: string) =>
      db.transaction(
        (tx) => {
          const row = tx
            .select()
            .from(jobs)
            .where(and(forSource(sourceId), eq(jobs.id, requestId)))
            .get();
          if (!row?.taskId || !row.chatId) return false;
          const target = destination(
            tx,
            row.environmentId,
            row.taskId,
            row.chatId,
          );
          if (!target?.chat) return false;
          const report = workerReport(tx, target.chat, []);
          if (
            report.state !== "回答終了" ||
            !report.summary ||
            report.answerId !== answerId
          )
            return false;
          const entry = `【${row.proposal.title}】${report.summary}`;
          const previous = target.task.progressNote;
          if (previous.split("\n").includes(entry)) return true;
          return Result.isSuccess(
            repository.updateProgress(row.taskId, {
              progressNote: [previous, entry].filter(Boolean).join("\n"),
            }),
          );
        },
        { behavior: "immediate" },
      ),
    list: (
      sourceId: string,
      pendingFor: (id: string) => readonly { toolName: string }[] = () => [],
    ) =>
      db
        .select()
        .from(jobs)
        .where(forSource(sourceId))
        .orderBy(desc(jobs.createdAt))
        .all()
        .flatMap((row) => {
          const target = row.taskId
            ? destination(
                db,
                row.environmentId,
                row.taskId,
                row.chatId ?? row.proposal.chat_id,
              )
            : undefined;
          if (row.taskId && !target) return [];
          return [
            {
              ...row,
              report:
                row.chatId && target?.chat
                  ? workerReport(db, target.chat, pendingFor(row.chatId))
                  : null,
              taskName: target?.task.name ?? row.proposal.new_task,
              taskStatus: target?.task.status ?? null,
              chatName: target?.chat?.title,
            },
          ];
        }),
    /** canStart は自動委任だけが渡す。渡されたら、利用者の操作ではない開始として記録する。 */
    act: (
      sourceId: string,
      id: string,
      dismiss: boolean,
      canStart?: () => boolean,
    ) =>
      db.transaction(
        (tx) => {
          const where = and(forSource(sourceId), eq(jobs.id, id));
          const row = tx.select().from(jobs).where(where).get();
          if (!row) return { error: missing };
          // 送信済みの依頼を外すと担当の追跡も止まる。古い画面から押されても残す（#1224）。
          if (dismiss && row.chatId)
            return { error: "すでに送信済みのため、見送りにしませんでした。" };
          if (dismiss) {
            tx.update(jobs).set({ dismissed: true }).where(where).run();
            recordOutcome(tx, row, row.taskId, { kind: "dismissed" }, false);
            return { error: null };
          }
          if (row.chatId) return { error: null };
          if (canStart && !canStart()) return { error: null };
          const p = row.proposal;
          const automatic = canStart !== undefined;
          let taskId = row.taskId;
          const fail = (error: string) => {
            tx.update(jobs).set({ error }).where(where).run();
            recordOutcome(
              tx,
              row,
              taskId,
              { kind: "failed", error },
              automatic,
            );
            return { error };
          };
          if (
            p.workspace &&
            !matchesWorktree(p.workspace.path, p.workspace.branch)
          )
            return fail("担当の worktree とブランチを確認できません。");
          if (!taskId && p.new_task) {
            const made = repository.createTask({
              name: p.new_task,
              description: p.completion,
              environmentId: row.environmentId,
            });
            if (Result.isFailure(made))
              return fail("タスクを作成できませんでした。");
            taskId = made.value.id;
            tx.update(jobs).set({ taskId }).where(where).run();
            onCreated?.(taskId);
          }
          if (!taskId) return fail(missing);
          const target = destination(tx, row.environmentId, taskId, p.chat_id);
          if (!target) return fail(missing);
          const prompt = [
            p.prompt,
            `背景: ${p.background}`,
            `出典: ${p.sources}`,
            `完了条件: ${p.completion}`,
            `対象外: ${p.exclusions}`,
          ].join("\n");
          const sent = submit(
            target.chat
              ? {
                  thread_id: target.chat.groupId,
                  chat_id: target.chat.id,
                  prompt,
                }
              : { task_id: taskId, title: p.title, prompt },
            p.workspace?.path,
          );
          if ("error" in sent) return fail(sent.error);
          tx.update(jobs)
            .set({
              chatId: sent.chat_id,
              threadId: sent.thread_id,
              queued: sent.queued,
              error: null,
            })
            .where(where)
            .run();
          recordOutcome(
            tx,
            row,
            taskId,
            {
              kind: "started",
              chatId: sent.chat_id,
              queued: sent.queued,
            },
            automatic,
          );
          return { error: null };
        },
        { behavior: "immediate" },
      ),
    preview: async (sourceId: string, id: string) => {
      const cwd = baseDirectory(sourceId, id);
      if (!cwd) return { error: missing };
      const base = await worktreeBase(cwd);
      return Result.isFailure(base)
        ? { error: base.error.message }
        : { base: base.value };
    },
    prepare: async (sourceId: string, id: string, base: Base) => {
      const cwd = baseDirectory(sourceId, id);
      if (!cwd) return missing;
      const made = await prepareWorktree(cwd, id, base);
      if (Result.isFailure(made)) {
        const error = made.error.message;
        // 別の画面が先に準備・開始していたら、失敗とは記録しない
        db.transaction(
          () => {
            const row = job(sourceId, id);
            if (row && baseDirectory(sourceId, id) === cwd)
              recordOutcome(
                db,
                row,
                row.taskId,
                { kind: "failed", error },
                false,
              );
          },
          { behavior: "immediate" },
        );
        return error;
      }
      return db.transaction(
        (tx) => {
          const row = job(sourceId, id);
          if (!row || baseDirectory(sourceId, id) !== cwd)
            return `依頼が変更されました。作成した worktree は保持しています（${made.value.path}）。`;
          tx.update(jobs)
            .set({ proposal: { ...row.proposal, workspace: made.value } })
            .where(eq(jobs.id, id))
            .run();
          return null;
        },
        { behavior: "immediate" },
      );
    },
    inspect: async (chatId: string) => {
      const chat = db.select().from(chats).where(eq(chats.id, chatId)).get();
      if (!chat?.taskId) return null;
      const row = db
        .select()
        .from(jobs)
        .where(eq(jobs.chatId, chatId))
        .all()
        .find((item) => item.proposal.workspace);
      const workspace = row?.proposal.workspace;
      if (
        !row ||
        !workspace ||
        chat.cwd !== workspace.path ||
        row.taskId !== chat.taskId ||
        !destination(db, row.environmentId, chat.taskId, chatId)
      )
        return null;
      const status = matchesWorktree(workspace.path, workspace.branch)
        ? await inspectWorktree(workspace)
        : null;
      return {
        workspace,
        status: status && Result.isSuccess(status) ? status.value : null,
      };
    },
  };
};
