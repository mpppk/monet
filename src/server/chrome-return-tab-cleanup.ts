import { Result } from "@praha/byethrow";
import type { WatchedChromeReturnTab } from "../chat/chrome-return-tab.ts";
import { type RunAppleScript, runAppleScript } from "./pwa-window.ts";

/** 作業用タブがすべて閉じていれば、ID と URL が一致する戻るタブを閉じる。 */
export const cleanupChromeReturnTabs = async (
  watched: readonly WatchedChromeReturnTab[],
  run: RunAppleScript = runAppleScript,
): Promise<ReadonlySet<number> | undefined> => {
  const entries = watched
    .filter(({ workTabIds }) => workTabIds.length > 0)
    .map(
      ({ returnTab, workTabIds }) =>
        `{"${returnTab.tabId}", {${workTabIds.map((id) => `"${id}"`).join(", ")}}, ${JSON.stringify(returnTab.url)}}`,
    );
  if (entries.length === 0) return new Set();

  const result = await run(`
set watchedTabs to {${entries.join(", ")}}
set finished to ""
if application "Google Chrome" is not running then return "NOT_RUNNING"
tell application "Google Chrome"
  set openIds to {}
  repeat with chromeWindow in windows
    set windowTabIds to get id of every tab of chromeWindow
    repeat with chromeTabId in windowTabIds
      set end of openIds to (contents of chromeTabId) as text
    end repeat
  end repeat

  repeat with watchedTab in watchedTabs
    set returnId to item 1 of watchedTab
    set workIds to item 2 of watchedTab
    set returnURL to item 3 of watchedTab
    set workTabIsOpen to false
    repeat with workId in workIds
      if (contents of workId) is in openIds then set workTabIsOpen to true
    end repeat
    if returnId is not in openIds then
      set finished to finished & returnId & linefeed
    else if not workTabIsOpen then
      set foundReturnTab to false
      repeat with chromeWindow in windows
        repeat with chromeTab in tabs of chromeWindow
          if ((id of chromeTab) as text) is returnId then
            considering case
              if (URL of chromeTab) is returnURL then close chromeTab
            end considering
            set foundReturnTab to true
            exit repeat
          end if
        end repeat
        if foundReturnTab then exit repeat
      end repeat
      set finished to finished & returnId & linefeed
    end if
  end repeat
end tell
return finished`);
  if (Result.isFailure(result)) return undefined;
  if (result.value.trim() === "NOT_RUNNING") {
    return new Set(watched.map(({ returnTab }) => returnTab.tabId));
  }
  return new Set(result.value.match(/^\d+$/gm)?.map(Number));
};
