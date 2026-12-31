/**
 * CoS の画面から担当の確認事項に答えた内容を、その CoS の会話に記録する（#1278）。
 * 回答は担当へ直接送ったあとなので、AI は起動せず、次に利用者が送るときに背景情報として渡す。
 */
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { isCos } from "../chat/cos.ts";
import { COS_REPLY_NOTE_TITLE } from "../chat/thread-note.ts";
import { DatabaseError } from "../db/chat-repository.ts";
import { chats, type Db, tasks } from "../db/index.ts";
import { oneLine } from "./one-line.ts";
import { appendThreadNote } from "./thread-notes.ts";

export type AnsweredItem = {
  number: number;
  messageId: string;
  question: string;
  answer: string;
};

/** AI に渡す文の長さの上限。画面には全文を残す。 */
const MAX_QUESTION = 500;
const MAX_ANSWER = 2000;

/** 記録できなくても、担当への送信には影響させない。 */
export const recordReplyNote = (
  db: Db,
  cosId: string,
  chatId: string,
  items: readonly AnsweredItem[],
  /** 1 回の送信の印。担当ごとに分かれた回答を 1 件にまとめる。 */
  batch?: string,
): void => {
  const result = Result.pipe(
    Result.try({
      try: () => {
        const find = (id: string) =>
          db.select().from(chats).where(eq(chats.id, id)).get();
        const cos = find(cosId);
        const worker = find(chatId);
        if (!cos || !isCos(cos) || !worker) return;
        const task = worker.taskId
          ? db.select().from(tasks).where(eq(tasks.id, worker.taskId)).get()
          : undefined;
        return { task, title: worker.title };
      },
      catch: (cause) => new DatabaseError({ cause }),
    }),
    Result.andThen((found) => {
      if (found === undefined) return Result.succeed();
      const { task, title } = found;
      const name = oneLine(task?.name || title || "新しいスレッド", 100);
      return Result.pipe(
        appendThreadNote(
          db,
          cosId,
          {
            kind: "note",
            title: COS_REPLY_NOTE_TITLE,
            ...(batch === undefined ? {} : { batch }),
            entries: items.map(({ number, messageId, question, answer }) => ({
              key: `${chatId}:${messageId}:${number}`,
              text: [
                "利用者が依頼先の会話へ直接回答（送信済み）",
                `${task ? "タスク" : "会話"}「${name}」`,
                `質問「${oneLine(question, MAX_QUESTION)}」`,
                `回答「${oneLine(answer, MAX_ANSWER)}」`,
              ].join(" / "),
              reply: { question, answer, name },
              ...(task ? { taskId: task.id } : {}),
              chatId,
            })),
            createdAt: new Date().toISOString(),
          },
          // 利用者自身の操作なので、未読として知らせない
          { unread: false },
        ),
        Result.map(() => undefined),
      );
    }),
  );
  if (Result.isFailure(result))
    console.warn(
      "確認事項への回答を CoS の会話に記録できませんでした:",
      result.error,
    );
};
