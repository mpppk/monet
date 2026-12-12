import { Result } from "@praha/byethrow";
import { type RunAppleScript, runAppleScript } from "./pwa-window.ts";

export const canFocusChromeTab = (platform = process.platform) =>
  platform === "darwin";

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
