import { Result } from "@praha/byethrow";
import { ErrorFactory } from "@praha/error-factory";
import { MAX_IMAGES_PER_MESSAGE } from "./attachments.ts";
import {
  isSenderPart,
  isSentByUser,
  type MessageSender,
  senderOf,
  withSender,
} from "./message-sender.ts";

/** 予約をマージできないとき（#444）。detail に理由を書く。 */
export class QueueMergeError extends ErrorFactory({
  name: "QueueMergeError",
  message: (fields) => fields.detail,
  fields: ErrorFactory.fields<{ detail: string }>(),
}) {}

type Part = { type?: unknown; text?: unknown };

const isText = (part: unknown): part is { type: "text"; text: string } =>
  typeof part === "object" &&
  part !== null &&
  (part as Part).type === "text" &&
  typeof (part as Part).text === "string";

/** 利用者が書いた部分だけを記録した予約が混ざれば、まとめたあとも区別を残す（#1254）。 */
const mergedUser = (
  partsList: readonly (readonly unknown[])[],
): MessageSender => {
  const wordsOf = (parts: readonly unknown[]) => {
    const sender = senderOf(parts);
    return sender?.by === "user" ? sender.words : undefined;
  };
  return partsList.some((parts) => wordsOf(parts) !== undefined)
    ? {
        by: "user",
        words: partsList.flatMap(
          (parts) =>
            wordsOf(parts) ?? parts.filter(isText).map((part) => part.text),
        ),
      }
    : { by: "user" };
};

/**
 * 予約の中身（パート）を、送る順に 1 つにまとめる（#444）。
 * 本文は空行を挟んでつなぎ、画像・引用などテキスト以外のパートはすべて順に引き継ぐ。
 */
export const mergeQueuedParts = (
  partsList: readonly (readonly unknown[])[],
): Result.Result<unknown[], QueueMergeError> => {
  const others = partsList.flatMap((parts) =>
    parts.filter((part) => !isText(part) && !isSenderPart(part)),
  );
  const images = others.filter(
    (part) => (part as Part | null)?.type === "file",
  ).length;
  if (images > MAX_IMAGES_PER_MESSAGE) {
    return Result.fail(
      new QueueMergeError({
        detail: `マージすると画像が ${images} 枚になります。画像は 1 つの発話に ${MAX_IMAGES_PER_MESSAGE} 枚まで添付できます。`,
      }),
    );
  }
  const text = partsList
    .map((parts) =>
      parts
        .filter(isText)
        .map((part) => part.text)
        .join("\n\n")
        .trim(),
    )
    .filter((chunk) => chunk !== "")
    .join("\n\n");
  // 1 件でも利用者以外が送ったものが混ざれば、利用者が送ったものとはみなさない（#1237）
  const sender = partsList.every(isSentByUser)
    ? mergedUser(partsList)
    : partsList.map(senderOf).find((item) => item?.by === "cos");
  return Result.succeed(
    withSender<unknown>(
      [...others, ...(text === "" ? [] : [{ type: "text", text }])],
      sender,
    ),
  );
};
