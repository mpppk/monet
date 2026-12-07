import { expect, test } from "bun:test";
import type { MessageRow } from "../../src/db/schema.ts";
import { legacyCodexAnchors } from "../../src/provider/codex/legacy-turns.ts";

const message = (
  id: string,
  role: MessageRow["role"],
  text: string,
): MessageRow => ({
  id,
  chatId: "monet-chat",
  seq: 0,
  role,
  parts: [{ type: "text", text }],
  metadata: null,
  sdkUuid: null,
  createdAt: new Date(),
});

test("保存済みの Codex 会話で双方の候補が一意の回答だけを分岐点にする", () => {
  const messages = [
    message("q1", "user", "採用する色は？"),
    message("a1", "assistant", "青です"),
    message("q2", "user", "追加の色は？"),
    message("a2", "assistant", "緑です"),
    message("q3", "user", "ログにない質問"),
    message("a3", "assistant", "ログにない回答"),
  ];
  const unique = { id: "turn-1", question: "採用する色は？", answer: "青です" };
  const duplicate = {
    id: "turn-2",
    question: "追加の色は？",
    answer: "緑です",
  };
  expect(
    legacyCodexAnchors(
      messages,
      [unique, duplicate, { ...duplicate, id: "turn-3" }],
      "thread-1",
    ),
  ).toEqual(new Map([["a1", { threadId: "thread-1", turnId: "turn-1" }]]));
  expect(
    legacyCodexAnchors(
      [
        ...messages,
        message("q4", "user", "採用する色は？"),
        message("a4", "assistant", "青です"),
      ],
      [unique],
      "thread-1",
    ).size,
  ).toBe(0);
});
