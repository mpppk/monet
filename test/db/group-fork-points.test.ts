import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";

describe("listGroupForkPoints（#644）", () => {
  test("スレッド内の分岐と入れ子の分岐について元の質問抜粋と回答 ID を返す", () => {
    const { db } = Result.unwrap(openDatabase(":memory:"));
    const repo = createChatRepository(db);
    const root = Result.unwrap(
      repo.createChat({ id: "root", title: "スレッド", cwd: "/tmp" }),
    );
    for (const message of [
      {
        id: "u1",
        role: "user" as const,
        parts: [{ type: "text", text: "1つ目の質問\n```ts\ncode\n```の相談" }],
      },
      {
        id: "a1",
        role: "assistant" as const,
        parts: [{ type: "text", text: "回答1" }],
      },
      {
        id: "u2",
        role: "user" as const,
        parts: [
          {
            type: "text",
            text: "2つ目の質問はとても長いので途中で省略されるかどうかを確認しますよ。",
          },
        ],
      },
      {
        id: "a2",
        role: "assistant" as const,
        parts: [{ type: "text", text: "回答2" }],
      },
    ]) {
      Result.unwrap(repo.saveMessage(root.id, message));
    }

    const branch1 = Result.unwrap(
      repo.createBranch({
        id: "b1",
        parent: root,
        forkMessageId: "a1",
        upToSeq: 1,
        branchTitle: "分岐1",
        forkSessionId: "s1",
        forkFromUuid: "u-a1",
        model: "default",
        effort: null,
        selectBranch: false,
      }),
    );
    Result.unwrap(
      repo.saveMessage(branch1.id, {
        id: "b1-u",
        role: "user",
        parts: [{ type: "text", text: "分岐1の質問" }],
      }),
    );
    Result.unwrap(
      repo.saveMessage(branch1.id, {
        id: "b1-a",
        role: "assistant",
        parts: [{ type: "text", text: "分岐1の回答" }],
      }),
    );

    Result.unwrap(
      repo.createBranch({
        id: "b1-child",
        parent: branch1,
        forkMessageId: "b1-a",
        upToSeq: 3,
        branchTitle: "分岐1の子",
        forkSessionId: "s2",
        forkFromUuid: "u-b1-a",
        model: "default",
        effort: null,
        selectBranch: false,
      }),
    );

    Result.unwrap(
      repo.createBranch({
        id: "b2",
        parent: root,
        forkMessageId: "a2",
        upToSeq: 3,
        branchTitle: "分岐2",
        forkSessionId: "s3",
        forkFromUuid: "u-a2",
        model: "default",
        effort: null,
        selectBranch: false,
      }),
    );

    const points = Result.unwrap(repo.listGroupForkPoints(root.groupId));
    expect(points).toEqual([
      {
        branchId: "b1",
        parentId: "root",
        messageId: "a1",
        turnNumber: 1,
        answer: "回答1",
        seq: 1,
        question: "1つ目の質問 の相談",
      },
      {
        branchId: "b1-child",
        parentId: "b1",
        messageId: "b1-a",
        turnNumber: 2,
        answer: "分岐1の回答",
        seq: 3,
        question: "分岐1の質問",
      },
      {
        branchId: "b2",
        parentId: "root",
        messageId: "a2",
        turnNumber: 2,
        answer: "回答2",
        seq: 3,
        question:
          "2つ目の質問はとても長いので途中で省略されるかどうかを確認しま…",
      },
    ]);

    // 分岐元の回答を編集等で消したあとも、分岐側の写しから元の質問抜粋を引き、messageId は null にする
    Result.unwrap(repo.deleteMessagesFrom(root.id, 2));
    const afterDelete = Result.unwrap(repo.listGroupForkPoints(root.groupId));
    const b2Point = afterDelete.find((p) => p.branchId === "b2");
    expect(b2Point).toEqual({
      branchId: "b2",
      parentId: "root",
      messageId: null,
      seq: null,
      question:
        "2つ目の質問はとても長いので途中で省略されるかどうかを確認しま…",
    });
  });
});
