import { Result } from "@praha/byethrow";
import { chromeLinkUrl } from "../chrome-link.ts";
import {
  type ChromeTabSummary,
  focusChromeTab,
  listChromeTabs,
} from "./chrome-focus.ts";
import type { RunAppleScript } from "./pwa-window.ts";

const pageKey = (url: URL) =>
  url.origin + url.pathname.replace(/\/$/, "") + url.search;

const indexTabs = (tabs: ChromeTabSummary[]) => {
  const exact = new Map<string, number>();
  const section = new Map<string, number>();
  const page = new Map<string, number>();
  for (const tab of tabs) {
    const url = chromeLinkUrl(tab.url);
    if (!url) continue;
    const key = pageKey(url);
    if (!exact.has(url.href)) exact.set(url.href, tab.id);
    if (!section.has(key + url.hash)) section.set(key + url.hash, tab.id);
    if (!page.has(key)) page.set(key, tab.id);
  }
  return (url: URL) => {
    const key = pageKey(url);
    // 位置指定のないリンクだけは、別の見出しを表示中のタブも再利用できる（#812）。
    return (
      exact.get(url.href) ??
      section.get(key + url.hash) ??
      (url.hash ? undefined : page.get(key))
    );
  };
};

export const matchOpenTabs = async (
  urls: string[],
  platform = process.platform,
  run?: RunAppleScript,
) => {
  const tabs = await listChromeTabs(platform, run);
  if (Result.isFailure(tabs)) return [];
  const index = indexTabs(tabs.value);
  return urls.filter((url) => {
    const target = chromeLinkUrl(url);
    return target !== null && index(target) !== undefined;
  });
};

export const focusUrl = async (
  url: string,
  platform = process.platform,
  run?: RunAppleScript,
) => {
  const target = chromeLinkUrl(url);
  if (!target) return false;
  const tabs = await listChromeTabs(platform, run);
  if (Result.isFailure(tabs)) return false;
  const id = indexTabs(tabs.value)(target);
  if (id === undefined) return false;
  const result = await focusChromeTab(id, platform, run);
  return Result.isSuccess(result) && result.value === "focused";
};
