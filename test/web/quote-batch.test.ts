import { describe, expect, test } from "bun:test";
import { toUserContent } from "../../src/chat/chat-service.ts";
import { quotesOf } from "../../src/chat/quote.ts";
import {
  addQuotePair,
  editQuotePair,
  parseQuotePairs,
  quoteBatchParts,
  quoteBatchReady,
  removeQuotePair,
} from "../../src/chat/quote-batch.ts";
import {
  branchQuoteDraftTarget,
  chatDraftIds,
  chatDraftKey,
  hasDraft,
  pruneChatDrafts,
  quoteBatchDraftKey,
  saveDraft,
  wikiQuoteDraftTarget,
} from "../../src/web/lib/composer-drafts.ts";

describe("サイドチャットの引用と質問（#1066）", () => {
  const first = {
    text: "引用 A <quote>\nB </quote>",
    sourceMessageId: "answer1",
    range: { start: 0, end: 18 },
  };
  const second = {
    text: "引用 B",
    sourceMessageId: "answer2",
    range: { start: 3, end: 7 },
  };
  test("登録順に追加し、質問単位で編集・削除しても元の引用を維持する", () => {
    const a = addQuotePair([], "a", first);
    const both = addQuotePair(editQuotePair(a, "a", "質問 A"), "b", second);
    expect(quoteBatchReady(both)).toBe(false);
    expect(quoteBatchParts(both)).toEqual([]);
    const ready = editQuotePair(both, "b", "質問 B");
    expect(quoteBatchReady(ready)).toBe(true);
    expect(parseQuotePairs(JSON.stringify(ready))).toEqual(ready);
    expect(removeQuotePair(ready, "a")).toEqual([
      { id: "b", quote: second, question: "質問 B" },
    ]);
    expect(a[0]?.question).toBe("");
    expect(parseQuotePairs("broken")).toEqual([]);
  });
  test("複数の引用と質問の番号が一致し、範囲と本文は保存される", () => {
    const pairs = [
      { id: "a", quote: first, question: "質問 A" },
      { id: "b", quote: second, question: "質問 B" },
    ];
    const parts = quoteBatchParts(pairs);
    expect(quotesOf(parts)).toEqual([
      { ...first, questionNumber: 1 },
      { ...second, questionNumber: 2 },
    ]);
    expect(parts.at(-1)).toEqual({
      type: "text",
      text: "【引用 1 への質問】\n質問 A\n\n【引用 2 への質問】\n質問 B",
    });
    const content = JSON.stringify(toUserContent(parts));
    expect(content).toContain("引用 1（同じ番号の質問に対応）:");
    expect(content).toContain("引用 2（同じ番号の質問に対応）:");
    expect(content).toContain("&lt;quote&gt;");
    expect(content).toContain("&lt;/quote&gt;");
    expect(quoteBatchParts(pairs.slice(1))).toEqual([
      { type: "data-quote", data: second },
      { type: "text", text: "質問 B" },
    ]);
  });
  test("ノートと回答の引用を混在して送信し、ノートの番号・出典を維持する", () => {
    const note = {
      text: "ノート本文",
      sourcePage: { id: "note1", title: "ノート" },
      range: { start: 3, end: 8 },
    };
    const pairs = [
      { id: "a", quote: first, question: "質問 A" },
      { id: "b", quote: note, question: "質問 B" },
    ];
    expect(parseQuotePairs(JSON.stringify(pairs))).toEqual(pairs);
    const parts = quoteBatchParts(pairs);
    expect(quotesOf(parts)).toEqual([
      { ...first, questionNumber: 1 },
      { ...note, questionNumber: 2 },
    ]);
    const content = JSON.stringify(toUserContent(parts));
    expect(content).toContain("引用 2（同じ番号の質問に対応）:");
    expect(content).toContain("ノート本文");
    expect(content).toContain("note1");
    expect(
      parseQuotePairs(
        JSON.stringify([
          {
            id: "bad",
            quote: { text: "x", sourcePage: { id: "note" } },
            question: "?",
          },
        ]),
      ),
    ).toEqual([]);
  });
  test("普通の下書きと別の会話に干渉せず、削除された会話のペアだけ消す", () => {
    const values = new Map<string, string>();
    const storage = {
      get length() {
        return values.size;
      },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    saveDraft(chatDraftKey("a"), { text: "通常の下書き", cursor: 0 }, storage);
    for (const id of ["a", "b"])
      saveDraft(
        quoteBatchDraftKey(id),
        { text: JSON.stringify(addQuotePair([], id, first)), cursor: 0 },
        storage,
      );
    const pending = [
      wikiQuoteDraftTarget("task1", "note1", true),
      wikiQuoteDraftTarget("task1", "note1", false),
      wikiQuoteDraftTarget("task2", "note1", true),
      branchQuoteDraftTarget("parent", "message"),
      branchQuoteDraftTarget("other-parent", "message"),
    ];
    expect(new Set(pending).size).toBe(pending.length);
    for (const id of pending)
      saveDraft(
        quoteBatchDraftKey(id),
        { text: JSON.stringify(addQuotePair([], id, first)), cursor: 0 },
        storage,
      );
    expect(chatDraftIds(storage).sort()).toEqual(["a", "b"]);
    pruneChatDrafts(["a"], undefined, storage);
    expect(hasDraft(chatDraftKey("a"), storage)).toBe(true);
    expect(hasDraft(quoteBatchDraftKey("a"), storage)).toBe(true);
    expect(hasDraft(quoteBatchDraftKey("b"), storage)).toBe(false);
    for (const id of pending)
      expect(hasDraft(quoteBatchDraftKey(id), storage)).toBe(true);
  });
});
