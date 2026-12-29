/**
 * スレッドの会話のプレビュー（#383）。「既存のスレッドを追加」で、スレッド名だけでは何の会話か
 * 分からないとき（最初の質問に貼った URL がそのままスレッド名になったときなど）に出す。
 */
import { codexDirectivesToText, isCodexAnswer } from "./codex-directives.ts";

/** 本文の中の URL。URL だけの質問は、質問の抜粋として飛ばす。 */
const URL_PATTERN = /https?:\/\/\S+/g;

/** 質問・回答の抜粋の長さの上限（文字）。 */
export const PREVIEW_QUESTION_LENGTH = 160;
export const PREVIEW_ANSWER_LENGTH = 240;

export type ThreadPreview = {
  /**
   * 省略前のスレッド名。最初の質問から付けたタイトルは長いと「…」で切られるので、
   * そのときは最初の質問の本文（空白をまとめたもの）を返す。それ以外はタイトルのまま。
   */
  fullTitle: string;
  /** URL 以外の本文がある、最初の質問の抜粋。無ければ null。 */
  question: string | null;
  /** 最近の回答。保存済みの要約があれば要約、無ければ本文の抜粋。無ければ null。 */
  answer: { text: string; kind: "summary" | "excerpt" } | null;
};

type PreviewMessage = {
  role: string;
  parts: readonly unknown[];
  metadata?: unknown;
};

const textOf = (parts: readonly unknown[]): string =>
  parts
    .map((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .filter((text) => text.trim() !== "")
    .join("\n");

/** 空白をまとめて 1 行にし、長ければ末尾を「…」で切る。 */
export const excerptOf = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
};

const summaryOf = (metadata: unknown): string | undefined => {
  const summary =
    typeof metadata === "object" && metadata !== null
      ? (metadata as { summary?: unknown }).summary
      : undefined;
  return typeof summary === "string" && summary.trim() !== ""
    ? summary
    : undefined;
};

/** タイトルが最初の質問から付けて「…」で切ったものなら、切る前の本文を返す。 */
const fullTitleOf = (
  title: string,
  messages: readonly PreviewMessage[],
): string => {
  if (!title.endsWith("…")) return title;
  const first = messages.find((message) => message.role === "user");
  if (first === undefined) return title;
  const text = makeTitleSource(textOf(first.parts));
  return text.startsWith(title.slice(0, -1)) ? text : title;
};

/** タイトルを付けるときと同じく、コードブロックを除いて空白をまとめる（src/chat/title.ts）。 */
const makeTitleSource = (text: string) =>
  text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** 会話のタイトルとメッセージ（古い順）からプレビューを作る。 */
export const threadPreviewOf = (
  title: string,
  messages: readonly PreviewMessage[],
): ThreadPreview => {
  const question = messages.find(
    (message) =>
      message.role === "user" &&
      textOf(message.parts).replace(URL_PATTERN, "").trim() !== "",
  );
  const answer = [...messages]
    .reverse()
    .find(
      (message) =>
        message.role === "assistant" &&
        (summaryOf(message.metadata) !== undefined ||
          textOf(message.parts).trim() !== ""),
    );
  const summary = answer === undefined ? undefined : summaryOf(answer.metadata);
  return {
    fullTitle: fullTitleOf(title, messages),
    question:
      question === undefined
        ? null
        : excerptOf(textOf(question.parts), PREVIEW_QUESTION_LENGTH),
    answer:
      answer === undefined
        ? null
        : summary !== undefined
          ? { text: excerptOf(summary, PREVIEW_ANSWER_LENGTH), kind: "summary" }
          : {
              text: excerptOf(
                isCodexAnswer(answer)
                  ? answer.parts
                      .map((part) => codexDirectivesToText(textOf([part])))
                      .filter((text) => text.trim() !== "")
                      .join("\n")
                  : textOf(answer.parts),
                PREVIEW_ANSWER_LENGTH,
              ),
              kind: "excerpt",
            },
  };
};
