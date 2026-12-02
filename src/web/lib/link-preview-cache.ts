import type { LinkPreview } from "../../links/preview.ts";
import type { ApiClient } from "./orpc.ts";

export type LinkPreviewResult =
  | { status: "ready"; preview: LinkPreview }
  | { status: "unavailable" };

const SUCCESS_TTL_MS = 5 * 60_000;
const FAILURE_TTL_MS = 30_000;

type CacheEntry = {
  result: LinkPreviewResult;
  expiresAt: number;
};

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<LinkPreviewResult>>();

/** 短時間キャッシュから即座にプレビューを引く（無ければ undefined）。 */
export const peekLinkPreview = (
  url: string,
  now: number = Date.now(),
): LinkPreviewResult | undefined => {
  const entry = cache.get(url);
  if (entry === undefined) return undefined;
  if (entry.expiresAt <= now) {
    cache.delete(url);
    return undefined;
  }
  return entry.result;
};

/** 関連リンクのプレビューを取得する（短時間キャッシュ・同時リクエスト統合付き。#405）。 */
export const loadLinkPreview = async (
  api: ApiClient,
  url: string,
): Promise<LinkPreviewResult> => {
  const cached = peekLinkPreview(url);
  if (cached !== undefined) return cached;
  const existing = inflight.get(url);
  if (existing !== undefined) return existing;

  const promise = api.links
    .preview({ url })
    .then(
      (res): LinkPreviewResult =>
        res.ok
          ? { status: "ready", preview: res.preview }
          : { status: "unavailable" },
    )
    .catch((): LinkPreviewResult => ({ status: "unavailable" }));

  inflight.set(url, promise);
  try {
    const result = await promise;
    cache.set(url, {
      result,
      expiresAt:
        Date.now() +
        (result.status === "ready" ? SUCCESS_TTL_MS : FAILURE_TTL_MS),
    });
    return result;
  } finally {
    inflight.delete(url);
  }
};

/** テスト用: クライアント側のプレビューキャッシュを空にする。 */
export const clearLinkPreviewCache = () => {
  cache.clear();
  inflight.clear();
};
