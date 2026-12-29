import { expect, test } from "bun:test";
import type { ThreadNoteEntry } from "../../src/chat/thread-note.ts";
import { cosReplyOf, isLongReply } from "../../src/web/lib/cos-reply-note.ts";
import { replyGuide } from "../../src/web/lib/reply-guide.ts";

test("型どおりに保存された回答だけを記録の表示に使い、長い文を見分ける（#1278）", () => {
  const reply = { question: "いつ?", answer: "来週", name: "移行" };
  const entry = (value: unknown) =>
    ({ key: "k", text: "t", reply: value }) as ThreadNoteEntry;
  expect(cosReplyOf(entry(reply))).toEqual(reply);
  for (const broken of [undefined, null, "x", { ...reply, answer: 1 }])
    expect(cosReplyOf(entry(broken))).toBeUndefined();
  expect(isLongReply("あ".repeat(150))).toBe(false);
  expect(isLongReply("あ".repeat(151))).toBe(true);
  expect(isLongReply("1\n2\n3")).toBe(false);
  expect(isLongReply("1\n2\n3\n4")).toBe(true);
});

test("送信前の案内で、担当へ直接送ることを件数にかかわらず伝える（#1278）", () => {
  const guide = (unanswered: number, ...ids: string[]) =>
    replyGuide({
      chatId: "cos",
      targets: ids.map((chatId) => ({ chatId, title: `${chatId}の調査` })),
      unanswered,
    });
  expect(guide(0, "a")).toBe(
    "担当「aの調査」の会話へ、回答済みの 1件を直接送信します。",
  );
  expect(guide(2, "a", "a")).toBe(
    "担当「aの調査」の会話へ、回答済みの 2件を直接送信します。未回答の 2件はそのまま残ります。",
  );
  expect(guide(0, "a", "b", "b")).toBe(
    "2件の担当の会話へ、回答済みの 3件を担当ごとにまとめて直接送信します。",
  );
  expect(guide(0, "a", "cos")).toBe(
    "担当「aの調査」とこの会話へ、回答済みの 2件を送り先ごとにまとめて送信します。担当への回答は、担当の会話へ直接届きます。",
  );
  // その会話自身の質問だけなら、今までどおり
  expect(guide(0, "cos")).toBe(
    "すべての回答をまとめて、1件のメッセージとして送信します。",
  );
  expect(guide(1, "cos")).toBe(
    "回答済みの 1件をまとめて送信します。未回答の 1件はそのまま残ります。",
  );
});
