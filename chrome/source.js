export function launch(value) {
  if (!URL.canParse(value)) return;
  const url = new URL(value);
  const token = new URLSearchParams(url.hash.slice(1)).get("token");
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1"].includes(url.hostname) ||
    url.username ||
    url.password ||
    !url.port ||
    !token ||
    !/^[-_a-zA-Z0-9]{43}$/.test(token)
  )
    return;
  return url.origin + "/#token=" + token;
}
export function citation({ title, url, text }) {
  return [
    "出典: " + title.replace(/[\r\n]+/g, " "),
    url,
    ...(text ? text.split(/\r?\n/).map((line) => "> " + line) : []),
  ].join("\n");
}
