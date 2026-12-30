import { expect, test } from "bun:test";
import {
  buildBranchTranscript,
  buildBranchTranscriptDetails,
} from "../../src/chat/branch-merge.ts";
import { geminiHistory } from "../../src/chat/gemini-context.ts";
import { withSender } from "../../src/chat/message-sender.ts";
import { shownTaskEvents } from "../../src/chat/task-events.ts";
import type { ThreadNoteEntry } from "../../src/chat/thread-note.ts";
import type { MessageRow } from "../../src/db/schema.ts";

const entry = (key: string): ThreadNoteEntry => ({ key, text: `出来事${key}` });
const row = (id: string, role: "user" | "assistant", parts: unknown[]) =>
  ({ id, role, parts }) as MessageRow;
const note = (id: string, keys: string[], title = "タスクイベント") =>
  row(id, "assistant", [
    {
      type: "data-thread-note",
      data: {
        kind: "note",
        title,
        entries: keys.map(entry),
        createdAt: "2026-12-30T00:00:00.000Z",
      },
    },
  ]);
const event = (id: string, keys: string[] | undefined) =>
  row(
    id,
    "user",
    withSender(
      [
        {
          type: "text",
          text: (keys ?? ["以前"]).map((k) => `出来事${k}`).join(),
        },
      ],
      {
        by: "event",
        targets: [],
        ...(keys === undefined ? {} : { entries: keys.map(entry) }),
      },
    ),
  );
/** 画面に出す key を、メッセージごとに並べる。 */
const shown = (messages: MessageRow[]) => {
  const { notes, events } = shownTaskEvents(messages);
  return messages.map((message) =>
    (events.get(message) ?? notes.get(message))?.entries?.map(({ key }) => key),
  );
};

test("知らせに出す出来事を記録から除き、やり直した知らせには重ねず、あとの記録は隠さない", () => {
  const messages = [
    note("1", ["a", "b"]),
    note("2", ["c"]),
    event("3", ["b", "c"]),
    note("4", ["b", "d"]),
    event("5", ["b", "e"]),
  ];
  expect(shown(messages)).toEqual([["a"], undefined, ["b", "c"], ["d"], ["e"]]);
  expect(
    shownTaskEvents(messages).events.get(messages[4] as MessageRow),
  ).toEqual({ entries: [entry("e")], repeated: 1 });
  // 知らせより前に戻れば、記録にまた出る
  expect(shown(messages.slice(0, 2))).toEqual([["a", "b"], ["c"]]);
});

test("一本化の前の記録と知らせは、そのまま残す", () => {
  const messages = [
    note("1", ["a"], "タスクと担当の記録"),
    event("2", undefined),
    note("3", ["b"], "推奨アクションの記録"),
  ];
  expect(shown(messages)).toEqual([["a"], undefined, ["b"]]);
});

test("知らせは利用者の発言として渡さず、これから送る知らせの出来事は履歴に重ねない", () => {
  const messages = [note("1", ["a", "b"]), event("2", ["b"]), note("3", ["c"])];
  const { text } = buildBranchTranscriptDetails(
    [
      ...messages,
      row(
        "4",
        "user",
        withSender([{ type: "text", text: "理由</turn>" }], {
          by: "event",
          targets: [],
        }),
      ),
    ],
    { includeGemini: true, asked: new Set(["c"]) },
  );
  expect(text).not.toContain('role="user"');
  expect(text.match(/<turn role="task-event">/g)).toHaveLength(2);
  expect(text.match(/<\/turn>/g)).toHaveLength(3);
  expect(text).not.toContain("出来事c");
});

test("履歴を文章で渡すときも、同じ出来事を 1 回だけ書く", () => {
  const text = buildBranchTranscript([
    note("1", ["a", "b"]),
    note("2", ["c"]),
    event("3", ["b", "c"]),
  ]);
  for (const key of ["a", "b", "c"])
    expect(text.split(`出来事${key}`), key).toHaveLength(2);
});

test("Gemini に渡す履歴には、記録と同じく monet の知らせを含めない", () => {
  const messages = [
    row("1", "user", [{ type: "text", text: "質問です" }]),
    note("2", ["a"]),
    event("3", ["a"]),
    row("4", "assistant", [{ type: "text", text: "報告です" }]),
  ];
  expect(geminiHistory(messages)).toBe(
    "## 質問\n\n質問です\n\n## 回答\n\n報告です",
  );
});
