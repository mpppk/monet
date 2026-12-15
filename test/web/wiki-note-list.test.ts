import { describe, expect, test } from "bun:test";
import {
  isWikiNoteListVisible,
  loadWikiNoteListOpen,
  parseWikiNoteListOpen,
  saveWikiNoteListOpen,
} from "../../src/web/lib/wiki-note-list.ts";

describe("wiki-note-list", () => {
  test("既定では折りたたみ（false）として解釈する", () => {
    expect(parseWikiNoteListOpen(null)).toBe(false);
    expect(parseWikiNoteListOpen(undefined)).toBe(false);
    expect(parseWikiNoteListOpen("")).toBe(false);
    expect(parseWikiNoteListOpen("0")).toBe(false);
    expect(parseWikiNoteListOpen("true")).toBe(false);
    expect(parseWikiNoteListOpen("1")).toBe(true);
  });

  test("localStorage に開閉状態を保存・読み込みでき、例外時は false にフォールバックする", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(loadWikiNoteListOpen(storage)).toBe(false);

    saveWikiNoteListOpen(true, storage);
    expect(loadWikiNoteListOpen(storage)).toBe(true);

    saveWikiNoteListOpen(false, storage);
    expect(loadWikiNoteListOpen(storage)).toBe(false);

    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(loadWikiNoteListOpen(broken)).toBe(false);
    expect(() => saveWikiNoteListOpen(true, broken)).not.toThrow();
  });

  test("ノート未選択時は常に表示し、ノートを開いているときは開閉状態に従う", () => {
    expect(isWikiNoteListVisible(undefined, false)).toBe(true);
    expect(isWikiNoteListVisible(undefined, true)).toBe(true);
    expect(isWikiNoteListVisible("page-1", false)).toBe(false);
    expect(isWikiNoteListVisible("page-1", true)).toBe(true);
  });
});
