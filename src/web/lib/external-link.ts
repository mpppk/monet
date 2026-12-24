import type { MouseEvent } from "react";
import { chromeLinkUrl, isLoopbackHost } from "../../chrome-link.ts";
import type { ApiClient } from "./orpc.ts";

export const isPlainClick = (event: MouseEvent) =>
  !event.defaultPrevented &&
  event.button === 0 &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.altKey &&
  !event.shiftKey;

const pending = new Set<string>();

/** ポップアウトには別の Window があるので、親と同じ instanceof 判定は使わない。 */
export const focusExternalLink = async (
  event: MouseEvent,
  chrome: ApiClient["chrome"] | undefined,
  refresh?: () => Promise<void>,
) => {
  if (!chrome || !isPlainClick(event) || !isLoopbackHost(location.hostname))
    return;
  const anchor = (event.target as Element).closest?.<HTMLAnchorElement>(
    "a[href]",
  );
  if (
    !anchor ||
    anchor.hasAttribute("download") ||
    anchor.hasAttribute("data-native-open") ||
    (anchor.target && anchor.target !== "_blank")
  )
    return;
  const url = chromeLinkUrl(anchor.href);
  const view = anchor.ownerDocument.defaultView;
  if (!url || !view || url.origin === location.origin) return;
  event.preventDefault();
  const href = url.href;
  if (pending.has(href) || event.detail > 1) return;
  pending.add(href);
  try {
    const focused = await chrome
      .focusUrl({ url: href }, { signal: AbortSignal.timeout(4000) })
      .catch(() => false);
    if (focused || view.closed) return;
    // 一致したときは仮タブも作らない。ポップアップ拒否時には元の画面で開く。
    const tab = view.open("", "_blank");
    if (tab) tab.opener = null;
    // 通常リンクの noreferrer をフォールバックでも維持する。
    const link = (tab ?? view).document.createElement("a");
    link.href = href;
    link.rel = "noreferrer";
    link.target = "_self";
    link.click();
    void refresh?.();
  } finally {
    pending.delete(href);
  }
};
