/** Wiki のノート画面で、左側のノート一覧を開いているか（#845）。 */

const STORAGE_KEY = "monet.wikiNoteListOpen";

/** 保存した開閉状態。未保存・読めないときは false（既定は折りたたみ）。 */
export const parseWikiNoteListOpen = (
  value: string | null | undefined,
): boolean => value === "1";

export const loadWikiNoteListOpen = (
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): boolean => {
  try {
    return parseWikiNoteListOpen(storage?.getItem(STORAGE_KEY));
  } catch {
    return false;
  }
};

export const saveWikiNoteListOpen = (
  open: boolean,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
) => {
  try {
    storage?.setItem(STORAGE_KEY, open ? "1" : "0");
  } catch {
    // 覚えられなくても開閉はできる
  }
};

/** ノート未選択（一覧画面）のときは常に表示し、ノートを開いているときは開閉状態に従う。 */
export const isWikiNoteListVisible = (
  pageId: string | undefined,
  open: boolean,
): boolean => pageId === undefined || open;
