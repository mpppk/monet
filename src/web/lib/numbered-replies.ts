// 区切りの後の「番号は」を宛先として読み、本文中の読点は保つ。解釈できないときは全体を確認に戻す。
export function numberedReplies(value: string) {
  const raw = value.trim();
  const text = raw.replace(/[０-９]/g, (c) =>
    String.fromCharCode(c.charCodeAt(0) - 65248),
  );
  const matches = [
    ...text.matchAll(/(?:^|[、,，。\n])\s*#?(\d+)\s*(?:は|[:：](?!\d))\s*/g),
  ];
  if (matches[0]?.index !== 0) return;
  const result = new Map<number, string>();
  for (const [index, m] of matches.entries()) {
    const n = Number(m[1]);
    const answer = raw
      .slice(m.index + m[0].length, matches[index + 1]?.index)
      .trim();
    if (
      !n ||
      !Number.isSafeInteger(n) ||
      !answer ||
      result.has(n) ||
      /(?:^|[、,，。\s])#?\d+\s*(?:は|番|[:：](?!\d))/.test(
        text.slice(m.index + m[0].length, matches[index + 1]?.index),
      )
    )
      return;
    result.set(n, answer);
  }
  return result;
}
