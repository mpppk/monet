import { describe, expect, test } from "bun:test";
import {
  branchComposerDraftKey,
  chatDraftIds,
  chatDraftKey,
  clearDraft,
  DRAFT_STORAGE_PREFIX,
  hasDraft,
  loadDraft,
  pruneChatDrafts,
  quoteDraftKey,
  saveDraft,
  taskDraftKey,
  wikiDraftKey,
} from "../../src/web/lib/composer-drafts.ts";
import {
  IMAGE_DRAFT_PREFIX,
  parseDraftImages,
  persistDraftImages,
} from "../../src/web/lib/draft-images.ts";

/** localStorage の代わり。 */
const memoryStorage = () => {
  const items = new Map<string, string>();
  return {
    items,
    get length() {
      return items.size;
    },
    key: (index: number) => [...items.keys()][index] ?? null,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
};

describe("入力欄の下書き（#490）", () => {
  test("本文とカーソルの位置を保存して読み、空にしたら消す", () => {
    const storage = memoryStorage();
    const key = chatDraftKey("a");
    expect(loadDraft(key, storage)).toBeUndefined();
    saveDraft(key, { text: "書きかけ", cursor: 2 }, storage);
    expect(loadDraft(key, storage)).toEqual({ text: "書きかけ", cursor: 2 });
    expect(hasDraft(key, storage)).toBe(true);
    // ほかの会話・タスクの下書きとは分ける
    expect(loadDraft(chatDraftKey("b"), storage)).toBeUndefined();
    expect(loadDraft(taskDraftKey("a"), storage)).toBeUndefined();

    saveDraft(key, { text: "  \n", cursor: 1 }, storage);
    expect(loadDraft(key, storage)).toBeUndefined();
    expect(storage.items.size).toBe(0);

    saveDraft(key, { text: "もう一度", cursor: 4 }, storage);
    clearDraft(key, storage);
    expect(hasDraft(key, storage)).toBe(false);
  });

  test("壊れた値は読まず、カーソルは本文の範囲に収める", () => {
    const storage = memoryStorage();
    const key = chatDraftKey("a");
    storage.setItem(DRAFT_STORAGE_PREFIX + key, "{壊れた");
    expect(loadDraft(key, storage)).toBeUndefined();
    storage.setItem(
      DRAFT_STORAGE_PREFIX + key,
      JSON.stringify({ text: "abc", cursor: 99 }),
    );
    expect(loadDraft(key, storage)).toEqual({ text: "abc", cursor: 3 });
    storage.setItem(
      DRAFT_STORAGE_PREFIX + key,
      JSON.stringify({ text: "abc" }),
    );
    expect(loadDraft(key, storage)).toEqual({ text: "abc", cursor: 3 });
    storage.setItem(DRAFT_STORAGE_PREFIX + key, JSON.stringify({ cursor: 1 }));
    expect(loadDraft(key, storage)).toBeUndefined();
  });

  test("保存領域が使えなくても例外を出さない", () => {
    const broken = {
      ...memoryStorage(),
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
      getItem: () => {
        throw new Error("SecurityError");
      },
    };
    expect(() =>
      saveDraft("chat:a", { text: "x", cursor: 1 }, broken),
    ).not.toThrow();
    expect(loadDraft("chat:a", broken)).toBeUndefined();
  });

  test("もう無い会話の下書きだけを消す。一覧を取る前に無かった下書きは残す", () => {
    const storage = memoryStorage();
    for (const id of ["kept", "deleted", "new"]) {
      saveDraft(chatDraftKey(id), { text: id, cursor: 0 }, storage);
    }
    saveDraft(taskDraftKey("t"), { text: "タスク", cursor: 0 }, storage);
    storage.setItem("other", "x");
    expect(chatDraftIds(storage).sort()).toEqual(["deleted", "kept", "new"]);

    // "new" は一覧を取りに行ったあとに作った会話（一覧にはまだ無い）
    pruneChatDrafts(["kept"], ["kept", "deleted"], storage);
    expect(chatDraftIds(storage).sort()).toEqual(["kept", "new"]);

    pruneChatDrafts(["kept"], undefined, storage);
    expect(chatDraftIds(storage)).toEqual(["kept"]);
    // 会話以外の下書き・ほかの値は消さない
    expect(hasDraft(taskDraftKey("t"), storage)).toBe(true);
    expect(storage.getItem("other")).toBe("x");
  });

  test("引用の下書きは、同じ回答でも引用した範囲ごとに分ける", () => {
    expect(quoteDraftKey("m", "あ")).toBe(quoteDraftKey("m", "あ"));
    expect(quoteDraftKey("m", "あ")).not.toBe(quoteDraftKey("m", "い"));
  });
});

test("Wiki のタスク・スコープと分岐元の会話を分離して、画像と本文を明示的に破棄する", () => {
  const storage = memoryStorage();
  const wiki = wikiDraftKey("t1", "page", true);
  const branch = branchComposerDraftKey("parent1", "answer");
  const image = {
    id: "image-1",
    filename: "sample.png",
    mediaType: "image/png",
    url: "data:image/png;base64,YQ==",
  };
  expect(persistDraftImages(wiki, [image], storage)).toBe(true);
  saveDraft(wiki, { text: "question", cursor: 8 }, storage);
  expect(hasDraft(wiki, storage)).toBe(true);
  expect(hasDraft(wikiDraftKey("t2", "page", true), storage)).toBe(false);
  expect(hasDraft(wikiDraftKey("t1", "page", false), storage)).toBe(false);
  expect(parseDraftImages(storage.getItem(IMAGE_DRAFT_PREFIX + wiki))).toEqual([
    image,
  ]);
  expect(persistDraftImages(branch, [image], storage)).toBe(true);
  expect(hasDraft(branch, storage)).toBe(true);
  expect(hasDraft(branchComposerDraftKey("parent2", "answer"), storage)).toBe(
    false,
  );
  saveDraft(wiki, { text: " ", cursor: 1 }, storage);
  expect(hasDraft(wiki, storage)).toBe(true);
  clearDraft(wiki, storage);
  expect(hasDraft(wiki, storage)).toBe(false);
  expect(hasDraft(branch, storage)).toBe(true);
});

test("容量の上限を超えた画像は以前の版を残さず保存を拒否する", () => {
  const storage = memoryStorage();
  const key = chatDraftKey("large");
  const image = {
    id: "image",
    filename: "sample.png",
    mediaType: "image/png",
    url: "data:image/png;base64,YQ==",
  };
  expect(persistDraftImages(key, [image], storage)).toBe(true);
  expect(
    persistDraftImages(
      key,
      [
        {
          ...image,
          url: "data:image/png;base64," + "A".repeat(2 * 1024 * 1024),
        },
      ],
      storage,
    ),
  ).toBe(false);
  expect(storage.getItem(IMAGE_DRAFT_PREFIX + key)).toBeNull();
});
