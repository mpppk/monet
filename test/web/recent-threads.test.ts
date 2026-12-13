import { describe, expect, test } from "bun:test";
import {
  loadRecentThreads,
  pruneRecentThreads,
  RECENT_THREADS_STORAGE_KEY,
  recordRecentThread,
  saveRecentThreads,
} from "../../src/web/lib/recent-threads.ts";

const createMemoryStorage = () => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
};

describe("recent-threads (#789)", () => {
  test("同じ groupId を開くと重複させず先頭へ移動し、上限件数を守る", () => {
    let entries = recordRecentThread([], {
      groupId: "g1",
      chatId: "c1",
      openedAt: 100,
    });
    entries = recordRecentThread(entries, {
      groupId: "g2",
      chatId: "c2",
      openedAt: 200,
    });
    entries = recordRecentThread(entries, {
      groupId: "g1",
      chatId: "c1-branch",
      openedAt: 300,
    });
    expect(entries).toEqual([
      { groupId: "g1", chatId: "c1-branch", openedAt: 300 },
      { groupId: "g2", chatId: "c2", openedAt: 200 },
    ]);

    // 上限 2 件で 3 件目を追加すると最も古い履歴が落ちる
    const limited = recordRecentThread(
      entries,
      { groupId: "g3", chatId: "c3", openedAt: 400 },
      2,
    );
    expect(limited.map((e) => e.groupId)).toEqual(["g3", "g1"]);
  });

  test("存在しない groupId を pruneRecentThreads で除外する", () => {
    const entries = [
      { groupId: "g1", chatId: "c1", openedAt: 300 },
      { groupId: "g2", chatId: "c2", openedAt: 200 },
      { groupId: "g3", chatId: "c3", openedAt: 100 },
    ];
    expect(
      pruneRecentThreads(entries, new Set(["g1", "g3"])).map((e) => e.groupId),
    ).toEqual(["g1", "g3"]);
  });

  test("localStorage へ保存・復元でき、壊れた JSON や不正エントリを無視する", () => {
    const storage = createMemoryStorage();
    const entries = [
      { groupId: "g2", chatId: "c2", openedAt: 200 },
      { groupId: "g1", chatId: "c1", openedAt: 100 },
    ];
    saveRecentThreads(entries, storage);
    expect(loadRecentThreads(storage)).toEqual(entries);

    // 壊れた JSON
    storage.setItem(RECENT_THREADS_STORAGE_KEY, "{broken");
    expect(loadRecentThreads(storage)).toEqual([]);

    // 重複や不正要素を含む配列
    storage.setItem(
      RECENT_THREADS_STORAGE_KEY,
      JSON.stringify([
        { groupId: "g1", chatId: "c1", openedAt: 100 },
        { groupId: "", chatId: "c2", openedAt: 200 },
        { groupId: "g1", chatId: "c1-dup", openedAt: 50 },
        "invalid",
      ]),
    );
    expect(loadRecentThreads(storage)).toEqual([
      { groupId: "g1", chatId: "c1", openedAt: 100 },
    ]);
  });
});
