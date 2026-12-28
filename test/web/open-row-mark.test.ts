import { describe, expect, test } from "bun:test";
import type { ChatDto } from "../../src/router.ts";
import {
  openRowNote,
  SIDE_CHAT_THREAD_NOTE,
  sideChatGroupIds,
} from "../../src/web/lib/open-row-mark.ts";

const group = (groupId: string, ...ids: string[]) => ({
  groupId,
  branches: ids.map((id) => ({ id }) as ChatDto),
});

describe("sideChatGroupIds", () => {
  const groups = [group("a", "a1", "a2"), group("b", "b1", "b2"), group("c")];

  test("サイドチャットで開いている会話（分岐を含む）のスレッドをすべて返す", () => {
    expect(sideChatGroupIds(groups, ["a2", "b1"], undefined)).toEqual(
      new Set(["a", "b"]),
    );
  });

  test("メインと同じスレッドは除く", () => {
    expect(sideChatGroupIds(groups, ["a2", "b1"], "a1")).toEqual(
      new Set(["b"]),
    );
  });

  test("サイドチャットが無ければ空", () => {
    expect(sideChatGroupIds(groups, [], "a1")).toEqual(new Set());
  });
});

describe("openRowNote", () => {
  test("サイドチャットと表示の理由を 1 つにまとめる", () => {
    expect(
      openRowNote({ side: SIDE_CHAT_THREAD_NOTE, exception: "filter" }),
    ).toBe(
      "サイドチャットで開いています。フィルタの条件には合いませんが、開いている間だけ表示しています。",
    );
    expect(openRowNote({ exception: "archived" })).toBe(
      "アーカイブ済みですが、開いている間だけ表示しています。",
    );
  });

  test("どちらも無ければ undefined", () => {
    expect(openRowNote({})).toBeUndefined();
  });
});
