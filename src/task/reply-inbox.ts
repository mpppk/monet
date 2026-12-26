import { Result } from "@praha/byethrow";
import { and, desc, eq, like } from "drizzle-orm";
import type { ApprovalBroker } from "../chat/approval-broker.ts";
import {
  ASK_USER_QUESTION_TOOL,
  questionsOf,
} from "../chat/ask-user-question.ts";
import type {
  ClarificationQuestion,
  ClarificationQuestionExtractor,
} from "../chat/clarification-questions.ts";
import { isCos } from "../chat/cos.ts";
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

type Item = {
  number: number;
  chatId: string;
  messageId: string;
  approvalId?: string;
  tool?: string;
  questions: ClarificationQuestion[];
  until: number;
};
type State = { next: number; items: Item[] };
const prefix = "reply-inbox:";
const scope = (db: Db, id: string) => {
  const chat = db.select().from(chats).where(eq(chats.id, id)).get();
  if (
    !chat ||
    chat.archivedAt ||
    chat.branchArchivedAt ||
    chat.managesTaskId ||
    chat.wikiPageId
  )
    return;
  const task = chat.taskId
    ? db.select().from(tasks).where(eq(tasks.id, chat.taskId)).get()
    : null;
  if (chat.taskId && (!task || task.archivedAt)) return;
  const env = task ? task.environmentId : chat.environmentId;
  if (env) return { chat, env, title: chat.title || task?.name || "会話" };
};
const last = (db: Db, id: string) =>
  db
    .select({ id: messages.id, role: messages.role })
    .from(messages)
    .where(eq(messages.chatId, id))
    .orderBy(desc(messages.seq))
    .get();
export const createReplyInbox = (
  db: Db,
  approvals: Pick<ApprovalBroker, "pendingFor">,
) => {
  const read = (tx: Db, env: string): State =>
    (tx
      .select()
      .from(appState)
      .where(eq(appState.key, prefix + env))
      .get()?.value as State | undefined) ?? { next: 1, items: [] };
  const change = <T>(env: string, fn: (state: State, tx: Db) => T) =>
    db.transaction(
      (tx) => {
        const state = read(tx, env);
        const before = JSON.stringify(state);
        const result = fn(state, tx);
        if (JSON.stringify(state) !== before) {
          const row = {
            key: prefix + env,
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
    change(origin.env, (state, tx) => {
      const current = last(tx, id);
      if (
        current?.id !== messageId ||
        current.role !== "assistant" ||
        scope(tx, id)?.env !== origin.env
      )
        return;
      if (
        state.items.some(
          (i) => i.chatId === id && i.messageId === messageId && !i.approvalId,
        )
      )
        return;
      state.items = state.items.filter((i) => i.chatId !== id || i.approvalId);
      state.items.push({
        number: state.next++,
        chatId: id,
        messageId,
        questions,
        until: 0,
      });
    });
  };
  // 承認の入力や許可情報はコピーせず、実行中のブローカーだけを正とする。
  const sync = (id: string) => {
    const origin = scope(db, id);
    if (!origin) return;
    change(origin.env, (state, tx) => {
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
  const active = (env: string, only?: string, includeSnoozed = false) =>
    change(env, (state, tx) => {
      const rows: (Item & { title: string })[] = [];
      state.items = state.items.filter((i) => {
        if (only && only !== i.chatId) return true;
        const target = scope(tx, i.chatId);
        if (target?.env !== env) return false;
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
          }
        }
        if (!i.approvalId) {
          const latestUser = tx
            .select({ seq: messages.seq })
            .from(messages)
            .where(
              and(eq(messages.chatId, i.chatId), eq(messages.role, "user")),
            )
            .orderBy(desc(messages.seq))
            .get();
          const source = tx
            .select({ seq: messages.seq })
            .from(messages)
            .where(
              and(eq(messages.id, i.messageId), eq(messages.chatId, i.chatId)),
            )
            .get();
          if (!source || (latestUser && latestUser.seq > source.seq))
            return false;
          if (
            tx
              .select({ id: queuedMessages.id })
              .from(queuedMessages)
              .where(eq(queuedMessages.chatId, i.chatId))
              .get()
          )
            return true;
        }
        if (includeSnoozed || i.until <= Date.now())
          rows.push({ ...i, title: target.title });
        return true;
      });
      return rows;
    });
  const list = (id: string) => {
    const origin = scope(db, id);
    return origin
      ? active(origin.env, isCos(origin.chat) ? undefined : id)
      : [];
  };
  return {
    register,
    sync,
    list,
    waiting: (env: string) =>
      new Set(active(env, undefined, true).map((item) => item.chatId)),
    counts: () =>
      db
        .select({ key: appState.key })
        .from(appState)
        .where(like(appState.key, prefix + "%"))
        .all()
        .flatMap(({ key }) => {
          const env = key.slice(prefix.length);
          const items = active(env);
          return items.length
            ? [
                {
                  env,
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
      return change(origin.env, (state) => {
        const item = state.items.find(
          (i) => i.number === number && i.messageId === messageId,
        );
        if (!item) return false;
        item.until = Date.now() + minutes * 60000;
        return true;
      });
    },
    // 担当を開いていないときも、回答終了時に既存の確認事項抽出を一度だけ実行する。
    collect: async (
      id: string,
      repo: ChatRepository,
      extract: ClarificationQuestionExtractor,
    ) => {
      const origin = scope(db, id);
      if (
        !origin ||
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
      if (Result.isFailure(result)) return;
      const { chat, messages: history } = result.value;
      const message = history.at(-1);
      if (message?.role !== "assistant") return;
      const questions = await extract(chat, history, message.id);
      if (scope(db, id)?.env === origin.env)
        register(id, message.id, questions);
    },
  };
};
