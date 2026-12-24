import { expect, test } from "bun:test";
import { AGENT_SWITCH_PART } from "../../src/chat/agent-switch.ts";
import { BRANCH_SUMMARY_PART } from "../../src/chat/branch-summary.ts";
import type { MessageRow } from "../../src/db/schema.ts";
import {
  hasRecoverableCodexAnchor,
  legacyCodexAnchors,
} from "../../src/provider/codex/legacy-turns.ts";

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

test("hasRecoverableCodexAnchor はサイドチャット記録や失敗・中断・AI切替を除外する", () => {
  const withSdkUuid: MessageRow = {
    ...message("a1", "assistant", "完了した回答"),
    sdkUuid: "turn-1",
  };
  const sideReceipt: MessageRow = {
    ...message("r1", "assistant", ""),
    parts: [
      {
        type: BRANCH_SUMMARY_PART,
        data: {
          sideChat: "completed",
          summary: "サイド結果",
          sourceChatId: "side-1",
          sourceLabel: "サイド",
          fromMessageId: "sq1",
          untilMessageId: "sa1",
          questionCount: 1,
        },
      },
    ],
  };
  const agentSwitch: MessageRow = {
    ...message("sw1", "assistant", ""),
    parts: [
      {
        type: AGENT_SWITCH_PART,
        data: {
          from: {
            agent: "codex",
            model: "gpt-test",
            effort: null,
            sessionId: "t1",
            forkSessionId: null,
          },
          to: "copilot",
        },
      },
    ],
  };
  const failed: MessageRow = {
    ...message("a2", "assistant", "失敗途中の本文"),
    metadata: { failed: true },
  };
  const aborted: MessageRow = {
    ...message("a3", "assistant", "中断途中の本文"),
    metadata: { aborted: true },
  };
  expect(
    hasRecoverableCodexAnchor([
      message("q1", "user", "質問"),
      withSdkUuid,
      sideReceipt,
      agentSwitch,
      failed,
      aborted,
    ]),
  ).toBe(false);
  expect(
    hasRecoverableCodexAnchor([
      message("q1", "user", "質問"),
      withSdkUuid,
      message("a-legacy", "assistant", "旧バージョンの回答"),
    ]),
  ).toBe(true);
});
