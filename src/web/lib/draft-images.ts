import {
  checkImagePart,
  MAX_IMAGES_PER_MESSAGE,
} from "../../chat/attachments.ts";
import { markVolatileDraft } from "./draft-safety.ts";
import type { ImageAttachment } from "./image.ts";

export const IMAGE_DRAFT_PREFIX = "monet.draft.images:";
/** data URL は大きくなりやすい。ブラウザ保存領域を過度に消費しない。 */
const MAX_PERSISTED_CHARS = 2 * 1024 * 1024;
export type DraftImages = {
  images: ImageAttachment[];
  loading: number;
  persisted: boolean;
};
const EMPTY: DraftImages = { images: [], loading: 0, persisted: true };
export const emptyDraftImages = () => EMPTY;
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const storage = (): StorageLike | undefined => {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
};

export const parseDraftImages = (
  raw: string | null | undefined,
): ImageAttachment[] => {
  try {
    const value: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(value)) return [];
    return value
      .filter(
        (item): item is ImageAttachment =>
          item !== null &&
          typeof item === "object" &&
          typeof item.id === "string" &&
          typeof item.filename === "string" &&
          typeof item.mediaType === "string" &&
          typeof item.url === "string" &&
          checkImagePart(item) === undefined,
      )
      .slice(0, MAX_IMAGES_PER_MESSAGE);
  } catch {
    return [];
  }
};

const drafts = new Map<string, DraftImages>();
const listeners = new Map<string, Set<() => void>>();
let listening = false;
const notify = (key: string) => {
  for (const callback of listeners.get(key) ?? []) callback();
};
const storeKey = (key: string) => IMAGE_DRAFT_PREFIX + key;
const readPersisted = (key: string, source = storage()): ImageAttachment[] => {
  try {
    return parseDraftImages(source?.getItem(storeKey(key)));
  } catch {
    return [];
  }
};

export const readDraftImages = (key: string): DraftImages => {
  const found = drafts.get(key);
  if (found !== undefined) return found;
  const images = readPersisted(key);
  const next = images.length === 0 ? EMPTY : { ...EMPTY, images };
  drafts.set(key, next);
  return next;
};

/** 容量超過はメモリのみ保持。古い版を復元しないよう保存済み画像は消す。 */
export const persistDraftImages = (
  key: string,
  images: readonly ImageAttachment[],
  target = storage(),
): boolean => {
  try {
    if (target === undefined) return images.length === 0;
    if (images.length === 0) {
      target.removeItem(storeKey(key));
      return true;
    }
    const value = JSON.stringify(images);
    if (value.length <= MAX_PERSISTED_CHARS) {
      target.setItem(storeKey(key), value);
      return true;
    }
  } catch {
    // メモリに残して編集を続けられるようにする。
  }
  try {
    target?.removeItem(storeKey(key));
  } catch {
    /* 保存領域が使えない。 */
  }
  return false;
};

const setState = (key: string, state: DraftImages) => {
  drafts.set(key, state);
  markVolatileDraft(storeKey(key), !state.persisted || state.loading > 0);
  notify(key);
};
export const updateDraftImages = (
  key: string,
  edit: (current: ImageAttachment[]) => ImageAttachment[],
) => {
  const current = readDraftImages(key);
  const images = edit(current.images);
  setState(key, {
    ...current,
    images,
    persisted: persistDraftImages(key, images),
  });
};
export const changeDraftImageLoading = (key: string, delta: number) => {
  const current = readDraftImages(key);
  setState(key, { ...current, loading: Math.max(0, current.loading + delta) });
};
export const clearDraftImages = (key: string, target = storage()) => {
  if (target !== storage()) {
    persistDraftImages(key, [], target);
    return;
  }
  updateDraftImages(key, () => []);
};
export const hasDraftImages = (key: string, target = storage()) =>
  target === storage()
    ? readDraftImages(key).images.length > 0 || readDraftImages(key).loading > 0
    : readPersisted(key, target).length > 0;

export const subscribeDraftImages = (key: string, callback: () => void) => {
  if (!listening && typeof window !== "undefined") {
    listening = true;
    window.addEventListener("storage", (event) => {
      if (event.key === null || !event.key.startsWith(IMAGE_DRAFT_PREFIX))
        return;
      const id = event.key.slice(IMAGE_DRAFT_PREFIX.length);
      const current = drafts.get(id);
      // 読み込み中または保存できなかったこの画面の下書きを上書きしない。
      if (current?.loading || current?.persisted === false) return;
      setState(id, { ...EMPTY, images: parseDraftImages(event.newValue) });
    });
  }
  const subscribers = listeners.get(key) ?? new Set();
  subscribers.add(callback);
  listeners.set(key, subscribers);
  return () => {
    subscribers.delete(callback);
    if (subscribers.size === 0) listeners.delete(key);
  };
};
