import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { excerptOf, threadPreviewOf } from "../../src/chat/thread-preview.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

const text = (value: string) => [{ type: "text", text: value }];

describe("会話のプレビュー（#383）", () => {
  test("URL だけの質問は飛ばし、本文のある最初の質問を抜き出す", () => {
    const preview = threadPreviewOf("t", [
      { role: "user", parts: text("https://example.com/issues/1") },
      { role: "assistant", parts: text("リンク先を読みました。") },
      {
        role: "user",
        parts: text("https://example.com/a\nこの Issue の再現手順を整理して"),
      },
      { role: "assistant", parts: text("再現手順は次のとおりです。") },
    ]);
    expect(preview.question).toBe(
      "https://example.com/a この Issue の再現手順を整理して",
    );
    // 回答は最近のもの。要約が無ければ本文の抜粋
    expect(preview.answer).toEqual({
      text: "再現手順は次のとおりです。",
      kind: "excerpt",
    });
  });

  test("回答に保存済みの要約があれば要約を使う。質問・回答が無ければ null", () => {
    expect(
      threadPreviewOf("t", [
        { role: "user", parts: text("認可の方式は？") },
        {
          role: "assistant",
          parts: text("長い回答…"),
          metadata: { summary: "RBAC と ReBAC を比べた" },
        },
      ]).answer,
    ).toEqual({ text: "RBAC と ReBAC を比べた", kind: "summary" });
    expect(
      threadPreviewOf("t", [
        { role: "user", parts: text("https://a.example") },
      ]),
    ).toEqual({ fullTitle: "t", question: null, answer: null });
  });

  test("最初の質問から付けて「…」で切ったタイトルは、切る前の本文を省略前のスレッド名にする", () => {
    const url = "https://github.com/example/repo/issues/383#issuecomment-1";
    const messages = [{ role: "user", parts: text(url) }];
    expect(
      threadPreviewOf("https://github.com/example/rep…", messages).fullTitle,
    ).toBe(url);
    // 利用者が付け直した名前や、切っていない名前はそのまま
    expect(threadPreviewOf("Issue の整理…", messages).fullTitle).toBe(
      "Issue の整理…",
    );
    expect(threadPreviewOf("認可", messages).fullTitle).toBe("認可");
  });

  test("抜粋は空白をまとめ、長ければ末尾を切る", () => {
    expect(excerptOf("  a\n\n b  ", 10)).toBe("a b");
    expect(excerptOf("あいうえおかきくけこ", 5)).toBe("あいうえ…");
  });

  test("chats.preview は会話のタイトルとプレビューを返す", async () => {
    const ctx = createTestContext();
    const client = createRouterClient(router, { context: ctx.context });
    const chat = await client.chats.create({});
    ctx.chats.updateChat(chat.id, { title: "https://example.com/issues/1" });
    ctx.chats.saveMessage(chat.id, {
      id: "u1",
      role: "user",
      parts: text("https://example.com/issues/1"),
    });
    ctx.chats.saveMessage(chat.id, {
      id: "a1",
      role: "assistant",
      parts: text("ログインの不具合についての Issue です。"),
    });
    expect(await client.chats.preview({ id: chat.id })).toEqual({
      title: "https://example.com/issues/1",
      fullTitle: "https://example.com/issues/1",
      question: null,
      answer: {
        text: "ログインの不具合についての Issue です。",
        kind: "excerpt",
      },
    });
    await expect(client.chats.preview({ id: "missing" })).rejects.toMatchObject(
      { code: "NOT_FOUND" },
    );
  });
});
