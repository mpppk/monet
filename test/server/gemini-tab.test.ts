import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  GEMINI_HOME,
  geminiMessage,
  geminiQuestionOf,
  isGeminiConversation,
} from "../../src/chat/gemini-question.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { openGeminiTab, trackGeminiTab } from "../../src/server/gemini-tab.ts";

const unwrap = <T>(result: Result.Result<T, unknown>) => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
test("Gemini の会話 URL だけを保存できる", () => {
  expect(isGeminiConversation(`${GEMINI_HOME}/ab-12`)).toBe(true);
  for (const url of [
    GEMINI_HOME,
    "https://gemini.google.com.evil.test/app/a",
    "javascript:alert(1)",
    "https://gemini.google.com/app/../",
    "http://gemini.google.com/app/a",
  ])
    expect(isGeminiConversation(url)).toBe(false);
});
test("Chrome を使えないときは手動で開く", async () => {
  expect(await openGeminiTab("linux")).toBeNull();
  expect(
    await openGeminiTab("darwin", async () => Result.succeed("invalid")),
  ).toBeNull();
});
test("作成したタブだけを追い、手入力した URL を上書きしない", async () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const chat = unwrap(chats.createChat({ cwd: "/work" }));
  for (const manual of [false, true]) {
    const id = crypto.randomUUID();
    const data = { question: "質問", content: "全文", openedAt: Date.now() };
    unwrap(
      chats.saveMessage(
        chat.id,
        geminiMessage(
          id,
          manual
            ? { ...data, url: "https://gemini.google.com/app/manual" }
            : data,
        ),
      ),
    );
    const key = await openGeminiTab("darwin", async () => Result.succeed("42"));
    const urls = [GEMINI_HOME, "https://gemini.google.com/app/auto?foo=1"];
    await trackGeminiTab(
      key ?? "",
      chats,
      chat.id,
      id,
      async (script) => {
        expect(script).toContain('"42"');
        expect(script).not.toContain("質問");
        return Result.succeed(urls.shift() ?? "");
      },
      1,
    );
    expect(urls).toHaveLength(0);
    const row = unwrap(chats.getChat(chat.id)).messages.at(-1);
    expect(row && geminiQuestionOf(row)?.url).toBe(
      manual
        ? "https://gemini.google.com/app/manual"
        : "https://gemini.google.com/app/auto",
    );
  }
});
