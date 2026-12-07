import * as z from "zod";

const httpUrl = z
  .string()
  .trim()
  .refine(
    (value) => /^https?:\/\//i.test(value) && URL.canParse(value),
    "http または https の URL を入力してください。",
  )
  .transform((value) => new URL(value).href);

export const relatedLinkPatterns = z
  .array(httpUrl)
  .transform((patterns) => [...new Set(patterns)]);

/** 「*」は 0 文字以上の任意の文字列。最初と最後の部分は URL の端に合わせる。 */
const compilePattern = (pattern: string) => {
  const parts = pattern.split("*");
  const first = parts.shift() ?? "";
  const last = parts.pop();
  const includeFragment = pattern.includes("#");
  return (url: string) => {
    const target = includeFragment ? url : (url.split("#", 1)[0] ?? "");
    if (last === undefined) return target === first;
    if (!target.startsWith(first) || !target.endsWith(last)) return false;

    let offset = first.length;
    const end = target.length - last.length;
    for (const part of parts) {
      const index = target.indexOf(part, offset);
      if (index === -1) return false;
      offset = index + part.length;
    }
    return offset <= end;
  };
};

export const createRelatedLinkMatcher = (patterns: readonly string[]) => {
  const checks = patterns.map(compilePattern);
  return (value: string): boolean => {
    if (checks.length === 0 || !URL.canParse(value)) return false;
    const url = new URL(value).href;
    return checks.some((check) => check(url));
  };
};
