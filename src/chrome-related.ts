import { chromeLinkUrl } from "./chrome-link.ts";
import store from "./chrome-store.json";
export const developmentOrigin =
  "chrome-extension://hgkapcnibfkhbagjhfdlepoogpgkngdj";

// ストア発行の ID は登録後にレビューを経て追加する。任意の拡張は許可しない。
export function isMonetExtension(origin: string | null | undefined) {
  return (
    origin === developmentOrigin ||
    (/^[a-p]{32}$/.test(store.itemId) &&
      origin === `chrome-extension://${store.itemId}`)
  );
}

export function pageKey(url: URL) {
  return url.origin + url.pathname.replace(/\/$/, "") + url.search;
}
export function matchesPage(target: URL, value: string) {
  const url = chromeLinkUrl(value);
  return (
    !!url &&
    pageKey(target) === pageKey(url) &&
    (!target.hash || target.hash === url.hash)
  );
}
export function mentionsPage(target: URL, body: string) {
  for (const [url] of body.matchAll(
    /https?:\/\/[^\s<>"'`[\]「」『』、。]+/gi,
  )) {
    if (
      matchesPage(target, url) ||
      matchesPage(target, url.replace(/[).,;:!?]+$/, ""))
    )
      return true;
  }
  return false;
}
export type RelatedHit = {
  kind: "task" | "chat" | "wiki";
  id: string;
  label: string;
  messageId?: string;
  taskId?: string;
  environment?: boolean;
};
