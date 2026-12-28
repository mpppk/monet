import { Result } from "@praha/byethrow";
import { and, eq } from "drizzle-orm";
import { DatabaseError } from "../db/chat-repository.ts";
import type { Db } from "../db/index.ts";
import { messages } from "../db/schema.ts";
import type { TurnOrigin } from "./chat-service.ts";
import { isSentByUser } from "./message-sender.ts";

/**
 * 利用者が画面から送った質問で始まった回答か（#1237）。
 * ルーティン・別の会話の AI が送った質問、監視モードの確認（質問を持たない）、生成中にそれらを
 * 差し込んだ回答は、どれも false。確かめられないときも false にする。
 */
export const isUserTurn = (
  db: Db,
  chatId: string,
  turn: TurnOrigin | undefined,
): boolean => {
  if (turn === undefined || turn.mixed()) return false;
  const question = Result.try({
    try: () =>
      db
        .select({ parts: messages.parts })
        .from(messages)
        .where(
          and(
            eq(messages.id, turn.questionId),
            eq(messages.chatId, chatId),
            eq(messages.role, "user"),
          ),
        )
        .get(),
    catch: (cause) => new DatabaseError({ cause }),
  });
  return (
    Result.isSuccess(question) &&
    question.value !== undefined &&
    isSentByUser(question.value.parts)
  );
};
