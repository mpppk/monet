/** タスクを展開したときに最初に出すスレッドの件数。「もっと見る」でもこの件数ずつ足す。 */
export const TASK_THREADS_STEP = 5;

/**
 * 並び順を変えずに、先頭から最大 limit 件を選ぶ。
 * 開いているもの（isOpen）が範囲の外にあれば、件数は増やさず、末尾側の行に代えて出す。
 */
export const limitThreads = <T>(
  items: readonly T[],
  limit: number,
  isOpen: (item: T) => boolean,
): T[] => {
  if (items.length <= limit) return [...items];
  const open = items.filter(isOpen).slice(0, limit);
  const shown = new Set(open);
  for (const item of items) {
    if (shown.size >= limit) break;
    shown.add(item);
  }
  return items.filter((item) => shown.has(item));
};
