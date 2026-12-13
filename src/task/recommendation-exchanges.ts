/** UIMessage の parts から本文（text パーツ）だけを取り出す。 */
export const textOfParts = (parts: unknown[]): string =>
  parts
    .flatMap((part) =>
      typeof part === "object" &&
      part !== null &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? [(part as { text: string }).text]
        : [],
    )
    .join("\n")
    .trim();

const MAX_ANSWER = 20_000;
const MAX_OTHER = 800;
const MAX_TOTAL = 30_000;

export const OMISSION_RULE =
  "- （monet が省略: 残り N 文字）は入力時に monet が本文の中間を省略した印です。回答が途中で切れた意味ではありません。省略を理由に続きを出す作業を提案しないでください。";

const shorten = (value: string, limit: number) => {
  const chars = Array.from(value);
  if (chars.length <= limit) return value;
  // 省略数の桁が増えた場合も、印を含めて上限内に収める。
  const omission = (kept: number) =>
    `（monet が省略: 残り ${chars.length - kept} 文字）`;
  let kept = limit;
  while (kept + omission(kept).length > limit) {
    kept = limit - omission(kept).length;
  }
  const marker = omission(kept);
  const head = Math.floor(kept / 3);
  return (
    chars.slice(0, head).join("") + marker + chars.slice(head - kept).join("")
  );
};

/** 入力は新しい順。タスク全体でも最新の本文付き回答1件を優先し、古い順に戻す。 */
export const selectExchanges = <
  T extends { role: "user" | "assistant"; text: string },
>(
  items: readonly T[],
  count: number,
): T[] => {
  const latest = items.findIndex((item) => item.role === "assistant");
  const answer = items[latest];
  const full = answer ? shorten(answer.text, MAX_ANSWER) : "";
  let remaining = MAX_TOTAL - Array.from(full).length;
  const selected: T[] = [];
  for (const [index, item] of items.entries()) {
    if (index === latest) continue;
    if (selected.length >= count - (answer ? 1 : 0)) break;
    const text = shorten(item.text, MAX_OTHER);
    remaining -= Array.from(text).length;
    if (remaining < 0) break;
    selected.push({ ...item, text });
  }
  if (answer) selected.splice(latest, 0, { ...answer, text: full });
  return selected.reverse();
};
