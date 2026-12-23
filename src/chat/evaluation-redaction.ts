import type { z } from "zod";

export type EvaluationJson = z.infer<ReturnType<typeof z.json>>;

// 保存時の伏せ字とZIPの検査で同じ形式を使う。メール・電話・URLのホスト・固有名詞は対象外。
const credentialPattern = () =>
  /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY-----|$)|\b(?:sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|github_pat_[\w]{20,}|xox[baprs]-[\w-]{16,}|(?:AKIA|ASIA)[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]+\.[\w-]+)|(?<=\b[Bb][Ee][Aa][Rr][Ee][Rr][ \t]+)[A-Za-z0-9._~-]{16,}/gu;

const stringsOf = (value: unknown): string[] => {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(stringsOf);
  if (value !== null && typeof value === "object")
    return Object.entries(value).flatMap(([key, item]) => [
      key,
      ...stringsOf(item),
    ]);
  return [];
};

export const hasEvaluationCredentials = (value: unknown) =>
  stringsOf(value).some((text) => credentialPattern().test(text));

/** 同じ認証情報は同じ伏せ字へ置き換え、ツール入力の照合を維持する。元の値や一覧を返さない。 */
export const redactEvaluationCredentials = <T>(value: T) => {
  const strings = stringsOf(value);
  const source = strings.join("\n");
  const matches = new Map<string, string>();
  let count = 0;
  let next = 1;
  for (const text of strings) {
    for (const match of text.match(credentialPattern()) ?? []) {
      if (matches.has(match)) continue;
      let placeholder = `[認証情報-${next++}]`;
      while (source.includes(placeholder)) placeholder = `[認証情報-${next++}]`;
      matches.set(match, placeholder);
    }
  }
  if (!matches.size) return { content: value, redactedCount: 0 };
  // Bearer などの前後の形式を手掛かりに見つけた値も、別項目に単独で現れた場合は伏せる。
  const pattern = new RegExp(
    [...matches.keys()]
      .sort((a, b) => b.length - a.length)
      .map((text) => RegExp.escape(text))
      .join("|"),
    "gu",
  );
  const redact = (text: string) =>
    text.replace(pattern, (match) => {
      count++;
      return matches.get(match) ?? match;
    });
  const visit = (item: unknown): unknown => {
    if (typeof item === "string") return redact(item);
    if (Array.isArray(item)) return item.map(visit);
    if (item === null || typeof item !== "object") return item;
    return Object.fromEntries(
      Object.entries(item).map(([key, child]) => [redact(key), visit(child)]),
    );
  };
  return { content: visit(value) as T, redactedCount: count };
};
