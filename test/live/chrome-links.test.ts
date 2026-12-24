import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { focusUrl, matchOpenTabs } from "../../src/server/chrome-links.ts";
import { runAppleScript } from "../../src/server/pwa-window.ts";

// macOS で MONET_LIVE_CHROME=1 bun test test/live/chrome-links.test.ts
test.skipIf(
  process.platform !== "darwin" || process.env.MONET_LIVE_CHROME !== "1",
)(
  "最小化した Chrome の検証用ウィンドウを再読み込みせずに復帰する",
  async () => {
    let loads = 0;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        if (new URL(req.url).pathname === "/doc") loads++;
        return new Response("monet tab test");
      },
    });
    const url = `http://127.0.0.1:${server.port}/doc#test`;
    let id: string | undefined;
    try {
      const created = await runAppleScript(
        `on run argv
  set targetURL to item 1 of argv
  tell application "Google Chrome"
    set w to make new window
    set URL of active tab of w to targetURL
    set minimized of w to true
    return id of w as text
  end tell
end run`,
        url,
      );
      if (Result.isFailure(created)) throw created.error;
      id = created.value.trim();
      for (let i = 0; i < 30 && !loads; i++) await Bun.sleep(100);
      expect(loads).toBe(1);
      expect(await matchOpenTabs([url, url + "2"])).toEqual([url]);
      expect(await focusUrl(url)).toBe(true);
      expect(await focusUrl(url)).toBe(true);
      await Bun.sleep(400);
      const front = await runAppleScript(`set sep to character id 9
tell application "Google Chrome"
  set w to front window
  if minimized of w or (count of tabs of w) is not 1 then return "unexpected"
  return (id of w as text) & sep & (URL of active tab of w)
end tell`);
      if (Result.isFailure(front)) throw front.error;
      expect(front.value.trim()).toBe(`${id}\t${url}`);
      expect(loads).toBe(1);
    } finally {
      server.stop(true);
      if (id)
        await runAppleScript(
          `on run argv
  set windowID to item 1 of argv as integer
  set targetURL to item 2 of argv
  tell application "Google Chrome"
    repeat with w in windows
      if id of w is windowID and (count of tabs of w) is 1 and URL of active tab of w is targetURL then
        close w
        exit repeat
      end if
    end repeat
  end tell
end run`,
          id,
          url,
        );
    }
  },
  30000,
);
