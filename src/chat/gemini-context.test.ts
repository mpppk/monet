import { expect, test } from "bun:test";
import { geminiHistory } from "./gemini-context.ts";

test("質問・回答の全文だけを順に渡す", () => {
  const long = "あ".repeat(12000);
  expect(
    geminiHistory([
      { role: "system", parts: [{ type: "text", text: "指示" }] },
      {
        role: "user",
        parts: [
          { type: "text", text: "質問文" },
          { type: "file", url: "画像" },
        ],
      },
      {
        role: "assistant",
        parts: [
          { type: "reasoning", text: "思考" },
          { type: "text", text: long },
          { type: "tool-result", text: "実行結果" },
          { type: "text", text: "結論" },
        ],
      },
    ]),
  ).toBe(`## 質問\n\n質問文\n\n## 回答\n\n${long}\n\n結論`);
});
