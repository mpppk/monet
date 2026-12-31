import { expect, test } from "bun:test";
import { groupHits } from "../chrome/home.js";
import { citation, launch } from "../chrome/source.js";

test("拡張の接続先は起動トークン付きのループバックだけ", () => {
  const suffix = ":4000/#token=" + "a".repeat(43);
  expect(launch("http://127.0.0.1" + suffix)).toBe("http://127.0.0.1" + suffix);
  for (const host of [
    "localhost.example.org",
    "localhost@example.org",
    "user@localhost",
  ])
    expect(launch("http://" + host + suffix)).toBeUndefined();
  expect(launch("http://localhost:4000/")).toBeUndefined();
});
test("改行を含む選択を出典付きで引用する", () => {
  expect(
    citation({
      title: "仕様",
      url: "https://example.org/",
      text: "一行目\n二行目",
    }),
  ).toBe("出典: 仕様\nhttps://example.org/\n> 一行目\n> 二行目");
});

test("拡張ホームは同名のタスクを ID で照合し、完了・会話・ノートを分ける", () => {
  const groups = groupHits(
    [
      { kind: "task", id: "1", label: "調査" },
      { kind: "task", id: "2", label: "調査" },
      { kind: "chat", id: "c", messageId: "m" },
      { kind: "wiki", id: "w", taskId: "1" },
    ],
    [
      { id: "1", status: "done", environment: "A" },
      { id: "2", status: "in_progress", environment: "B" },
    ],
  );
  expect(groups.open.map((t) => t.environment)).toEqual(["B"]);
  expect(groups.done.map((t) => t.environment)).toEqual(["A"]);
  expect(groups.chats[0].messageId).toBe("m");
  expect(groups.notes[0].taskId).toBe("1");
});
