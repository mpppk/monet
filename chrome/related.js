import { launch } from "./source.js";
export async function related(url) {
  const saved = await chrome.storage.session.get("launchUrl");
  const value = launch(saved.launchUrl);
  if (!value) return null;
  const server = new URL(value);
  if (
    !url ||
    !/^https?:\/\//.test(url) ||
    new URL(url).origin === server.origin
  )
    return [];
  const response = await fetch(server.origin + "/chrome/related", {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    headers: { authorization: "Bearer " + server.hash.slice(7) },
    body: url,
  });
  return response.ok ? response.json() : null;
}
