import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
} from "react";
import {
  type GitHubItemStatus,
  gitHubItemKey,
  parseGitHubItemUrl,
} from "../../links/github.ts";

/** サーバへ GitHub の PR / Issue 状態をまとめて問い合わせる関数。 */
export type GitHubStatusFetcher = (
  urls: string[],
) => Promise<Record<string, GitHubItemStatus | null>>;

export const GitHubStatusContext = createContext<
  GitHubStatusFetcher | undefined
>(undefined);

type CacheEntry = {
  status: GitHubItemStatus | null;
  fetchedAt: number;
  expiresAt: number;
};

const OPEN_TTL_MS = 60_000;
const CLOSED_TTL_MS = 3 * 60_000;
const FAILURE_TTL_MS = 60_000;
const FOCUS_REVALIDATE_AFTER_MS = 30_000;
const BATCH_DELAY_MS = 20;
const MAX_BATCH_SIZE = 50;
const MAX_CACHE_ENTRIES = 1_000;

const cache = new Map<string, CacheEntry>();
const inflight = new Set<string>();
const pending = new Map<
  string,
  { url: string; fetcher: GitHubStatusFetcher }
>();
const listeners = new Map<string, Set<() => void>>();
const activeFetchers = new Map<
  string,
  { url: string; fetcher: GitHubStatusFetcher }
>();

let flushTimer: ReturnType<typeof setTimeout> | undefined;
let windowListenersAttached = false;
let totalListenerCount = 0;

const isTerminalState = (status: GitHubItemStatus): boolean =>
  status.state === "merged" ||
  status.state === "closed" ||
  status.state === "not_planned";

const notify = (key: string) => {
  const subs = listeners.get(key);
  if (subs === undefined) return;
  for (const listener of subs) {
    listener();
  }
};

const writeCache = (
  key: string,
  status: GitHubItemStatus | null,
  nowMs: number,
) => {
  const prev = cache.get(key);
  if (cache.size >= MAX_CACHE_ENTRIES && prev === undefined) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  const ttl =
    status === null
      ? FAILURE_TTL_MS
      : isTerminalState(status)
        ? CLOSED_TTL_MS
        : OPEN_TTL_MS;
  const unchanged =
    prev !== undefined &&
    prev.status?.kind === status?.kind &&
    prev.status?.state === status?.state;
  cache.set(key, {
    status: unchanged ? prev.status : status,
    fetchedAt: nowMs,
    expiresAt: nowMs + ttl,
  });
  if (!unchanged) notify(key);
};

const flushPending = () => {
  flushTimer = undefined;
  if (pending.size === 0) return;

  const grouped = new Map<
    GitHubStatusFetcher,
    Array<{ key: string; url: string }>
  >();
  for (const [key, item] of pending) {
    let bucket = grouped.get(item.fetcher);
    if (bucket === undefined) {
      bucket = [];
      grouped.set(item.fetcher, bucket);
    }
    bucket.push({ key, url: item.url });
  }
  pending.clear();

  for (const [fetcher, entries] of grouped) {
    for (let offset = 0; offset < entries.length; offset += MAX_BATCH_SIZE) {
      const batch = entries.slice(offset, offset + MAX_BATCH_SIZE);
      for (const entry of batch) inflight.add(entry.key);
      void fetcher(batch.map((entry) => entry.url))
        .then((response) => {
          const nowMs = Date.now();
          for (const entry of batch) {
            writeCache(entry.key, response[entry.key] ?? null, nowMs);
          }
        })
        .catch(() => {
          const nowMs = Date.now();
          for (const entry of batch) {
            const existing = cache.get(entry.key);
            // 再検証時のネットワーク一時失敗では既存の表示を残す
            if (existing?.status != null) {
              cache.set(entry.key, {
                ...existing,
                fetchedAt: nowMs,
                expiresAt: nowMs + FAILURE_TTL_MS,
              });
            } else {
              writeCache(entry.key, null, nowMs);
            }
          }
        })
        .finally(() => {
          for (const entry of batch) inflight.delete(entry.key);
        });
    }
  }
};

const enqueueFetch = (
  key: string,
  url: string,
  fetcher: GitHubStatusFetcher,
  force = false,
) => {
  if (!force) {
    const entry = cache.get(key);
    if (entry !== undefined && entry.expiresAt > Date.now()) return;
  }
  if (inflight.has(key) || pending.has(key)) return;
  pending.set(key, { url, fetcher });
  if (flushTimer === undefined) {
    flushTimer = setTimeout(flushPending, BATCH_DELAY_MS);
  }
};

const revalidateVisible = () => {
  if (typeof document !== "undefined" && document.hidden) return;
  const nowMs = Date.now();
  for (const [key, entry] of activeFetchers) {
    const cached = cache.get(key);
    if (
      cached === undefined ||
      nowMs - cached.fetchedAt >= FOCUS_REVALIDATE_AFTER_MS
    ) {
      enqueueFetch(key, entry.url, entry.fetcher, true);
    }
  }
};

const attachWindowListeners = () => {
  if (windowListenersAttached || typeof window === "undefined") return;
  windowListenersAttached = true;
  window.addEventListener("focus", revalidateVisible);
  document.addEventListener("visibilitychange", revalidateVisible);
};

const detachWindowListeners = () => {
  if (!windowListenersAttached || typeof window === "undefined") return;
  windowListenersAttached = false;
  window.removeEventListener("focus", revalidateVisible);
  document.removeEventListener("visibilitychange", revalidateVisible);
};

const subscribeKey = (key: string, listener: () => void): (() => void) => {
  let subs = listeners.get(key);
  if (subs === undefined) {
    subs = new Set();
    listeners.set(key, subs);
  }
  subs.add(listener);
  totalListenerCount += 1;
  attachWindowListeners();

  return () => {
    subs.delete(listener);
    if (subs.size === 0) {
      listeners.delete(key);
      activeFetchers.delete(key);
    }
    totalListenerCount = Math.max(0, totalListenerCount - 1);
    if (totalListenerCount === 0) detachWindowListeners();
  };
};

const noopSubscribe = () => () => {};

/**
 * GitHub の PR / Issue URL の状態（Open / Draft / Merged / Closed）を返すフック。
 * GitHub の PR / Issue 以外の URL や、取得中・取得不可のときは undefined を返す。
 */
export const useGitHubItemStatus = (
  url: string | undefined,
  options?: { enabled?: boolean },
): GitHubItemStatus | undefined => {
  const ref = parseGitHubItemUrl(url);
  const key = ref === undefined ? undefined : gitHubItemKey(ref);
  const fetcher = useContext(GitHubStatusContext);
  const enabled = options?.enabled ?? true;

  const subscribe = useCallback(
    (onStoreChange: () => void) =>
      key === undefined ? noopSubscribe() : subscribeKey(key, onStoreChange),
    [key],
  );
  const getSnapshot = useCallback(
    () =>
      key === undefined ? undefined : (cache.get(key)?.status ?? undefined),
    [key],
  );

  const status = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (
      key === undefined ||
      url === undefined ||
      fetcher === undefined ||
      !enabled
    ) {
      return;
    }
    activeFetchers.set(key, { url, fetcher });
    enqueueFetch(key, url, fetcher);
  }, [enabled, fetcher, key, url]);

  return status;
};

/** テスト用: キャッシュに指定 URL の状態をあらかじめ入れておく。 */
export const seedGitHubStatusCache = (
  url: string,
  status: GitHubItemStatus | null,
) => {
  const ref = parseGitHubItemUrl(url);
  if (ref === undefined) return;
  writeCache(gitHubItemKey(ref), status, Date.now());
};

/** テスト用: クライアント側の状態キャッシュと待機キューを空にする。 */
export const clearGitHubStatusCache = () => {
  if (flushTimer !== undefined) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  cache.clear();
  inflight.clear();
  pending.clear();
  activeFetchers.clear();
};
