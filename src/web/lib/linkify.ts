/** 本文の一部。文字列か、リンクにする URL（#399）。 */
export type LinkifiedPart = string | { url: string };

/** Cosense のページ名には日本語を含められる。その他の URL は直後の日本語を本文に残す。 */
const URL_CANDIDATE =
  /https?:\/\/(?:(?:www\.)?(?:cosen\.se|scrapbox\.io)(?::\d+)?\/[^\s/<>"'`、。！？〈〉《》「」『』【】（）]+\/[^\s<>"'`、。！？〈〉《》「」『』【】（）]+|[^\s<>"'`　-ヿ㐀-鿿＀-￯]+)/gi;

/** URL の末尾に付いていても、URL に含めない句読点。 */
const TRAILING_PUNCTUATION = /[.,;:!?]$/;

const PAIRS: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

const count = (text: string, char: string) => text.split(char).length - 1;

/**
 * URL の候補から、直後の句読点と、URL の中で対になっていない閉じ括弧を外す。
 * （例: 「(https://example.com/a)」の「)」、「https://example.com/a.」の「.」）
 */
const trimUrl = (candidate: string): string => {
  let url = candidate;
  for (;;) {
    const last = url.at(-1) ?? "";
    if (TRAILING_PUNCTUATION.test(last)) {
      url = url.slice(0, -1);
      continue;
    }
    const open = PAIRS[last];
    if (open !== undefined && count(url, last) > count(url, open)) {
      url = url.slice(0, -1);
      continue;
    }
    return url;
  }
};

/**
 * 本文の `http://`・`https://` の URL を、リンクにする部分に分ける（#399）。
 * 改行などの本文はそのまま残す。URL として短すぎるもの（`https://` だけなど）はリンクにしない。
 */
export const linkify = (text: string): LinkifiedPart[] => {
  const parts: LinkifiedPart[] = [];
  let last = 0;
  for (const match of text.matchAll(URL_CANDIDATE)) {
    const url = trimUrl(match[0]);
    if (!/^https?:\/\/[^/?#]+/i.test(url)) continue;
    const start = match.index;
    if (start > last) parts.push(text.slice(last, start));
    parts.push({ url });
    last = start + url.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
};
