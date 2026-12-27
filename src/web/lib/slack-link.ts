/** チャンネルとメッセージだけを変換し、未知のリンクは Web に任せる。 */
export const slackAppLink = (url: URL): string | undefined => {
  if (
    url.protocol !== "https:" ||
    url.port ||
    url.username ||
    url.password ||
    url.hash ||
    !url.hostname.endsWith(".slack.com")
  )
    return;

  if (url.hostname === "app.slack.com") {
    const client = /^\/client\/(T[A-Z0-9]+)\/([CDG][A-Z0-9]+)\/?$/.exec(
      url.pathname,
    );
    if (client && !url.search)
      return `slack://channel?team=${client[1]}&id=${client[2]}`;
  }

  // パーマリンクのサブドメインはチーム ID ではない。
  const archive =
    /^\/archives\/([CDG][A-Z0-9]+)(?:\/p(\d{10})(\d{6}))?\/?$/.exec(
      url.pathname,
    );
  if (!archive?.[1]) return;
  const params = new URLSearchParams({ id: archive[1] });
  if (archive[2]) params.set("message", `${archive[2]}.${archive[3]}`);
  const thread = url.searchParams.get("thread_ts");
  if (thread !== null) {
    if (!archive[2] || !/^\d{10}\.\d{6}$/.test(thread)) return;
    params.set("thread_ts", thread);
  }
  return `slack://channel?${params}`;
};
