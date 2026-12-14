import { Result } from "@praha/byethrow";
import { geminiConversationId } from "../chat/gemini-question.ts";
import { type RunAppleScript, runAppleScript } from "./pwa-window.ts";

export const canFocusChromeTab = (platform = process.platform) =>
  platform === "darwin";

export type ChromeTabSummary = {
  id: number;
  url: string;
};

/** Chrome で開いている全タブの ID と URL の一覧を取得する（URL 照合は TypeScript 側で行う。#791）。 */
export const listChromeTabs = async (
  platform = process.platform,
  run: RunAppleScript = runAppleScript,
) => {
  if (!canFocusChromeTab(platform))
    return Result.succeed([] as ChromeTabSummary[]);
  const result =
    await run(`if application "Google Chrome" is not running then return ""
set output to ""
set sep to character id 9
set nl to character id 10
tell application "Google Chrome"
  repeat with w in windows
    repeat with t in tabs of w
      set output to output & (id of t as text) & sep & (URL of t as text) & nl
    end repeat
  end repeat
end tell
return output`);
  if (Result.isFailure(result)) return result;
  const tabs: ChromeTabSummary[] = [];
  for (const line of result.value.split(/\r?\n/)) {
    const sep = line.indexOf("\t");
    if (sep <= 0) continue;
    const rawId = line.slice(0, sep).trim();
    const url = line.slice(sep + 1).trim();
    if (!/^\d+$/.test(rawId) || url === "") continue;
    const id = Number(rawId);
    if (Number.isSafeInteger(id) && id > 0) tabs.push({ id, url });
  }
  return Result.succeed(tabs);
};

export const focusChromeTab = async (
  tabId: number,
  platform = process.platform,
  run: RunAppleScript = runAppleScript,
) => {
  if (!canFocusChromeTab(platform))
    return Result.succeed("unsupported" as const);
  // タブの位置はウィンドウごとに 1 から始まる。URL はスクリプトに渡さない。
  const result =
    await run(`if application "Google Chrome" is not running then return "missing"
tell application "Google Chrome"
  repeat with w in windows
    set tabIds to get id of every tab of w
    repeat with i from 1 to count of tabIds
      if ((item i of tabIds) as text) is "${tabId}" then
        activate
        set active tab index of w to i
        if minimized of w then set minimized of w to false
        set index of w to 1
        return "focused"
      end if
    end repeat
  end repeat
end tell
return "missing"`);
  if (Result.isFailure(result)) return result;
  return Result.succeed(
    result.value.trim() === "focused"
      ? ("focused" as const)
      : ("missing" as const),
  );
};

/** 同じ Gemini の会話を開いている Chrome のタブを探して前面に出す（#791）。 */
export const focusGeminiConversationTab = async (
  url: string,
  platform = process.platform,
  run: RunAppleScript = runAppleScript,
) => {
  if (!canFocusChromeTab(platform))
    return Result.succeed("unsupported" as const);
  const targetId = geminiConversationId(url);
  if (targetId === null) return Result.succeed("missing" as const);
  const listed = await listChromeTabs(platform, run);
  if (Result.isFailure(listed)) return listed;
  const matched = listed.value.find(
    (tab) => geminiConversationId(tab.url) === targetId,
  );
  if (matched === undefined) return Result.succeed("missing" as const);
  return focusChromeTab(matched.id, platform, run);
};

export const openChromeTab = async (
  url: string,
  platform = process.platform,
  run: RunAppleScript = runAppleScript,
) => {
  const target = URL.parse(url);
  if (
    !canFocusChromeTab(platform) ||
    !target ||
    !["http:", "https:"].includes(target.protocol)
  )
    return null;
  const result = await run(
    `on run argv
  set targetUrl to item 1 of argv
  tell application "Google Chrome"
    if (count of windows) is 0 then
      set w to make new window
      set t to active tab of w
      set URL of t to targetUrl
    else
      set w to front window
      tell w
        set t to make new tab with properties {URL:targetUrl}
        set active tab index to count of tabs
      end tell
    end if
    if minimized of w then set minimized of w to false
    activate
    return id of t as text
  end tell
end run`,
    target.href,
  );
  if (Result.isFailure(result)) return null;
  const id = Number(result.value.trim());
  return Number.isSafeInteger(id) && id > 0 && /^\d+$/.test(result.value.trim())
    ? id
    : null;
};
