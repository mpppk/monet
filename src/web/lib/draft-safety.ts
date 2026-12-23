/**
 * 保存領域の制限でメモリにしか保持できない下書き、または読み込み中の画像がある間だけ、
 * ブラウザを離れるときに確認する。アプリ内の移動では内容を保持する。
 */
const volatile = new Set<string>();
const beforeUnload = (event: BeforeUnloadEvent) => {
  event.preventDefault();
  event.returnValue = "";
};
export const markVolatileDraft = (id: string, present: boolean) => {
  if (typeof window === "undefined") return;
  const wasEmpty = volatile.size === 0;
  if (present) volatile.add(id);
  else volatile.delete(id);
  if (wasEmpty && volatile.size > 0)
    window.addEventListener("beforeunload", beforeUnload);
  else if (!wasEmpty && volatile.size === 0)
    window.removeEventListener("beforeunload", beforeUnload);
};
