import { describe, expect, test } from "bun:test";
import { noteQuotesOf } from "../../src/web/lib/note-quotes.ts";

const question = (
  id: string,
  text: string,
  quote?: {
    text: string;
    pageId: string;
    range?: { start: number; end: number };
  },
) => ({
  id,
  role: "user",
  parts: [
    ...(quote === undefined
      ? []
      : [
          {
            type: "data-quote",
            data: {
              text: quote.text,
              sourcePage: { id: quote.pageId, title: "決済 API" },
              ...(quote.range === undefined ? {} : { range: quote.range }),
            },
          },
        ]),
    { type: "text", text },
  ],
});
const answer = (id: string) => ({
  id,
  role: "assistant",
  parts: [{ type: "text", text: "回答" }],
});

describe("noteQuotesOf（#359）", () => {
  const messages = [
    question("q1", "なぜ？", {
      text: "二重に課金しない",
      pageId: "p1",
      range: { start: 20, end: 28 },
    }),
    answer("a1"),
    question("q2", "ノート全体について"),
    answer("a2"),
    question("q3", "どう渡す？", { text: "冪等性キー", pageId: "p1" }),
  ];

  test("ノートの本文を引用した質問を、会話の順に取り出す", () => {
    expect(noteQuotesOf("p1", { status: "idle" }, messages)).toEqual([
      {
        messageId: "q1",
        text: "二重に課金しない",
        range: { start: 20, end: 28 },
        question: "なぜ？",
        generating: false,
      },
      {
        messageId: "q3",
        text: "冪等性キー",
        question: "どう渡す？",
        generating: false,
      },
    ]);
  });

  test("会話が生成中（承認待ちを含む）なら、最後の質問の引用だけを生成中とする", () => {
    for (const status of ["running", "awaiting_approval"]) {
      expect(
        noteQuotesOf("p1", { status }, messages).map((q) => q.generating),
      ).toEqual([false, true]);
    }
  });

  test("最後の質問が引用していなければ、どの引用も生成中にしない", () => {
    expect(
      noteQuotesOf("p1", { status: "running" }, [
        ...messages,
        answer("a3"),
        question("q4", "ほかには？"),
      ]).map((q) => q.generating),
    ).toEqual([false, false]);
  });

  test("ほかのノートの引用と、会話が無いときは含めない", () => {
    expect(noteQuotesOf("p2", { status: "running" }, messages)).toEqual([]);
    expect(noteQuotesOf("p1", null, [])).toEqual([]);
  });
});
