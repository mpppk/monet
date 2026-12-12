/** ワークスペースの別名やスレッドのクエリに左右されないメッセージのキー。 */
export const slackMessageKey = (value: string): string | undefined => {
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || !url.hostname.endsWith(".slack.com"))
    return;
  const match = /^\/archives\/([A-Z0-9]+)\/p(\d{16})\/?$/.exec(url.pathname);
  return match ? `${match[1]}/p${match[2]}` : undefined;
};
