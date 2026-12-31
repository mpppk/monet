import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  createClarificationQuestionExtractor,
  parseClarificationQuestions,
} from "../../src/chat/clarification-questions.ts";
import type { ChatRow, MessageRow } from "../../src/db/schema.ts";

const questionsOf = (raw: string, answer: string) =>
  Result.unwrap(parseClarificationQuestions(raw, answer));

test("インラインの Markdown 記法が異なっても質問と選択肢を残す", () => {
  const answer = [
    "**確かめたいこと**",
    "- `sync.py` の __修正__ を [PR **にする**](https://example.com/(docs)) か、",
    "  選んでよいですか？",
    "  - *今すぐ* `PR`",
    "  - _あとで_ [確認する](https://example.com/later)",
  ].join("\n");
  const question = "sync.py の **修正** を PR にする か、 選んでよいですか？";
  const raw = JSON.stringify({
    questions: [
      {
        question,
        options: [
          { label: "今すぐ PR" },
          { label: "あとで 確認する" },
          { label: "**今すぐ PR**" },
          { label: "https://example.com/later" },
          { label: "明日 PR" },
          { label: "[](https://example.com)" },
        ],
      },
      { question: "sync.py の修正を取り消しますか？" },
    ],
  });

  expect(questionsOf(raw, answer)).toEqual([
    {
      question,
      header: "",
      options: [
        { label: "今すぐ PR", description: "" },
        { label: "あとで 確認する", description: "" },
      ],
      multiSelect: false,
    },
  ]);
});

test("コード内の記号を保ち、装飾でないアンダースコアを区別する", () => {
  const raw = JSON.stringify({
    questions: [
      { question: "sync_task の値を a*b にしますか？" },
      { question: "synctask の値を ab にしますか？" },
    ],
  });

  expect(
    questionsOf(raw, "`sync_task` の値を `a*b` にしますか？").map(
      ({ question }) => question,
    ),
  ).toEqual(["sync_task の値を a*b にしますか？"]);
});

test("質問なしと、判定できなかったことを区別する", () => {
  const answer = "公開してよいですか？";
  expect(questionsOf('```json\n{"questions":[]}\n```', answer)).toEqual([]);
  for (const raw of [
    "質問はありません",
    "",
    '{"items":[]}',
    // 質問があると判定したのに、回答の本文と照合できない
    '{"questions":[{"question":"別の質問ですか？"}]}',
  ])
    expect(Result.isFailure(parseClarificationQuestions(raw, answer))).toBe(
      true,
    );
});

test("失敗した抽出は残さず次に判定し直し、成功した結果は使い回す", async () => {
  const outputs = [new Error("時間切れ"), "壊れた出力", '{"questions":[]}'];
  let calls = 0;
  const extract = createClarificationQuestionExtractor(async () => {
    const output = outputs[calls++];
    if (typeof output !== "string") throw output;
    return output;
  });
  const chat = { id: "c", taskId: null, status: "idle" } as ChatRow;
  const history = [
    { id: "a", role: "assistant", parts: [{ type: "text", text: "公開した" }] },
  ] as unknown as MessageRow[];
  const failed: boolean[] = [];
  for (let i = 0; i < 4; i++)
    failed.push(Result.isFailure(await extract(chat, history, "a")));
  expect(failed).toEqual([true, true, false, false]);
  expect(calls).toBe(3);
  // 会話が動いている間は判定できない
  expect(
    Result.isFailure(
      await extract({ ...chat, status: "running" }, history, "a"),
    ),
  ).toBe(true);
});
