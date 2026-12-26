import { Result } from "@praha/byethrow";
import { z } from "zod";
import { ASK_USER_QUESTION_TOOL } from "../chat/ask-user-question.ts";
import { clarificationAnswerId } from "../chat/clarification-questions.ts";
import type { RouterContext } from "../router.ts";

export const replyInput = z.object({
  id: z.string().min(1),
  chatId: z.string().min(1),
  number: z.number().int().positive(),
  messageId: z.string().min(1),
  approvalId: z.string().optional(),
  answers: z.array(z.string().trim().min(1).max(10000)).min(1).max(50),
});

// 再照会から予約までの間に他のリクエストを挟まない。担当での直接回答と同じ予約IDを使う。
export function answerReply(
  context: Pick<
    RouterContext,
    "replyInbox" | "queue" | "chats" | "approvals" | "queueDispatcher"
  >,
  input: z.infer<typeof replyInput>,
) {
  const stale =
    "回答済みか、質問が更新されました。担当の会話を確認してください。";
  const row = context.replyInbox
    ?.list(input.id)
    .find(
      (item) =>
        item.chatId === input.chatId &&
        item.number === input.number &&
        item.messageId === input.messageId &&
        item.approvalId === input.approvalId,
    );
  if (
    !row ||
    !row.questions.length ||
    row.questions.length !== input.answers.length
  )
    return stale;
  const { chatId, approvalId } = row;
  if (approvalId) {
    if (
      row.tool !== ASK_USER_QUESTION_TOOL ||
      !context.approvals
        .pendingFor(chatId)
        .some(
          (item) =>
            item.approvalId === approvalId &&
            item.toolName === ASK_USER_QUESTION_TOOL,
        )
    )
      return stale;
    const answers = Object.fromEntries(
      row.questions.map((q, index) => [q.question, input.answers[index] ?? ""]),
    );
    return Result.isSuccess(
      context.approvals.respond({ chatId, approvalId, answers }),
    )
      ? null
      : stale;
  }
  const found = context.chats.getChat(chatId);
  if (Result.isFailure(found)) return stale;
  const { chat, messages } = found.value;
  const id = clarificationAnswerId(row.messageId);
  if (
    chat.status !== "idle" ||
    messages.at(-1)?.id !== row.messageId ||
    messages.some((m) => m.id === id)
  )
    return stale;
  const text = row.questions
    .map(
      ({ question }, i) =>
        `${i + 1}. ${question}\n   回答：${input.answers[i]}`,
    )
    .join("\n\n");
  const added = context.queue.add({
    id,
    chatId,
    parts: [{ type: "text", text }],
  });
  if (Result.isFailure(added))
    return "予約できませんでした。もう一度お試しください。";
  context.queueDispatcher.dispatch(chatId);
  return null;
}
