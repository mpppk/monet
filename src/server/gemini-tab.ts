import { Result } from "@praha/byethrow";
import { isGeminiConversation } from "../chat/gemini-question.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import { type RunAppleScript, runAppleScript } from "./pwa-window.ts";

// ブラウザにタブ ID を渡さず、この操作で作ったタブだけを追う。
const tabs = new Map<string, string>();
const trackingMessages = new Set<string>();

/** 削除された Gemini 質問項目のタブ監視を止める（#788）。 */
export const stopTrackingGeminiMessage = (messageId: string) => {
  trackingMessages.delete(messageId);
};

export const openGeminiTab = async (
  platform = process.platform,
  run: RunAppleScript = runAppleScript,
) => {
  if (platform !== "darwin") return null;
  const result = await run(`tell application "Google Chrome"
 activate
 if (count of windows) is 0 then make new window
 tell front window
  set t to make new tab with properties {URL:"https://gemini.google.com/app"}
  set active tab index to count of tabs
  return id of t as text
 end tell
end tell`);
  if (Result.isFailure(result)) return null;
  const id = result.value.trim();
  if (!/^\d+$/.test(id)) return null;
  const key = crypto.randomUUID();
  tabs.set(key, id);
  setTimeout(() => tabs.delete(key), 60000).unref();
  return key;
};

export const trackGeminiTab = async (
  key: string,
  chats: ChatRepository,
  chatId: string,
  messageId: string,
  run: RunAppleScript = runAppleScript,
  delay = 2000,
) => {
  const id = tabs.get(key);
  if (!id) return;
  tabs.delete(key);
  trackingMessages.add(messageId);
  try {
    const end = Date.now() + 120000;
    while (Date.now() < end && trackingMessages.has(messageId)) {
      await Bun.sleep(delay);
      if (!trackingMessages.has(messageId)) return;
      const result =
        await run(`if application "Google Chrome" is not running then return ""
tell application "Google Chrome"
 repeat with w in windows
  repeat with t in tabs of w
   if (id of t as text) is "${id}" then return URL of t
  end repeat
 end repeat
end tell
return ""`);
      if (
        !trackingMessages.has(messageId) ||
        Result.isFailure(result) ||
        !result.value.trim()
      )
        return;
      const url = result.value.trim().split(/[?#]/)[0] ?? "";
      if (!isGeminiConversation(url)) continue;
      chats.updateGeminiMessageUrl(chatId, messageId, url, {
        overwrite: false,
      });
      return;
    }
  } finally {
    trackingMessages.delete(messageId);
  }
};
