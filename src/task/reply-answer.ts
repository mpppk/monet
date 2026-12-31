import { Result } from "@praha/byethrow";
import { z } from "zod";
import { isCos } from "../chat/cos.ts";
import { withSender } from "../chat/message-sender.ts";
import type { RouterContext } from "../router.ts";

export const replyInput = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  /** 複数の担当へまとめて送るとき、1 回の送信で共通の値。記録を 1 件にまとめるために使う（#1278）。 */
  batch: z.string().min(1).max(100).optional(),
  items: z
    .array(
      z.object({
        number: z.number().int().positive(),
        messageId: z.string().min(1),
        answer: z.string().trim().min(1).max(10000),
      }),
    )
    .min(1)
    .max(50),
});

export type ReplyAnswerResult =
  | { error: null; queuedId: string }
  | { error: string; queuedId?: undefined };

// 回答済みの確認事項だけをまとめて 1 件のメッセージとして予約し、未回答の確認事項は残す。
export function answerReply(
  context: Pick<
    RouterContext,
    "replyInbox" | "queue" | "chats" | "queueDispatcher"
  >,
  input: z.infer<typeof replyInput>,
): ReplyAnswerResult {
  const stale =
    "回答済みか、質問が更新されました。依頼先の会話を確認してください。";
  const seenNumbers = new Set<number>();
  for (const entry of input.items) {
    if (seenNumbers.has(entry.number)) return { error: stale };
    seenNumbers.add(entry.number);
  }

  const active = context.replyInbox?.list(input.id) ?? [];
  const matched: {
    number: number;
    messageId: string;
    question: string;
    answer: string;
  }[] = [];

  for (const entry of input.items) {
    const row = active.find(
      (item) =>
        item.chatId === input.chatId &&
        item.number === entry.number &&
        item.messageId === entry.messageId &&
        !item.approvalId &&
        item.questions.length === 1,
    );
    const question = row?.questions[0]?.question;
    if (!row || !question) return { error: stale };
    matched.push({
      number: row.number,
      messageId: row.messageId,
      question,
      answer: entry.answer,
    });
  }

  const found = context.chats.getChat(input.chatId);
  if (Result.isFailure(found)) return { error: stale };
  const { messages } = found.value;
  const key = matched
    .map((item) => `${item.messageId}:${item.number}`)
    .sort()
    .join(",");
  const queueId = `clarification:${input.chatId}:${key}`;
  if (messages.some((message) => message.id === queueId)) {
    return { error: stale };
  }
  const queued = context.queue.list(input.chatId);
  if (
    Result.isSuccess(queued) &&
    queued.value.some((item) => item.id === queueId)
  ) {
    return { error: stale };
  }

  const text = matched
    .map(
      ({ question, answer }, index) =>
        `${index + 1}. ${question}\n   回答：${answer}`,
    )
    .join("\n\n");
  const added = context.queue.add({
    id: queueId,
    chatId: input.chatId,
    // 返事待ちの画面で利用者が答えたもの（#1237）
    parts: isCos(found.value.chat)
      ? withSender<unknown>([{ type: "text", text }], {
          by: "user",
          // 本文には AI が書いた質問も入るので、利用者の答えを分けて残す（#1254）
          words: matched.map(({ answer }) => answer),
        })
      : [{ type: "text", text }],
  });
  if (Result.isFailure(added)) {
    return { error: "予約できませんでした。もう一度お試しください。" };
  }
  context.replyInbox?.remove(
    input.id,
    input.chatId,
    matched.map(({ number, messageId }) => ({ number, messageId })),
  );
  context.queueDispatcher.dispatch(input.chatId);
  // CoS への回答は、そのまま CoS の会話に残る
  if (input.id !== input.chatId && !isCos(found.value.chat))
    context.replyInbox?.record(input.id, input.chatId, matched, input.batch);
  return { error: null, queuedId: added.value.id };
}
