import { isSenderPart } from "./message-sender.ts";

/** 予約の本文だけを差し込める。添付などがあれば予約のまま送る。 */
export const steeringTextOf = (
  parts: readonly unknown[],
): string | undefined => {
  const texts: string[] = [];
  for (const part of parts) {
    if (isSenderPart(part)) continue;
    if (
      typeof part !== "object" ||
      part === null ||
      !("type" in part) ||
      part.type !== "text" ||
      !("text" in part) ||
      typeof part.text !== "string"
    ) {
      return undefined;
    }
    texts.push(part.text);
  }
  const text = texts.join("\n\n").trim();
  return text === "" || text.startsWith("/") ? undefined : text;
};
