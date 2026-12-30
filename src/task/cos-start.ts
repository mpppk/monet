/**
 * はっきり依頼された作業を、CoS が確認なしで開始するときの確認（#1254）。
 * AI の判断だけでは始めず、利用者が画面から送ったメッセージへの回答であることと、根拠にした発言が
 * 利用者自身の文章にあることをサーバで確かめる。照合できても、意図まで保証するものではない。
 */
import { and, asc, eq, gt } from "drizzle-orm";
import type { TurnOrigin } from "../chat/chat-service.ts";
import { senderOf } from "../chat/message-sender.ts";
import { questionTextOf } from "../chat/quote.ts";
import { isUserTurn } from "../chat/user-turn.ts";
import type { Db } from "../db/index.ts";
import { chats, messages } from "../db/schema.ts";

/** 1 回の回答で、確認なしに開始できる件数。 */
export const MAX_STARTS_PER_ANSWER = 5;
const MIN_QUOTE = 2;

const normalize = (text: string) => text.normalize("NFKC").replace(/\s+/g, "");
const FENCE = /^\s*(?:(?:[-*+]|\d+[.)])\s+)*(`{3,}|~{3,})(.*)$/;
const FENCE_END = /^(\s*)(`{3,}|~{3,})\s*$/;
const widthOf = (text: string) => text.replaceAll("\t", "    ").length;
/**
 * 引用（>）とコードブロックを除いた文章。ほかから貼った文を、利用者の依頼と取り違えないため。
 * 除いた前後をつなげて別の文にしないよう、そこで分ける。
 */
const ownTexts = (text: string): string[] => {
  const blocks: string[][] = [[]];
  let fence: { mark: string; column: number } | undefined;
  for (const line of text.split(/\r\n?|[\n\u2028\u2029]/)) {
    if (fence !== undefined) {
      const [, indent = "", end = ""] = FENCE_END.exec(line) ?? [];
      // 4 字以上深い行は、コードの中身
      if (end.startsWith(fence.mark) && widthOf(indent) < fence.column + 4)
        fence = undefined;
      continue;
    }
    const [, mark = "", rest = ""] = FENCE.exec(line) ?? [];
    if (mark || /^\s*[>＞]/.test(line)) {
      // 1 行で閉じた ```…``` は、コードブロックの始まりではない
      if (mark && !(mark.startsWith("`") && rest.includes("`")))
        fence = { mark, column: widthOf(line.slice(0, line.indexOf(mark))) };
      blocks.push([]);
    } else blocks.at(-1)?.push(line);
  }
  return blocks.map((lines) => lines.join("\n"));
};

/** 根拠にした発言が、利用者自身の文章にあるか。引用・添付・参照ノートなど、本文以外は見ない。 */
export const quotedFromUser = (parts: readonly unknown[], quote: string) => {
  const wanted = normalize(quote);
  if (wanted.length < MIN_QUOTE) return false;
  const sender = senderOf(parts);
  if (sender?.by !== "user") return false;
  const found = (text: string) =>
    ownTexts(text).some((own) => normalize(own).includes(wanted));
  return (
    found(questionTextOf(parts)) &&
    // 確認事項への返信の本文には、AI が書いた質問も入っている
    (sender.words === undefined || sender.words.some(found))
  );
};

/** この回答では、発言を根拠に開始できない理由。開始できるなら undefined。 */
export const evidenceProblem = (
  db: Db,
  sourceId: string,
  turn: TurnOrigin | undefined,
  quote: string,
  /** 根拠を受け取る項目の名前。 */
  field = "start_quote",
): string | undefined => {
  if (turn === undefined || !isUserTurn(db, sourceId, turn))
    return "この回答は、利用者が画面から送ったメッセージで始まっていません";
  const question = db
    .select({ parts: messages.parts, metadata: messages.metadata })
    .from(messages)
    .where(and(eq(messages.id, turn.questionId), eq(messages.chatId, sourceId)))
    .get();
  const metadata = question?.metadata as {
    sideRecommendationActionId?: string;
  } | null;
  // おすすめの操作から送った質問は、AI が書いた文面
  if (!question || metadata?.sideRecommendationActionId !== undefined)
    return "この質問の文面は、利用者が書いたものではありません";
  return quotedFromUser(question.parts, quote)
    ? undefined
    : `${field} が、今回の利用者のメッセージの本文に見つかりません（引用・コードブロック・添付・資料の文は根拠にできません）`;
};

/**
 * 開始を登録した回答の状態。最後まで終わるまでは始めない（止める・やり直す時間を残す）。
 * 途中で終わったか、質問ごと無くなっていれば cancelled。終わった回答を保存できなかったら unsaved。
 */
export const answerStateOf = (
  db: Db,
  sourceId: string,
  questionId: string,
): "answering" | "done" | "cancelled" | "unsaved" => {
  const state = answerEndOf(db, sourceId, questionId);
  return state === "empty" ? "cancelled" : state;
};

/** answerStateOf のうち、止めも失敗もせずに、本文もツールも無いまま終わった回答を empty として分ける。 */
export const answerEndOf = (
  db: Db,
  sourceId: string,
  questionId: string,
): "answering" | "done" | "empty" | "cancelled" | "unsaved" => {
  const question = db
    .select({ seq: messages.seq, metadata: messages.metadata })
    .from(messages)
    .where(and(eq(messages.id, questionId), eq(messages.chatId, sourceId)))
    .get();
  if (!question) return "cancelled";
  if (
    (question.metadata as { answerSaveFailure?: unknown } | null)
      ?.answerSaveFailure !== undefined
  )
    return "unsaved";
  const after = db
    .select({
      role: messages.role,
      parts: messages.parts,
      metadata: messages.metadata,
    })
    .from(messages)
    .where(and(eq(messages.chatId, sourceId), gt(messages.seq, question.seq)))
    .orderBy(asc(messages.seq))
    .all();
  const next = after.findIndex(({ role }) => role === "user");
  const answers = next < 0 ? after : after.slice(0, next);
  const typesOf = (parts: readonly unknown[]) =>
    parts.map((part) => String((part as { type?: unknown } | null)?.type));
  if (
    answers.some(({ parts, metadata }) => {
      const state = metadata as { aborted?: boolean; failed?: boolean } | null;
      return (
        state?.aborted === true ||
        state?.failed === true ||
        typesOf(parts).includes("data-sleep-interrupted")
      );
    })
  )
    return "cancelled";
  const status = db
    .select({ status: chats.status })
    .from(chats)
    .where(eq(chats.id, sourceId))
    .get()?.status;
  if (next < 0 && (status === "running" || status === "awaiting_approval"))
    return "answering";
  // 記録（data-thread-note）などは回答に数えない
  return answers.some(({ parts }) =>
    typesOf(parts).some(
      (type) =>
        type === "text" || type === "dynamic-tool" || type.startsWith("tool-"),
    ),
  )
    ? "done"
    : // 記録や分岐の要約だけなら、回答は保存されていない
      answers.some(({ parts }) =>
          typesOf(parts).some(
            (type) =>
              type !== "data-thread-note" && type !== "data-branch-summary",
          ),
        )
      ? "empty"
      : "cancelled";
};
