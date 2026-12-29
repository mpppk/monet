import type {
  ThreadNoteEntry,
  ThreadNoteReply,
} from "../../chat/thread-note.ts";

/** 確認事項への回答の記録 1 件。保存された値が型どおりでなければ undefined（文のまま出す）。 */
export const cosReplyOf = ({
  reply,
}: ThreadNoteEntry): ThreadNoteReply | undefined =>
  typeof reply === "object" &&
  reply !== null &&
  typeof reply.question === "string" &&
  typeof reply.answer === "string" &&
  typeof reply.name === "string"
    ? reply
    : undefined;

/** 記録の中で省略する長さか（150 字か 3 行を超える）。 */
export const isLongReply = (text: string): boolean =>
  text.length > 150 || text.split("\n").length > 3;
