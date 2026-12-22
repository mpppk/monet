import { describe, expect, test } from "bun:test";
import {
  wikiContinueChoices,
  wikiConversationWithLiveTitle,
  wikiHistoryChoices,
} from "../../src/web/lib/wiki-conversations.ts";

const first = {
  id: "a",
  title: "最初の質問",
  createdAt: new Date("2026-12-22T00:00:00Z"),
};
const second = {
  id: "b",
  title: "次の質問",
  createdAt: new Date("2026-12-22T01:00:00Z"),
};

describe("Wiki の質問履歴（#1083）", () => {
  test("既存の継続先を現在の会話に絞っても履歴は全件を同じ順序で表示する", () => {
    expect(wikiContinueChoices([second, first], "b")).toEqual([
      { label: "前の会話に続ける", chatId: "b" },
    ]);
    expect(wikiHistoryChoices([second, first], "b")).toEqual([
      { label: "次の質問（表示中）", chatId: "b" },
      { label: "最初の質問", chatId: "a" },
    ]);
    expect(wikiHistoryChoices([], "b")).toEqual([]);
    expect(wikiHistoryChoices([first], undefined)).toEqual([
      { label: "最初の質問", chatId: "a" },
    ]);
  });
  test("同じタイトルの会話も識別子と日付で区別し、無題なら日時を表示する", () => {
    const duplicate = wikiHistoryChoices(
      [first, { ...second, title: first.title }],
      "b",
    );
    expect(duplicate[0]?.label).not.toBe(duplicate[1]?.label);
    expect(duplicate.map(({ chatId }) => chatId)).toEqual(["a", "b"]);
    expect(
      wikiHistoryChoices([{ ...first, title: "" }], undefined)[0]?.label,
    ).toBe(first.createdAt.toLocaleString("ja-JP"));
  });
});

test("現在の一覧のタイトルで補う場合も、同じ会話・タスク・ノートだけを使う", () => {
  const original = {
    ...first,
    taskId: "task",
    wikiPageId: "note",
    updatedAt: first.createdAt,
  };
  const renamed = { ...original, title: "生成された質問タイトル" };
  expect(wikiConversationWithLiveTitle(original, renamed)).toEqual(renamed);
  expect(
    wikiConversationWithLiveTitle(original, {
      ...renamed,
      updatedAt: new Date(original.updatedAt.getTime() - 1),
    }),
  ).toBe(original);
  expect(
    wikiConversationWithLiveTitle(original, { ...renamed, id: "other" }),
  ).toBe(original);
  expect(
    wikiConversationWithLiveTitle(original, { ...renamed, taskId: "other" }),
  ).toBe(original);
  expect(
    wikiConversationWithLiveTitle(original, {
      ...renamed,
      wikiPageId: "other",
    }),
  ).toBe(original);
});
