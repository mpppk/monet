/** タイトルの最大の長さ（文字数。サロゲートペアは 1 文字と数える）。 */
export const TITLE_MAX_LENGTH = 40;

/**
 * 最初の発話からスレッドのタイトルを作る。
 * サブスクの利用枠を使わず即座に決まるよう、モデルで要約せず先頭を切り出す（#31）。
 */
export const makeTitle = (text: string): string => {
  const normalized = text
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...normalized];
  if (chars.length === 0) {
    return "新しいスレッド";
  }
  return chars.length > TITLE_MAX_LENGTH
    ? `${chars.slice(0, TITLE_MAX_LENGTH - 1).join("")}…`
    : normalized;
};

/**
 * 文字列が http(s) の URL で始まるかを判定する。
 * `makeTitle` が長い URL の末尾を `…` で切ったタイトルでも判定できるよう、末尾の `…` は除いて検証する。
 */
export const startsWithUrl = (text: string): boolean => {
  const trimmed = text.trimStart();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  const head = (trimmed.split(/\s+/, 1)[0] ?? "").replace(/…$/, "");
  return URL.canParse(head);
};
