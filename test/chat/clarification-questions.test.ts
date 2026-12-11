import { expect, test } from "bun:test";
import { parseClarificationQuestions } from "../../src/chat/clarification-questions.ts";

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

  expect(parseClarificationQuestions(raw, answer)).toEqual([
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
    parseClarificationQuestions(
      raw,
      "`sync_task` の値を `a*b` にしますか？",
    ).map(({ question }) => question),
  ).toEqual(["sync_task の値を a*b にしますか？"]);
});
