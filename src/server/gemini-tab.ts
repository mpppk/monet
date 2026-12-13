import { Result } from "@praha/byethrow";
import {
  geminiMessage,
  geminiQuestionOf,
  isGeminiConversation,
} from "../chat/gemini-question.ts";
import type { ChatRepository } from "../db/chat-repository.ts";
import { type RunAppleScript, runAppleScript } from "./pwa-window.ts";

// ブラウザにタブ ID を渡さず、この操作で作ったタブだけを追う。
const tabs = new Map<string, string>();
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
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    await Bun.sleep(delay);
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
    if (Result.isFailure(result) || !result.value.trim()) return;
    const url = result.value.trim().split(/[?#]/)[0] ?? "";
    if (!isGeminiConversation(url)) continue;
    const found = chats.getChat(chatId);
    if (Result.isFailure(found)) return;
    const row = found.value.messages.find((m) => m.id === messageId);
    const data = row && geminiQuestionOf(row);
    if (data && !data.url)
      chats.saveMessage(chatId, geminiMessage(messageId, { ...data, url }));
    return;
  }
};
