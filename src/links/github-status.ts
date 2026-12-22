import { existsSync } from "node:fs";
import {
  type GitHubItemRef,
  type GitHubItemStatus,
  gitHubItemKey,
  parseGitHubItemUrl,
} from "./github.ts";

const GRAPHQL_ENDPOINT = "https://api.github.com/graphql";
const REST_API_BASE = "https://api.github.com";
const USER_AGENT = "monet-github-status/1.0";

const DEFAULT_OPEN_TTL_MS = 60_000;
const DEFAULT_CLOSED_TTL_MS = 3 * 60_000;
const DEFAULT_FAILURE_TTL_MS = 60_000;
const DEFAULT_TIMEOUT_MS = 8_000;
const DEFAULT_RATE_LIMIT_BACKOFF_MS = 60_000;
const MAX_RATE_LIMIT_BACKOFF_MS = 15 * 60_000;
const MAX_CACHE_ENTRIES = 1_000;
const GRAPHQL_BATCH_SIZE = 25;
const REST_CONCURRENCY = 5;

const TOKEN_TTL_MS = 10 * 60_000;
const MISSING_TOKEN_TTL_MS = 5 * 60_000;
const GH_TOKEN_TIMEOUT_MS = 3_000;

const COMMON_GH_PATHS = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh"];

export type GitHubTokenProvider = {
  get: () => Promise<string | null>;
  invalidate: () => void;
};

const findGhBinary = (
  which: (command: string) => string | null,
  exists: (path: string) => boolean,
): string | null => {
  const fromPath = which("gh");
  if (fromPath !== null) return fromPath;
  for (const candidate of COMMON_GH_PATHS) {
    if (exists(candidate)) return candidate;
  }
  return null;
};

const runGhAuthToken = async (
  ghPath: string,
  env: Record<string, string | undefined>,
  timeoutMs: number,
): Promise<string | null> => {
  let proc: ReturnType<typeof Bun.spawn> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    proc = Bun.spawn([ghPath, "auth", "token", "--hostname", "github.com"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { ...env, GH_PROMPT_DISABLED: "1" },
    });
    const exited = proc.exited;
    const stdout = proc.stdout;
    if (stdout === undefined || typeof stdout === "number") return null;
    const output = await Promise.race([
      (async () => {
        const text = await new Response(stdout).text();
        const code = await exited;
        return code === 0 ? text.trim() : null;
      })(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => {
          proc?.kill();
          resolve(null);
        }, timeoutMs);
      }),
    ]);
    return output !== null && output !== "" ? output : null;
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

/**
 * GitHub API 用のトークンを取得し、短時間キャッシュする。
 * `GH_TOKEN` / `GITHUB_TOKEN` を優先し、無ければ `gh auth token --hostname github.com` を使う。
 */
export const createGitHubTokenProvider = (deps?: {
  env?: Record<string, string | undefined>;
  which?: (command: string) => string | null;
  exists?: (path: string) => boolean;
  readGhToken?: (ghPath: string) => Promise<string | null>;
  now?: () => number;
}): GitHubTokenProvider => {
  const env = deps?.env ?? process.env;
  const which = deps?.which ?? ((cmd) => Bun.which(cmd));
  const exists = deps?.exists ?? existsSync;
  const now = deps?.now ?? (() => Date.now());
  const readGhToken =
    deps?.readGhToken ??
    ((ghPath) => runGhAuthToken(ghPath, env, GH_TOKEN_TIMEOUT_MS));

  let cached: { token: string | null; expiresAt: number } | undefined;
  let inflight: Promise<string | null> | undefined;

  return {
    get: async () => {
      const fromEnv = (env.GH_TOKEN ?? env.GITHUB_TOKEN)?.trim();
      if (fromEnv !== undefined && fromEnv !== "") return fromEnv;

      if (cached !== undefined && cached.expiresAt > now()) {
        return cached.token;
      }
      if (inflight !== undefined) return inflight;

      inflight = (async () => {
        const ghPath = findGhBinary(which, exists);
        const token = ghPath === null ? null : await readGhToken(ghPath);
        cached = {
          token,
          expiresAt:
            now() + (token !== null ? TOKEN_TTL_MS : MISSING_TOKEN_TTL_MS),
        };
        return token;
      })();

      try {
        return await inflight;
      } finally {
        inflight = undefined;
      }
    },
    invalidate: () => {
      cached = undefined;
    },
  };
};

type GraphQLItemNode = {
  __typename?: unknown;
  state?: unknown;
  isDraft?: unknown;
  stateReason?: unknown;
};

/** GraphQL の `issueOrPullRequest` ノードから状態を取り出す。 */
export const parseGraphQLItemNode = (
  node: unknown,
): GitHubItemStatus | null => {
  if (node === null || typeof node !== "object") return null;
  const { __typename, state, isDraft, stateReason } = node as GraphQLItemNode;
  if (__typename === "PullRequest") {
    if (state === "MERGED") return { kind: "pull", state: "merged" };
    if (state === "CLOSED") return { kind: "pull", state: "closed" };
    if (state === "OPEN") {
      return { kind: "pull", state: isDraft === true ? "draft" : "open" };
    }
    return null;
  }
  if (__typename === "Issue") {
    if (state === "OPEN") return { kind: "issue", state: "open" };
    if (state === "CLOSED") {
      return {
        kind: "issue",
        state: stateReason === "NOT_PLANNED" ? "not_planned" : "closed",
      };
    }
    return null;
  }
  return null;
};

type RestIssuePayload = {
  state?: unknown;
  state_reason?: unknown;
  draft?: unknown;
  pull_request?: { merged_at?: unknown } | null;
};

/** REST API `/repos/{owner}/{repo}/issues/{number}` の応答から状態を取り出す。 */
export const parseRestIssuePayload = (
  payload: unknown,
): GitHubItemStatus | null => {
  if (payload === null || typeof payload !== "object") return null;
  const { state, state_reason, draft, pull_request } =
    payload as RestIssuePayload;
  if (pull_request !== null && typeof pull_request === "object") {
    if (
      typeof pull_request.merged_at === "string" &&
      pull_request.merged_at !== ""
    ) {
      return { kind: "pull", state: "merged" };
    }
    if (state === "closed") return { kind: "pull", state: "closed" };
    if (state === "open") {
      return { kind: "pull", state: draft === true ? "draft" : "open" };
    }
    return null;
  }
  if (state === "open") return { kind: "issue", state: "open" };
  if (state === "closed") {
    return {
      kind: "issue",
      state: state_reason === "not_planned" ? "not_planned" : "closed",
    };
  }
  return null;
};

const rateLimitResetMs = (
  headers: Headers,
  nowMs: number,
): number | undefined => {
  const retryAfter = headers.get("retry-after");
  if (retryAfter !== null) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds > 0) {
      return nowMs + Math.min(seconds * 1_000, MAX_RATE_LIMIT_BACKOFF_MS);
    }
  }
  if (headers.get("x-ratelimit-remaining") === "0") {
    const resetSec = Number(headers.get("x-ratelimit-reset"));
    if (Number.isFinite(resetSec) && resetSec > 0) {
      const waitMs = Math.max(
        DEFAULT_RATE_LIMIT_BACKOFF_MS,
        Math.min(resetSec * 1_000 - nowMs, MAX_RATE_LIMIT_BACKOFF_MS),
      );
      return nowMs + waitMs;
    }
    return nowMs + DEFAULT_RATE_LIMIT_BACKOFF_MS;
  }
  return undefined;
};

const isTerminalState = (status: GitHubItemStatus): boolean =>
  status.state === "merged" ||
  status.state === "closed" ||
  status.state === "not_planned";

const buildGraphQLRequest = (
  items: readonly GitHubItemRef[],
): { query: string; variables: Record<string, string | number> } => {
  const varDecls: string[] = [];
  const fields: string[] = [];
  const variables: Record<string, string | number> = {};
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (item === undefined) continue;
    varDecls.push(`$o${i}: String!`, `$r${i}: String!`, `$n${i}: Int!`);
    fields.push(
      `i${i}: repository(owner: $o${i}, name: $r${i}) { issueOrPullRequest(number: $n${i}) { __typename ... on PullRequest { state isDraft } ... on Issue { state stateReason } } }`,
    );
    variables[`o${i}`] = item.owner;
    variables[`r${i}`] = item.repo;
    variables[`n${i}`] = item.number;
  }
  return {
    query: `query(${varDecls.join(", ")}) { ${fields.join(" ")} }`,
    variables,
  };
};

export type GitHubStatusService = (
  urls: readonly string[],
) => Promise<Record<string, GitHubItemStatus | null>>;

/**
 * GitHub の PR / Issue URL 群の状態（Open / Draft / Merged / Closed）を取得し、短時間キャッシュするサービス。
 * - トークン（`GH_TOKEN` / `GITHUB_TOKEN` / `gh auth token`）があれば GraphQL でまとめて取得する（プライベートリポジトリ対応）
 * - トークンが無ければ REST API で公開リポジトリを取得する
 * - 同じ PR / Issue への同時リクエストは 1 回にまとめる
 */
export const createGitHubStatusService = (deps?: {
  fetch?: (url: string, init?: RequestInit) => Promise<Response>;
  tokenProvider?: GitHubTokenProvider;
  openTtlMs?: number;
  closedTtlMs?: number;
  failureTtlMs?: number;
  timeoutMs?: number;
  now?: () => number;
}): GitHubStatusService => {
  const fetchFn = deps?.fetch ?? ((url, init) => fetch(url, init));
  const tokenProvider = deps?.tokenProvider ?? createGitHubTokenProvider();
  const openTtlMs = deps?.openTtlMs ?? DEFAULT_OPEN_TTL_MS;
  const closedTtlMs = deps?.closedTtlMs ?? DEFAULT_CLOSED_TTL_MS;
  const failureTtlMs = deps?.failureTtlMs ?? DEFAULT_FAILURE_TTL_MS;
  const timeoutMs = deps?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now = deps?.now ?? (() => Date.now());

  const cache = new Map<
    string,
    { status: GitHubItemStatus | null; expiresAt: number }
  >();
  const inflight = new Map<string, Promise<GitHubItemStatus | null>>();
  let rateLimitedUntil = 0;

  const setCache = (key: string, status: GitHubItemStatus | null) => {
    if (cache.size >= MAX_CACHE_ENTRIES && !cache.has(key)) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    const ttl =
      status === null
        ? failureTtlMs
        : isTerminalState(status)
          ? closedTtlMs
          : openTtlMs;
    cache.set(key, { status, expiresAt: now() + ttl });
  };

  const fetchBatchViaGraphQL = async (
    items: readonly GitHubItemRef[],
    token: string,
  ): Promise<
    | { ok: true; results: Map<string, GitHubItemStatus | null> }
    | { ok: false; unauthorized: boolean }
  > => {
    const results = new Map<string, GitHubItemStatus | null>();
    for (let offset = 0; offset < items.length; offset += GRAPHQL_BATCH_SIZE) {
      const chunk = items.slice(offset, offset + GRAPHQL_BATCH_SIZE);
      const { query, variables } = buildGraphQLRequest(chunk);
      let response: Response;
      try {
        response = await fetchFn(GRAPHQL_ENDPOINT, {
          method: "POST",
          headers: {
            Accept: "application/vnd.github+json",
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
            "User-Agent": USER_AGENT,
          },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return { ok: false, unauthorized: false };
      }
      if (response.status === 401) {
        return { ok: false, unauthorized: true };
      }
      if (response.status === 403 || response.status === 429) {
        const until = rateLimitResetMs(response.headers, now());
        if (until !== undefined) rateLimitedUntil = until;
        return { ok: false, unauthorized: false };
      }
      if (!response.ok) {
        return { ok: false, unauthorized: false };
      }
      let json: unknown;
      try {
        json = await response.json();
      } catch {
        return { ok: false, unauthorized: false };
      }
      const data =
        json !== null && typeof json === "object"
          ? (json as { data?: Record<string, unknown> }).data
          : undefined;
      for (let i = 0; i < chunk.length; i++) {
        const item = chunk[i];
        if (item === undefined) continue;
        const repoNode = data?.[`i${i}`];
        const itemNode =
          repoNode !== null && typeof repoNode === "object"
            ? (repoNode as { issueOrPullRequest?: unknown }).issueOrPullRequest
            : undefined;
        results.set(gitHubItemKey(item), parseGraphQLItemNode(itemNode));
      }
    }
    return { ok: true, results };
  };

  const fetchBatchViaRest = async (
    items: readonly GitHubItemRef[],
    token: string | null,
  ): Promise<Map<string, GitHubItemStatus | null>> => {
    const results = new Map<string, GitHubItemStatus | null>();
    let index = 0;
    const worker = async () => {
      while (index < items.length) {
        const item = items[index++];
        if (item === undefined) break;
        const key = gitHubItemKey(item);
        if (rateLimitedUntil > now()) {
          results.set(key, null);
          continue;
        }
        try {
          const url = `${REST_API_BASE}/repos/${encodeURIComponent(item.owner)}/${encodeURIComponent(item.repo)}/issues/${item.number}`;
          const headers: Record<string, string> = {
            Accept: "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": USER_AGENT,
          };
          if (token !== null) headers.Authorization = `Bearer ${token}`;
          const response = await fetchFn(url, {
            headers,
            signal: AbortSignal.timeout(timeoutMs),
          });
          if (response.status === 403 || response.status === 429) {
            const until = rateLimitResetMs(response.headers, now());
            if (until !== undefined) rateLimitedUntil = until;
            results.set(key, null);
            continue;
          }
          if (!response.ok) {
            results.set(key, null);
            continue;
          }
          const payload = await response.json();
          results.set(key, parseRestIssuePayload(payload));
        } catch {
          results.set(key, null);
        }
      }
    };
    const workers = Array.from(
      { length: Math.min(REST_CONCURRENCY, items.length) },
      () => worker(),
    );
    await Promise.all(workers);
    return results;
  };

  const fetchBatch = async (
    items: readonly GitHubItemRef[],
  ): Promise<Map<string, GitHubItemStatus | null>> => {
    if (items.length === 0) return new Map();
    if (rateLimitedUntil > now()) {
      return new Map(items.map((item) => [gitHubItemKey(item), null]));
    }
    let token = await tokenProvider.get();
    if (token !== null) {
      const first = await fetchBatchViaGraphQL(items, token);
      if (first.ok) return first.results;
      if (first.unauthorized) {
        tokenProvider.invalidate();
        const refreshed = await tokenProvider.get();
        if (refreshed !== null && refreshed !== token) {
          token = refreshed;
          const retry = await fetchBatchViaGraphQL(items, token);
          if (retry.ok) return retry.results;
        }
        // トークンが無効なままなら未認証 REST で公開リポジトリを試す
        return fetchBatchViaRest(items, null);
      }
      // レート制限や一時エラー時は未認証フォールバックをせず終了
      return new Map(items.map((item) => [gitHubItemKey(item), null]));
    }
    return fetchBatchViaRest(items, null);
  };

  return async (urls) => {
    const parsedByKey = new Map<string, GitHubItemRef>();
    for (const url of urls) {
      const ref = parseGitHubItemUrl(url);
      if (ref === undefined) continue;
      const key = gitHubItemKey(ref);
      if (!parsedByKey.has(key)) parsedByKey.set(key, ref);
    }
    if (parsedByKey.size === 0) return {};

    const output: Record<string, GitHubItemStatus | null> = {};
    const pendingPromises = new Map<string, Promise<GitHubItemStatus | null>>();
    const toFetch: GitHubItemRef[] = [];

    for (const [key, ref] of parsedByKey) {
      const cached = cache.get(key);
      if (cached !== undefined && cached.expiresAt > now()) {
        output[key] = cached.status;
        continue;
      }
      const existing = inflight.get(key);
      if (existing !== undefined) {
        pendingPromises.set(key, existing);
        continue;
      }
      toFetch.push(ref);
    }

    if (toFetch.length > 0) {
      const resolvers = new Map<
        string,
        (value: GitHubItemStatus | null) => void
      >();
      for (const ref of toFetch) {
        const key = gitHubItemKey(ref);
        const promise = new Promise<GitHubItemStatus | null>((resolve) => {
          resolvers.set(key, resolve);
        });
        inflight.set(key, promise);
        pendingPromises.set(key, promise);
      }

      try {
        const fetched = await fetchBatch(toFetch);
        for (const ref of toFetch) {
          const key = gitHubItemKey(ref);
          const status = fetched.get(key) ?? null;
          setCache(key, status);
          resolvers.get(key)?.(status);
        }
      } catch {
        for (const ref of toFetch) {
          const key = gitHubItemKey(ref);
          setCache(key, null);
          resolvers.get(key)?.(null);
        }
      } finally {
        for (const ref of toFetch) {
          inflight.delete(gitHubItemKey(ref));
        }
      }
    }

    for (const [key, promise] of pendingPromises) {
      output[key] = await promise;
    }

    return output;
  };
};
