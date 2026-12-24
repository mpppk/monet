/** 通常の外部リンクと関連リンクの照合で共用する。 */
export const chromeLinkUrl = (value: string) => {
  const url = URL.parse(value);
  if (
    !url ||
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username ||
    url.password
  )
    return null;
  return url;
};

export const isLoopbackHost = (hostname: string) =>
  ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
