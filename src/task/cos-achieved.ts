/**
 * 別の会話で目的が達成された未開始の提案を、完了の知らせへの回答で一覧から外すときの確認（#1347）。
 * 達成したかの判断は CoS の AI が行う。AI の判断だけでは外さず、知らせの対象の会話の最後の回答に、目的と
 * 完了条件のすべての項目の根拠があることをサーバで確かめる。照合できても、意味まで保証するものではないので、
 * 利用者が元に戻せるように残し、戻した提案は二度と自動では外さない。
 */
import { and, asc, desc, eq, gt } from "drizzle-orm";
import * as z from "zod";
import type { TurnOrigin } from "../chat/chat-service.ts";
import { type MessageSender, senderOf } from "../chat/message-sender.ts";
import { questionTextOf } from "../chat/quote.ts";
import { threadNoteOf } from "../chat/thread-note.ts";
import type { Db } from "../db/index.ts";
import { type ChatRow, messages } from "../db/schema.ts";
import { answerEndOf } from "./cos-start.ts";

const MAX_ITEMS = 50;
/** 「完了」「OK」のような、何を指すか分からない抜粋を根拠にしない。 */
const MIN_QUOTE = 6;

const quote = z.string().trim().min(1).max(500);
export const achievedSchema = z
  .strictObject({
    chat_id: z.string().min(1),
    purpose: quote,
    conditions: z.array(z.array(quote).min(1).max(5)).min(1).max(MAX_ITEMS),
  })
  .describe("自動の知らせに手順があるときだけ使う、達成の根拠");
export type AchievedInput = z.infer<typeof achievedSchema>;

/** 一覧から外した提案に残す根拠。 */
export type Achieved = {
  /** 達成した会話と、根拠にした回答への質問。 */
  chatId: string;
  questionId: string;
  /** 知らせ（CoS の会話の質問）。 */
  noticeId: string;
  purpose: string;
  conditions: { condition: string; quotes: string[] }[];
};

/** 完了条件を、根拠を 1 つずつ確かめる項目に分ける。 */
export const completionItems = (completion: string): string[] =>
  completion
    .split(/[\r\n。；;]+|(?<=[.!?！？])\s+/)
    .map((item) => item.replace(/^\s*(?:(?:[-*+・]|\d+[.)])\s*)+/, "").trim())
    .filter((item) => /[\p{L}\p{N}]/u.test(item));

/** 知らせの質問の送信元。知らせで始まった回答でなければ undefined。 */
export const noticeOf = (
  db: Db,
  sourceId: string,
  turn: TurnOrigin | undefined,
): Extract<MessageSender, { by: "event" }> | undefined => {
  if (turn === undefined) return undefined;
  const question = db
    .select({ parts: messages.parts })
    .from(messages)
    .where(and(eq(messages.id, turn.questionId), eq(messages.chatId, sourceId)))
    .get();
  const sender = question && senderOf(question.parts);
  return sender?.by === "event" ? sender : undefined;
};

const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");

/** 会話の最後の質問と、その回答の本文。 */
const latestAnswer = (db: Db, chatId: string) => {
  const question = db
    .select({ id: messages.id, seq: messages.seq })
    .from(messages)
    .where(and(eq(messages.chatId, chatId), eq(messages.role, "user")))
    .orderBy(desc(messages.seq))
    .get();
  if (question === undefined) return undefined;
  const answers = db
    .select({ parts: messages.parts, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.chatId, chatId),
        eq(messages.role, "assistant"),
        gt(messages.seq, question.seq),
      ),
    )
    .orderBy(asc(messages.seq))
    .all()
    .filter(({ parts }) => threadNoteOf(parts) === undefined)
    .map(({ parts, createdAt }) => ({
      text: normalize(questionTextOf(parts)),
      at: createdAt.getTime(),
    }));
  return { questionId: question.id, answers };
};

/**
 * 根拠を確かめ、残す記録を返す。外せなければ、その理由を文字列で返す。
 * 提案の状態（確認待ちか）は呼び出し側で、同じ書き込みのトランザクションの中で確かめる。
 */
export const verifyAchieved = (
  db: Db,
  {
    notice,
    noticeId,
    proposal,
    worker,
    input,
  }: {
    notice: Extract<MessageSender, { by: "event" }>;
    noticeId: string;
    proposal: {
      id: string;
      revision: number;
      /** 登録したか、最後に書き換えた日時。 */
      since: number;
      completion: string;
      chatId: string | undefined;
    };
    /** この環境の、根拠にする会話。 */
    worker: Pick<ChatRow, "id" | "status"> | undefined;
    input: AchievedInput;
  },
): Achieved | string => {
  const listed = notice.tidy?.proposals.find(({ id }) => id === proposal.id);
  if (!listed) return "今回の知らせで照合する提案ではありません";
  if (listed.revision !== proposal.revision)
    return "知らせのあとに、提案の内容が変わっています";
  if (!worker || !notice.tidy?.chatIds.includes(input.chat_id))
    return "chat_id が、今回の知らせで答え終えた会話ではありません";
  if (input.chat_id === proposal.chatId)
    return "提案の依頼先の会話そのもので、別の会話ではありません";
  const latest = latestAnswer(db, worker.id);
  if (
    latest === undefined ||
    worker.status !== "idle" ||
    answerEndOf(db, worker.id, latest.questionId) !== "done"
  )
    return "その会話の最後の回答が、最後まで終わっていません";
  const answers = latest.answers.filter(({ at }) => at >= proposal.since);
  if (!answers.length)
    return "その会話の最後の回答は、提案を登録・変更するより前のものです";
  const items = completionItems(proposal.completion);
  if (items.length !== input.conditions.length)
    return `conditions は、completion_items の ${items.length} 件と同じ順・同じ数で指定してください`;
  const missing = [input.purpose, ...input.conditions.flat()].find((text) => {
    const wanted = normalize(text);
    return (
      wanted.length < MIN_QUOTE ||
      !answers.some((answer) => answer.text.includes(wanted))
    );
  });
  if (missing !== undefined)
    return `根拠「${missing.slice(0, 80)}」が短すぎるか、その会話の最後の回答の本文に見つかりません`;
  return {
    chatId: worker.id,
    questionId: latest.questionId,
    noticeId,
    purpose: input.purpose,
    conditions: items.map((condition, i) => ({
      condition,
      quotes: input.conditions[i] ?? [],
    })),
  };
};
