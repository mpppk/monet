/** 関係図の線の名前を、いつ表示するか。テーマと同じく、ブラウザごとに保存する。 */

import { useSyncExternalStore } from "react";

/** always: 常に表示。active: 線をホバー中か、選択中だけ表示。 */
export type RelationEdgeLabels = "always" | "active";

const STORAGE_KEY = "monet.relationEdgeLabels";

export const loadRelationEdgeLabels = (
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): RelationEdgeLabels => {
  try {
    return storage?.getItem(STORAGE_KEY) === "active" ? "active" : "always";
  } catch {
    return "always";
  }
};

let current: RelationEdgeLabels | undefined;
const listeners = new Set<() => void>();
const snapshot = () => {
  current ??= loadRelationEdgeLabels();
  return current;
};
const emit = () => {
  for (const listener of listeners) listener();
};
/** ほかのタブで変えた設定も反映する。key が null なのは全消去のとき。 */
const onStorage = ({ key }: StorageEvent) => {
  if (key !== STORAGE_KEY && key !== null) return;
  current = loadRelationEdgeLabels();
  emit();
};
const subscribe = (listener: () => void) => {
  if (listeners.size === 0) {
    window.addEventListener("storage", onStorage);
    // 図も設定も開いていない間に、ほかのタブで変えた分を読み直す
    current = loadRelationEdgeLabels();
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
};

/** 設定を変える。開いている関係図にもすぐ反映する。 */
export const setRelationEdgeLabels = (
  value: RelationEdgeLabels,
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
) => {
  current = value;
  try {
    storage?.setItem(STORAGE_KEY, value);
  } catch {
    // 覚えられなくても、開いている間は切り替えられる
  }
  emit();
};

export const useRelationEdgeLabels = (): RelationEdgeLabels =>
  useSyncExternalStore(subscribe, snapshot);
