import { expect, test } from "bun:test";
import {
  answerOf,
  questionsOf,
} from "../../src/web/components/question-card.tsx";

test("質問の入力を読み、形の違う項目は飛ばす（#422）", () => {
  expect(
    questionsOf({
      questions: [
        {
          question: "どれ？",
          header: "選択",
          options: [{ label: "A", description: "説明" }, { label: "B" }, 1],
          multiSelect: true,
        },
        { header: "質問文なし" },
      ],
    }),
  ).toEqual([
    {
      question: "どれ？",
      header: "選択",
      options: [
        { label: "A", description: "説明" },
        { label: "B", description: "" },
      ],
      multiSelect: true,
    },
  ]);
  expect(questionsOf({})).toEqual([]);
});

test("答えは、選んだラベルをカンマでつなぎ、「その他」は書いた文を入れる（#422）", () => {
  expect(answerOf(["A"], "")).toBe("A");
  expect(answerOf(["A", "B"], "")).toBe("A, B");
  expect(answerOf(["A", "\u0000other"], " 自由に書いた ")).toBe(
    "A, 自由に書いた",
  );
  // その他を選んでも空なら答えにならない
  expect(answerOf(["\u0000other"], " ")).toBeUndefined();
  expect(answerOf([], "")).toBeUndefined();
});
