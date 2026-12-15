import { Result } from "@praha/byethrow";
import {
  type ChromeTabSummary,
  focusChromeTab,
  listChromeTabs,
} from "./chrome-focus.ts";
import type { RunAppleScript } from "./pwa-window.ts";

const pageKey = (value: string) => {
  const url = URL.parse(value);
  if (!url || !["http:", "https:"].includes(url.protocol)) return null;
  return url.origin + url.pathname.replace(/\/$/, "") + url.search;
};

const indexTabs = (tabs: ChromeTabSummary[]) => {
  const index = new Map<string, number>();
  for (const tab of tabs) {
    const key = pageKey(tab.url);
    if (key !== null && !index.has(key)) index.set(key, tab.id);
  }
  return index;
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
    const key = pageKey(url);
    return key !== null && index.has(key);
  });
};

export const focusUrl = async (
  url: string,
  platform = process.platform,
  run?: RunAppleScript,
) => {
  const key = pageKey(url);
  if (key === null) return false;
  const tabs = await listChromeTabs(platform, run);
  if (Result.isFailure(tabs)) return false;
  const id = indexTabs(tabs.value).get(key);
  if (id === undefined) return false;
  const result = await focusChromeTab(id, platform, run);
  return Result.isSuccess(result) && result.value === "focused";
};
