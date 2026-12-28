/**
 * 質問の送信元（#1237）。role が user の発話には、利用者が画面から送ったもののほかに、ルーティンや
 * 別の会話の AI が送ったものもある。どれかを、発話・予約の parts に付けた印で区別する。
 *
 * 「利用者が画面から送った」は、画面からの送信を受ける処理だけが付ける。印の無い発話は利用者のものとみなさない
 * （送る経路が増えても、付け忘れで権限が広がらないように）。今は、この区別を使う CoS の会話にだけ付けている。
 * サーバと Web UI の両方で使うので、ほかに依存しない。
 */
export const SENDER_PART = "data-sender";

export type MessageSender =
  /** 利用者が画面から送った。 */
  | {
      by: "user";
      /** 本文に利用者以外が書いた文も入るとき、利用者が書いた部分（#1254）。無ければ本文の全部。 */
      words?: string[];
    }
  /** 環境の CoS の会話（chatId）の AI が送った。 */
  | { by: "cos"; chatId: string };

type Part = { type?: unknown; data?: unknown };

export const isSenderPart = (part: unknown): boolean =>
  typeof part === "object" &&
  part !== null &&
  (part as Part).type === SENDER_PART;

const read = (part: unknown): MessageSender | undefined => {
  const data = (part as Part).data as
    | { by?: unknown; chatId?: unknown; words?: unknown }
    | null
    | undefined;
  if (data?.by === "user")
    return data.words === undefined
      ? { by: "user" }
      : {
          by: "user",
          words: Array.isArray(data.words)
            ? data.words.filter((word) => typeof word === "string")
            : [],
        };
  return data?.by === "cos" && typeof data.chatId === "string"
    ? { by: "cos", chatId: data.chatId }
    : undefined;
};

/** 送信元の印。印が無い・読めない・食い違うときは undefined（誰が送ったか分からない）。 */
export const senderOf = (
  parts: readonly unknown[],
): MessageSender | undefined => {
  const [first, ...rest] = parts.filter(isSenderPart).map(read);
  return rest.every(
    (other) =>
      other?.by === first?.by &&
      (other?.by !== "cos" ||
        (first?.by === "cos" && other.chatId === first.chatId)),
  )
    ? first
    : undefined;
};

/** 送信元の印を付け替える。undefined なら外す。 */
export const withSender = <P>(
  parts: readonly P[],
  sender: MessageSender | undefined,
): P[] => [
  ...(sender === undefined
    ? []
    : [{ type: SENDER_PART, data: sender } as unknown as P]),
  ...parts.filter((part) => !isSenderPart(part)),
];

/** 利用者が画面から送った発話か。 */
export const isSentByUser = (parts: readonly unknown[]): boolean =>
  senderOf(parts)?.by === "user";

/** 受け取った AI に、利用者が直接書いた発話ではないことを伝える文。 */
export const senderNotice = (
  sender: MessageSender | undefined,
): string | undefined =>
  sender?.by === "cos"
    ? "（次のメッセージは、この環境の CoS が利用者とのやり取りを受けて送ったものです。）"
    : undefined;
