export type RecentThreadEntry = {
  groupId: string;
  chatId: string;
  openedAt: number;
};

export const RECENT_THREADS_STORAGE_KEY = "monet.recentThreads.v1";
export const MAX_RECENT_THREADS = 30;

const isRecentThreadEntry = (value: unknown): value is RecentThreadEntry => {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.groupId === "string" &&
    record.groupId.length > 0 &&
    typeof record.chatId === "string" &&
    record.chatId.length > 0 &&
    typeof record.openedAt === "number" &&
    Number.isFinite(record.openedAt)
  );
};

export const loadRecentThreads = (
  storage: Pick<Storage, "getItem"> | undefined = globalThis.localStorage,
): RecentThreadEntry[] => {
  if (storage === undefined) return [];
  try {
    const raw = storage.getItem(RECENT_THREADS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const entries: RecentThreadEntry[] = [];
    for (const item of parsed) {
      if (!isRecentThreadEntry(item) || seen.has(item.groupId)) continue;
      seen.add(item.groupId);
      entries.push(item);
      if (entries.length >= MAX_RECENT_THREADS) break;
    }
    return entries;
  } catch {
    return [];
  }
};

export const saveRecentThreads = (
  entries: readonly RecentThreadEntry[],
  storage: Pick<Storage, "setItem"> | undefined = globalThis.localStorage,
): void => {
  if (storage === undefined) return;
  try {
    storage.setItem(
      RECENT_THREADS_STORAGE_KEY,
      JSON.stringify(entries.slice(0, MAX_RECENT_THREADS)),
    );
  } catch {
    // プライベートブラウジングや容量上限で書けないときは無視する
  }
};

/** スレッドを開いた記録を先頭に積み、同じ groupId の古い履歴を重複排除する。 */
export const recordRecentThread = (
  entries: readonly RecentThreadEntry[],
  entry: { groupId: string; chatId: string; openedAt?: number },
  limit = MAX_RECENT_THREADS,
): RecentThreadEntry[] => {
  if (entry.groupId === "" || entry.chatId === "") return [...entries];
  const next: RecentThreadEntry = {
    groupId: entry.groupId,
    chatId: entry.chatId,
    openedAt: entry.openedAt ?? Date.now(),
  };
  return [
    next,
    ...entries.filter((item) => item.groupId !== entry.groupId),
  ].slice(0, limit);
};

/** もう存在しないスレッドを履歴から取り除く。 */
export const pruneRecentThreads = (
  entries: readonly RecentThreadEntry[],
  existingGroupIds: ReadonlySet<string>,
): RecentThreadEntry[] =>
  entries.filter((entry) => existingGroupIds.has(entry.groupId));
