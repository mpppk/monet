import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  GEMINI_HOME,
  geminiMessage,
  geminiQuestionOf,
  isGeminiConversation,
} from "../../src/chat/gemini-question.ts";
import {
  createChatRepository,
  GeminiMessageNotFoundError,
  NotGeminiMessageError,
} from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import {
  openGeminiTab,
  stopTrackingGeminiMessage,
  trackGeminiTab,
} from "../../src/server/gemini-tab.ts";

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

test("削除済みの Gemini 項目はタブ監視の URL 取得後も書き戻されない（#788）", async () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const chat = unwrap(chats.createChat({ cwd: "/work" }));

  // ケース1: ポーリング中に stopTrackingGeminiMessage + DB 削除した場合
  const id1 = crypto.randomUUID();
  unwrap(
    chats.saveMessage(
      chat.id,
      geminiMessage(id1, {
        question: "質問1",
        content: "全文1",
        openedAt: Date.now(),
      }),
    ),
  );
  const key1 = await openGeminiTab("darwin", async () => Result.succeed("101"));
  let polls1 = 0;
  await trackGeminiTab(
    key1 ?? "",
    chats,
    chat.id,
    id1,
    async () => {
      polls1 += 1;
      if (polls1 === 1) {
        stopTrackingGeminiMessage(id1);
        unwrap(chats.deleteGeminiMessage(chat.id, id1));
        return Result.succeed("https://gemini.google.com/app/after-delete-1");
      }
      return Result.succeed("");
    },
    1,
  );
  expect(unwrap(chats.getChat(chat.id)).messages).toHaveLength(0);

  // ケース2: 監視停止を経由せず DB 側だけ先に削除された場合でも updateGeminiMessageUrl は復活させない
  const id2 = crypto.randomUUID();
  unwrap(
    chats.saveMessage(
      chat.id,
      geminiMessage(id2, {
        question: "質問2",
        content: "全文2",
        openedAt: Date.now(),
      }),
    ),
  );
  const key2 = await openGeminiTab("darwin", async () => Result.succeed("102"));
  await trackGeminiTab(
    key2 ?? "",
    chats,
    chat.id,
    id2,
    async () => {
      unwrap(chats.deleteGeminiMessage(chat.id, id2));
      return Result.succeed("https://gemini.google.com/app/after-delete-2");
    },
    1,
  );
  expect(unwrap(chats.getChat(chat.id)).messages).toHaveLength(0);
});

test("deleteGeminiMessage は data-gemini-question だけを削除し seq と inheritedCount を整合させる（#788）", () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const parent = unwrap(chats.createChat({ cwd: "/work" }));

  const u1 = {
    id: "u1",
    role: "user" as const,
    parts: [{ type: "text", text: "最初の質問" }],
  };
  const g1 = geminiMessage("g1", {
    question: "Gemini への質問",
    content: "Gemini への質問",
    openedAt: Date.now(),
  });
  const a1 = {
    id: "a1",
    role: "assistant" as const,
    parts: [{ type: "text", text: "通常の回答" }],
    sdkUuid: "sdk-a1",
  };
  const summary = {
    id: "s1",
    role: "assistant" as const,
    parts: [
      {
        type: "data-branch-summary",
        data: { sourceChatId: "other", summary: "要約" },
      },
    ],
  };
  unwrap(chats.saveMessage(parent.id, u1));
  unwrap(chats.saveMessage(parent.id, g1));
  unwrap(chats.saveMessage(parent.id, a1));
  unwrap(chats.saveMessage(parent.id, summary));

  // 通常の質問・回答・分岐要約は削除できない
  for (const nonGeminiId of ["u1", "a1", "s1"]) {
    const res = chats.deleteGeminiMessage(parent.id, nonGeminiId);
    expect(Result.isFailure(res)).toBe(true);
    if (Result.isFailure(res)) {
      expect(res.error).toBeInstanceOf(NotGeminiMessageError);
    }
  }
  const missing = chats.deleteGeminiMessage(parent.id, "does-not-exist");
  expect(Result.isFailure(missing)).toBe(true);
  if (Result.isFailure(missing)) {
    expect(missing.error).toBeInstanceOf(GeminiMessageNotFoundError);
  }

  // 分岐を作成（u1, g1, a1 の 3 件を引き継ぐ）
  const branch = unwrap(
    chats.createBranch({
      id: "branch-1",
      parent,
      forkMessageId: "a1",
      upToSeq: 2,
      branchTitle: "分岐",
      forkSessionId: "sess-1",
      forkFromUuid: "sdk-a1",
      model: "default",
      effort: null,
      selectBranch: false,
    }),
  );
  unwrap(
    chats.saveMessage(branch.id, {
      id: "b-u1",
      role: "user",
      parts: [{ type: "text", text: "分岐の質問" }],
    }),
  );
  const branchBefore = unwrap(chats.getChat(branch.id));
  expect(branchBefore.chat.inheritedCount).toBe(3);
  const inheritedGemini = branchBefore.messages.find((m) =>
    Boolean(geminiQuestionOf(m)),
  );
  expect(inheritedGemini).toBeDefined();
  if (!inheritedGemini) throw new Error("inherited Gemini message missing");

  // 引き継いだ Gemini 項目を削除すると seq が詰まり inheritedCount も 2 に減る
  const deleted = unwrap(
    chats.deleteGeminiMessage(branch.id, inheritedGemini.id),
  );
  expect(deleted.inheritedCount).toBe(2);
  const branchAfter = unwrap(chats.getChat(branch.id));
  expect(branchAfter.chat.inheritedCount).toBe(2);
  expect(branchAfter.messages.map((m) => m.seq)).toEqual([0, 1, 2]);
  // 分岐点（seq = inheritedCount - 1 = 1）が依然として通常の回答（a1 のコピー）を指している
  expect(branchAfter.messages[1]?.sdkUuid).toBe("sdk-a1");
  expect(branchAfter.messages[2]?.id).toBe("b-u1");

  // 親側でも g1 を削除して他のメッセージと seq が保たれる
  unwrap(chats.deleteGeminiMessage(parent.id, "g1"));
  const parentAfter = unwrap(chats.getChat(parent.id));
  expect(parentAfter.messages.map((m) => m.id)).toEqual(["u1", "a1", "s1"]);
  expect(parentAfter.messages.map((m) => m.seq)).toEqual([0, 1, 2]);
});
