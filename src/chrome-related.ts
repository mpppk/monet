import { chromeLinkUrl } from "./chrome-link.ts";
export const extensionOrigin =
  "chrome-extension://hgkapcnibfkhbagjhfdlepoogpgkngdj";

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
