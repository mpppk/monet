import { Result } from "@praha/byethrow";
import { and, desc, eq, gt, like, lte, notLike } from "drizzle-orm";
import type { ApprovalBroker } from "../chat/approval-broker.ts";
import {
  ASK_USER_QUESTION_TOOL,
  questionsOf,
} from "../chat/ask-user-question.ts";
import {
  type ClarificationQuestion,
  type ClarificationQuestionExtractor,
  clarificationText,
  normalizeInlineMarkdown,
} from "../chat/clarification-questions.ts";
import { isCos } from "../chat/cos.ts";
import { excerptOf } from "../chat/thread-preview.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import {
  appState,
  chats,
  cosDelegations,
  type Db,
  messages,
  queuedMessages,
  tasks,
} from "../db/index.ts";
import { type AnsweredItem, recordReplyNote } from "./reply-note.ts";

export type ReplyInboxItem = {
  number: number;
  chatId: string;
  messageId: string;
  approvalId?: string;
  tool?: string;
  questions: ClarificationQuestion[];
  until: number;
};

type State = {
  next: number;
  items: ReplyInboxItem[];
  /** すでに確認事項を取り込んだ messageId の履歴（chatId ごと）。削除・回答済みの再登録を防ぐ。 */
  registered?: Record<string, string[]>;
};

const prefix = "reply-inbox:";
const chatBucketPrefix = "chat:";

/** 質問の有無を確かめられなかったときに、確かめ直すまでの間隔。失敗が続くと、上限まで倍にする。 */
const RETRY_MS = 60_000;
const RETRY_MAX_MS = 30 * 60_000;
export type QuestionCheck = "checked" | "checking" | "failed";

const scope = (db: Db, id: string) => {
  const chat = db.select().from(chats).where(eq(chats.id, id)).get();
  if (!chat || chat.archivedAt || chat.branchArchivedAt) return;
  const task = chat.taskId
    ? db.select().from(tasks).where(eq(tasks.id, chat.taskId)).get()
    : null;
  if (chat.taskId && (!task || task.archivedAt)) return;
  const tracksApprovals = !chat.managesTaskId && !chat.wikiPageId;
  const env = tracksApprovals
    ? task
      ? task.environmentId
      : chat.environmentId
    : null;
  return {
    chat,
    env,
    bucket: env ?? `${chatBucketPrefix}${chat.id}`,
    tracksApprovals,
    title: chat.title || task?.name || "会話",
  };
};

const last = (db: Db, id: string) =>
  db
    .select({ id: messages.id, role: messages.role })
    .from(messages)
    .where(eq(messages.chatId, id))
    .orderBy(desc(messages.seq))
    .get();

const recordRegistered = (state: State, chatId: string, messageId: string) => {
  if (!state.registered) state.registered = {};
  const seen = state.registered[chatId] ?? [];
  if (!seen.includes(messageId)) {
    state.registered[chatId] = [...seen.slice(-19), messageId];
  }
};

/** 以前のバージョンで 1 行に複数質問が入っていた確認事項を、1 問 1 項目に展開する。 */
const normalizeState = (raw: State): State => {
  const items: ReplyInboxItem[] = [];
  const state: State = {
    next: raw.next,
    items,
    ...(raw.registered ? { registered: { ...raw.registered } } : {}),
  };
  for (const item of raw.items) {
    if (!item.approvalId && item.questions.length > 1) {
      recordRegistered(state, item.chatId, item.messageId);
      const [first, ...rest] = item.questions;
      if (first) items.push({ ...item, questions: [first] });
      for (const question of rest) {
        items.push({
          ...item,
          number: state.next++,
          questions: [question],
        });
      }
      continue;
    }
    items.push(item);
  }
  return state;
};

/** 確認事項がまだ有効か。gone は答え終えたか元の回答が無いもの、queued は返信が予約で待っているもの。 */
const questionState = (
  db: Db,
  { chatId, messageId }: Pick<ReplyInboxItem, "chatId" | "messageId">,
): "open" | "queued" | "gone" => {
  const source = db
    .select({ seq: messages.seq })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.chatId, chatId)))
    .get();
  if (!source) return "gone";
  // 確認事項ダイアログからの部分回答（clarification:%）では未回答の質問を消さない。
  // 利用者が通常のチャット入力で返信したときだけ古い確認事項を取り除く。
  const manualUserAfter = db
    .select({ seq: messages.seq })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, chatId),
        eq(messages.role, "user"),
        notLike(messages.id, "clarification:%"),
        gt(messages.seq, source.seq),
      ),
    )
    .get();
  if (manualUserAfter) return "gone";
  return db
    .select({ id: queuedMessages.id })
    .from(queuedMessages)
    .where(
      and(
        eq(queuedMessages.chatId, chatId),
        notLike(queuedMessages.id, "clarification:%"),
      ),
    )
    .get()
    ? "queued"
    : "open";
};

export type OpenReplies = {
  /** 利用者がまだ答えていない質問の数。 */
  questions: number;
  /** 実行中の承認待ちが、利用者への質問だけのとき true。 */
  asking: boolean;
};

/**
 * 利用者の返事を待っている会話。整理も登録もせず、DB を読むだけにする。
 * 承認のブローカーを持たない別プロセス（monet mcp）でも使えるように、承認が続いているかは会話の状態で見る。
 */
export const openReplies = (db: Db, env: string): Map<string, OpenReplies> => {
  const stored = db
    .select({ value: appState.value })
    .from(appState)
    .where(eq(appState.key, prefix + env))
    .get()?.value as State | undefined;
  const result = new Map<string, OpenReplies>();
  for (const [chatId, items] of Map.groupBy(
    stored?.items ?? [],
    (item) => item.chatId,
  )) {
    const awaiting =
      db
        .select({ status: chats.status })
        .from(chats)
        .where(eq(chats.id, chatId))
        .get()?.status === "awaiting_approval";
    const pending = awaiting ? items.filter((item) => item.approvalId) : [];
    const questions = items
      .filter(
        (item) =>
          item.questions.length > 0 &&
          (pending.includes(item) || questionState(db, item) === "open"),
      )
      .reduce((sum, item) => sum + item.questions.length, 0);
    const asking =
      pending.length > 0 &&
      pending.every((item) => item.tool === ASK_USER_QUESTION_TOOL);
    if (questions || asking) result.set(chatId, { questions, asking });
  }
  return result;
};

export const createReplyInbox = (
  db: Db,
  approvals: Pick<ApprovalBroker, "pendingFor">,
) => {
  const change = <T>(bucket: string, fn: (state: State, tx: Db) => T) =>
    db.transaction(
      (tx) => {
        const stored = tx
          .select()
          .from(appState)
          .where(eq(appState.key, prefix + bucket))
          .get()?.value as State | undefined;
        const before = stored ? JSON.stringify(stored) : "";
        const state = stored ? normalizeState(stored) : { next: 1, items: [] };
        const result = fn(state, tx);
        const after = JSON.stringify(state);
        if (
          after !== before &&
          (stored !== undefined || state.items.length > 0)
        ) {
          const row = {
            key: prefix + bucket,
            value: state,
            updatedAt: new Date(),
          };
          tx.insert(appState)
            .values(row)
            .onConflictDoUpdate({
              target: appState.key,
              set: { value: state, updatedAt: row.updatedAt },
            })
            .run();
        }
        return result;
      },
      { behavior: "immediate" },
    );

  const register = (
    id: string,
    messageId: string,
    questions: ClarificationQuestion[],
  ) => {
    const origin = scope(db, id);
    if (!origin || !questions.length) return;
    change(origin.bucket, (state, tx) => {
      const current = last(tx, id);
      if (
        current?.id !== messageId ||
        current.role !== "assistant" ||
        scope(tx, id)?.bucket !== origin.bucket
      )
        return;
      const seen = state.registered?.[id] ?? [];
      if (seen.includes(messageId)) return;
      recordRegistered(state, id, messageId);

      // 未回答のまま残っている質問と同じ文言は二重に登録しない。
      const existing = new Set(
        state.items
          .filter((i) => i.chatId === id && !i.approvalId)
          .flatMap((i) =>
            i.questions.map((q) => normalizeInlineMarkdown(q.question)),
          ),
      );
      for (const question of questions) {
        const normalized = normalizeInlineMarkdown(question.question);
        if (!normalized || existing.has(normalized)) continue;
        existing.add(normalized);
        state.items.push({
          number: state.next++,
          chatId: id,
          messageId,
          questions: [question],
          until: 0,
        });
      }
    });
  };

  // 承認の入力や許可情報はコピーせず、実行中のブローカーだけを正とする。
  const sync = (id: string) => {
    const origin = scope(db, id);
    if (!origin?.tracksApprovals) return;
    change(origin.bucket, (state, tx) => {
      const pending = approvals.pendingFor(id);
      state.items = state.items.filter(
        (i) =>
          i.chatId !== id ||
          !i.approvalId ||
          pending.some((p) => p.approvalId === i.approvalId),
      );
      for (const p of pending) {
        if (state.items.some((i) => i.approvalId === p.approvalId)) continue;
        const questions =
          p.toolName === ASK_USER_QUESTION_TOOL ? questionsOf(p.input) : [];
        state.items.push({
          number: state.next++,
          chatId: id,
          messageId: last(tx, id)?.id ?? p.approvalId,
          approvalId: p.approvalId,
          tool: p.toolName,
          questions,
          until: 0,
        });
      }
    });
  };

  const active = (
    bucket: string,
    only?: string,
    includeSnoozed = false,
    cosId?: string,
  ) =>
    change(bucket, (state, tx) => {
      const rows: (ReplyInboxItem & { title: string })[] = [];
      const extra: ReplyInboxItem[] = [];
      state.items = state.items.filter((i) => {
        if (only && only !== i.chatId) return true;
        const target = scope(tx, i.chatId);
        if (target?.bucket !== bucket) return false;
        if (i.approvalId) {
          if (
            !approvals
              .pendingFor(i.chatId)
              .some((p) => p.approvalId === i.approvalId)
          ) {
            // 再起動で古い承認は無効。質問だけは通常の返信で再開できるように残す。
            if (!i.questions.length) return false;
            delete i.approvalId;
            delete i.tool;
            if (i.questions.length > 1) {
              const [first, ...rest] = i.questions;
              if (first) i.questions = [first];
              for (const q of rest) {
                extra.push({
                  ...i,
                  number: state.next++,
                  questions: [q],
                });
              }
            }
          }
        }
        if (!i.approvalId) {
          const state = questionState(tx, i);
          if (state === "gone") return false;
          if (state === "queued") return true;
        }
        if (includeSnoozed || i.until <= Date.now())
          rows.push({ ...i, title: target.title });
        return true;
      });
      if (extra.length > 0) {
        for (const item of extra) {
          state.items.push(item);
          const target = scope(tx, item.chatId);
          if (target && (includeSnoozed || item.until <= Date.now())) {
            rows.push({ ...item, title: target.title });
          }
        }
      }
      if (!only && state.registered) {
        for (const chatId of Object.keys(state.registered)) {
          if (scope(tx, chatId)?.bucket !== bucket) {
            delete state.registered[chatId];
          }
        }
      }
      // 要約のない既存の確認事項には、質問時点までの会話を表示用にだけ添える。
      if (cosId) {
        const excerpts = new Map<string, string>();
        for (const row of rows) {
          const question = row.questions[0];
          if (
            row.chatId === cosId ||
            row.approvalId ||
            !question ||
            question.context
          )
            continue;
          let context = excerpts.get(row.messageId);
          if (context === undefined) {
            const end = tx
              .select({ seq: messages.seq })
              .from(messages)
              .where(
                and(
                  eq(messages.chatId, row.chatId),
                  eq(messages.id, row.messageId),
                ),
              );
            context = tx
              .select({ role: messages.role, parts: messages.parts })
              .from(messages)
              .where(
                and(eq(messages.chatId, row.chatId), lte(messages.seq, end)),
              )
              .orderBy(desc(messages.seq))
              .limit(4)
              .all()
              .reverse()
              .flatMap((message) => {
                const text = excerptOf(clarificationText(message), 240);
                if (!text || text === question.question) return [];
                return [
                  `${message.role === "user" ? "依頼" : "担当"}：${text}`,
                ];
              })
              .join("\n");
            excerpts.set(row.messageId, context);
          }
          if (context) row.questions = [{ ...question, context }];
        }
      }
      return rows;
    });

  const list = (id: string) => {
    const origin = scope(db, id);
    if (!origin) return [];
    return isCos(origin.chat)
      ? active(origin.bucket, undefined, false, id)
      : active(origin.bucket, id);
  };

  // 質問の有無を確かめた・確かめられなかった会話と、そのときの最後のメッセージ。
  // 再起動すると消えるので、前提待ちの会話は再開の前に確かめ直す。
  const verified = new Map<string, string>();
  const unverified = new Map<
    string,
    { messageId: string; count: number; retryAt: number }
  >();
  /** 取り出せた質問（無ければ空）を登録し、その回答を確かめ終えたことにする。 */
  const settle = (
    id: string,
    messageId: string,
    questions: ClarificationQuestion[],
  ) => {
    register(id, messageId, questions);
    verified.set(id, messageId);
    unverified.delete(id);
  };

  // 担当を開いていないときも、回答終了時に既存の確認事項抽出を一度だけ実行する。
  const extractQuestions = async (
    id: string,
    repo: ChatRepository,
    extract: ClarificationQuestionExtractor,
  ): Promise<"verified" | "unverified" | undefined> => {
    const origin = scope(db, id);
    if (
      !origin?.env ||
      !db
        .select({ id: cosDelegations.id })
        .from(cosDelegations)
        .where(
          and(
            eq(cosDelegations.environmentId, origin.env),
            eq(cosDelegations.chatId, id),
            eq(cosDelegations.dismissed, false),
          ),
        )
        .get()
    )
      return;
    const result = repo.getChat(id);
    if (Result.isFailure(result)) return "unverified";
    const { chat, messages: history } = result.value;
    const message = history.at(-1);
    if (message?.role !== "assistant") return;
    const questions = await extract(chat, history, message.id);
    if (Result.isFailure(questions)) return "unverified";
    if (scope(db, id)?.env !== origin.env) return;
    settle(id, message.id, questions.value);
    return "verified";
  };

  const checking = new Map<string, Promise<void>>();
  /** 最後の回答の質問を取り出して登録する。確かめられなかったら、質問なしとは扱わずに残す。 */
  const collect = (
    id: string,
    repo: ChatRepository,
    extract: ClarificationQuestionExtractor,
  ): Promise<void> => {
    const messageId = last(db, id)?.id;
    const key = `${id}:${messageId}`;
    const running = checking.get(key);
    if (running) return running;
    const started = extractQuestions(id, repo, extract)
      .catch((error) => {
        console.warn("担当の回答の質問を確認できませんでした", error);
        return "unverified" as const;
      })
      .then((result) => {
        checking.delete(key);
        if (!messageId || result !== "unverified") return;
        const before = unverified.get(id);
        const count = before?.messageId === messageId ? before.count + 1 : 1;
        unverified.set(id, {
          messageId,
          count,
          retryAt:
            Date.now() + Math.min(RETRY_MAX_MS, RETRY_MS * 2 ** (count - 1)),
        });
      });
    checking.set(key, started);
    return started;
  };
  /** 最後の回答に、利用者への質問が無いかを確かめた結果。failed は確かめられず、あとで確かめ直すもの。 */
  const questionCheck = (id: string): QuestionCheck => {
    const messageId = last(db, id)?.id;
    if (messageId !== undefined && verified.get(id) === messageId)
      return "checked";
    return messageId !== undefined &&
      unverified.get(id)?.messageId === messageId
      ? "failed"
      : "checking";
  };
  /** まだ確かめていない回答を確かめる。失敗したあとは、間隔を空けて確かめ直す。 */
  const recheck = async (
    id: string,
    repo: ChatRepository,
    extract: ClarificationQuestionExtractor,
  ) => {
    const state = questionCheck(id);
    if (state === "checked") return;
    if (state === "failed" && Date.now() < (unverified.get(id)?.retryAt ?? 0))
      return;
    await collect(id, repo, extract);
  };

  return {
    register,
    sync,
    list,
    /** 担当へ送れた回答を、答えた画面の CoS の会話に残す（#1278）。 */
    record: (
      id: string,
      chatId: string,
      items: readonly AnsweredItem[],
      batch?: string,
    ) => recordReplyNote(db, id, chatId, items, batch),
    waiting: (env: string) =>
      new Set(active(env, undefined, true).map((item) => item.chatId)),
    counts: () =>
      db
        .select({ key: appState.key })
        .from(appState)
        .where(like(appState.key, `${prefix}%`))
        .all()
        .flatMap(({ key }) => {
          const bucket = key.slice(prefix.length);
          if (bucket.startsWith(chatBucketPrefix)) return [];
          const items = active(bucket);
          return items.length
            ? [
                {
                  env: bucket,
                  count: items.length,
                  expired: items.filter((i) => i.until > 0).map((i) => i.until),
                },
              ]
            : [];
        }),
    snooze: (
      id: string,
      number: number,
      messageId: string,
      minutes: number,
    ) => {
      const origin = scope(db, id);
      if (
        !origin ||
        !list(id).some((i) => i.number === number && i.messageId === messageId)
      )
        return false;
      return change(origin.bucket, (state) => {
        const item = state.items.find(
          (i) => i.number === number && i.messageId === messageId,
        );
        if (!item) return false;
        item.until = Date.now() + minutes * 60000;
        return true;
      });
    },
    dismiss: (id: string, number: number, messageId: string) => {
      const origin = scope(db, id);
      if (
        !origin ||
        !list(id).some(
          (i) =>
            i.number === number && i.messageId === messageId && !i.approvalId,
        )
      )
        return false;
      return change(origin.bucket, (state) => {
        const before = state.items.length;
        state.items = state.items.filter(
          (i) =>
            !(
              i.number === number &&
              i.messageId === messageId &&
              !i.approvalId
            ),
        );
        return state.items.length !== before;
      });
    },
    remove: (
      id: string,
      chatId: string,
      targets: readonly { number: number; messageId: string }[],
    ) => {
      const origin = scope(db, id);
      if (!origin || targets.length === 0) return false;
      const keys = new Set(targets.map((t) => `${t.number}:${t.messageId}`));
      return change(origin.bucket, (state) => {
        const before = state.items.length;
        state.items = state.items.filter(
          (i) =>
            !(
              i.chatId === chatId &&
              !i.approvalId &&
              keys.has(`${i.number}:${i.messageId}`)
            ),
        );
        return state.items.length !== before;
      });
    },
    settle,
    collect,
    questionCheck,
    recheck,
  };
};
