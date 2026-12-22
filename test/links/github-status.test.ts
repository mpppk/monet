import { describe, expect, test } from "bun:test";
import { gitHubItemKey, parseGitHubItemUrl } from "../../src/links/github.ts";
import {
  createGitHubStatusService,
  createGitHubTokenProvider,
  parseGraphQLItemNode,
  parseRestIssuePayload,
} from "../../src/links/github-status.ts";

describe("parseGitHubItemUrl", () => {
  test("GitHub の PR / Issue URL からリポジトリと番号を取り出せる", () => {
    expect(
      parseGitHubItemUrl("https://github.com/mpppk/monet/pull/123"),
    ).toEqual({ owner: "mpppk", repo: "monet", number: 123, kind: "pull" });
    expect(
      parseGitHubItemUrl(
        "https://github.com/mpppk/monet/pull/123/files?w=1#diff-1",
      ),
    ).toEqual({ owner: "mpppk", repo: "monet", number: 123, kind: "pull" });
    expect(
      parseGitHubItemUrl(
        "https://github.com/mpppk/monet/pull/123/commits/abcdef1",
      ),
    ).toEqual({ owner: "mpppk", repo: "monet", number: 123, kind: "pull" });
    expect(
      parseGitHubItemUrl(
        "https://www.github.com/Org.Name/Repo-1/issues/45#issuecomment-999",
      ),
    ).toEqual({
      owner: "Org.Name",
      repo: "Repo-1",
      number: 45,
      kind: "issue",
    });
    expect(
      parseGitHubItemUrl("http://github.com/owner/repo/issues/7/"),
    ).toEqual({ owner: "owner", repo: "repo", number: 7, kind: "issue" });
  });

  test("PR / Issue 以外の URL には反応しない", () => {
    for (const url of [
      undefined,
      "",
      "not-a-url",
      "https://github.com/mpppk/monet",
      "https://github.com/mpppk/monet/pulls",
      "https://github.com/mpppk/monet/issues",
      "https://github.com/mpppk/monet/issues/new",
      "https://github.com/mpppk/monet/pull/0",
      "https://github.com/mpppk/monet/pull/123abc",
      "https://github.com/mpppk/monet/issues/12/extra",
      "https://github.com/mpppk/monet/pull/12/unknown",
      "https://github.com/mpppk/monet/blob/main/README.md",
      "https://gist.github.com/mpppk/123",
      "https://example.com/mpppk/monet/pull/12",
      "mailto:test@github.com",
    ]) {
      expect(parseGitHubItemUrl(url)).toBeUndefined();
    }
  });

  test("キャッシュ用キーは owner/repo を小文字に正規化し PR と Issue で共通になる", () => {
    const pr = parseGitHubItemUrl("https://github.com/Mpppk/Monet/pull/42");
    const issue = parseGitHubItemUrl(
      "https://github.com/mpppk/monet/issues/42",
    );
    expect(pr).toBeDefined();
    expect(issue).toBeDefined();
    if (pr && issue) {
      expect(gitHubItemKey(pr)).toBe("mpppk/monet#42");
      expect(gitHubItemKey(issue)).toBe("mpppk/monet#42");
    }
  });
});

describe("GitHub API 応答のパース", () => {
  test("GraphQL ノードから PR / Issue の状態を判定できる", () => {
    expect(
      parseGraphQLItemNode({
        __typename: "PullRequest",
        state: "OPEN",
        isDraft: false,
      }),
    ).toEqual({ kind: "pull", state: "open" });
    expect(
      parseGraphQLItemNode({
        __typename: "PullRequest",
        state: "OPEN",
        isDraft: true,
      }),
    ).toEqual({ kind: "pull", state: "draft" });
    expect(
      parseGraphQLItemNode({
        __typename: "PullRequest",
        state: "MERGED",
        isDraft: false,
      }),
    ).toEqual({ kind: "pull", state: "merged" });
    expect(
      parseGraphQLItemNode({
        __typename: "PullRequest",
        state: "CLOSED",
        isDraft: false,
      }),
    ).toEqual({ kind: "pull", state: "closed" });
    expect(
      parseGraphQLItemNode({
        __typename: "Issue",
        state: "OPEN",
        stateReason: null,
      }),
    ).toEqual({ kind: "issue", state: "open" });
    expect(
      parseGraphQLItemNode({
        __typename: "Issue",
        state: "CLOSED",
        stateReason: "COMPLETED",
      }),
    ).toEqual({ kind: "issue", state: "closed" });
    expect(
      parseGraphQLItemNode({
        __typename: "Issue",
        state: "CLOSED",
        stateReason: "NOT_PLANNED",
      }),
    ).toEqual({ kind: "issue", state: "not_planned" });
    expect(parseGraphQLItemNode(null)).toBeNull();
  });

  test("REST API 応答から PR / Issue の状態を判定できる", () => {
    expect(
      parseRestIssuePayload({
        state: "open",
        draft: false,
        pull_request: { merged_at: null },
      }),
    ).toEqual({ kind: "pull", state: "open" });
    expect(
      parseRestIssuePayload({
        state: "open",
        draft: true,
        pull_request: { merged_at: null },
      }),
    ).toEqual({ kind: "pull", state: "draft" });
    expect(
      parseRestIssuePayload({
        state: "closed",
        pull_request: { merged_at: "2026-12-01T00:00:00Z" },
      }),
    ).toEqual({ kind: "pull", state: "merged" });
    expect(
      parseRestIssuePayload({
        state: "closed",
        pull_request: { merged_at: null },
      }),
    ).toEqual({ kind: "pull", state: "closed" });
    expect(parseRestIssuePayload({ state: "open" })).toEqual({
      kind: "issue",
      state: "open",
    });
    expect(
      parseRestIssuePayload({ state: "closed", state_reason: "completed" }),
    ).toEqual({ kind: "issue", state: "closed" });
    expect(
      parseRestIssuePayload({ state: "closed", state_reason: "not_planned" }),
    ).toEqual({ kind: "issue", state: "not_planned" });
  });
});

describe("createGitHubTokenProvider", () => {
  test("環境変数を優先し、無ければ gh コマンドから取得してキャッシュする", async () => {
    const envProvider = createGitHubTokenProvider({
      env: { GH_TOKEN: "gh-env-token", GITHUB_TOKEN: "github-env-token" },
      readGhToken: async () => "should-not-be-called",
    });
    expect(await envProvider.get()).toBe("gh-env-token");

    let calls = 0;
    let currentTime = 1_000;
    const ghProvider = createGitHubTokenProvider({
      env: {},
      which: () => "/usr/local/bin/gh",
      readGhToken: async () => {
        calls += 1;
        return `gh-cli-token-${calls}`;
      },
      now: () => currentTime,
    });
    expect(await ghProvider.get()).toBe("gh-cli-token-1");
    expect(await ghProvider.get()).toBe("gh-cli-token-1");
    expect(calls).toBe(1);

    ghProvider.invalidate();
    expect(await ghProvider.get()).toBe("gh-cli-token-2");
    expect(calls).toBe(2);

    currentTime += 11 * 60_000;
    expect(await ghProvider.get()).toBe("gh-cli-token-3");
    expect(calls).toBe(3);
  });
});

describe("createGitHubStatusService", () => {
  test("トークンがあるときは複数 URL を 1 回の GraphQL リクエストでまとめて取得しキャッシュする", async () => {
    let fetchCount = 0;
    let currentTime = 10_000;
    const service = createGitHubStatusService({
      tokenProvider: {
        get: async () => "test-token",
        invalidate: () => {},
      },
      fetch: async (url, init) => {
        fetchCount += 1;
        expect(url).toBe("https://api.github.com/graphql");
        expect(init?.method).toBe("POST");
        const body = JSON.parse(String(init?.body)) as {
          variables: Record<string, string | number>;
        };
        expect(body.variables).toEqual({
          o0: "org",
          r0: "repo",
          n0: 1,
          o1: "org",
          r1: "repo",
          n1: 2,
          o2: "other",
          r2: "lib",
          n2: 9,
        });
        return Response.json({
          data: {
            i0: {
              issueOrPullRequest: {
                __typename: "PullRequest",
                state: "OPEN",
                isDraft: false,
              },
            },
            i1: {
              issueOrPullRequest: {
                __typename: "PullRequest",
                state: "MERGED",
                isDraft: false,
              },
            },
            i2: {
              issueOrPullRequest: {
                __typename: "Issue",
                state: "CLOSED",
                stateReason: "COMPLETED",
              },
            },
          },
        });
      },
      now: () => currentTime,
    });

    const first = await service([
      "https://github.com/org/repo/pull/1",
      "https://github.com/org/repo/pull/1/files",
      "https://github.com/org/repo/pull/2",
      "https://github.com/other/lib/issues/9",
      "https://example.com/ignored",
    ]);
    expect(fetchCount).toBe(1);
    expect(first).toEqual({
      "org/repo#1": { kind: "pull", state: "open" },
      "org/repo#2": { kind: "pull", state: "merged" },
      "other/lib#9": { kind: "issue", state: "closed" },
    });

    // TTL 内はキャッシュが使われる
    currentTime += 30_000;
    const second = await service(["https://github.com/org/repo/pull/1"]);
    expect(fetchCount).toBe(1);
    expect(second).toEqual({
      "org/repo#1": { kind: "pull", state: "open" },
    });
  });

  test("トークンが無いときは REST API にフォールバックし、同時リクエストを 1 回にまとめる", async () => {
    const requestedUrls: string[] = [];
    const service = createGitHubStatusService({
      tokenProvider: {
        get: async () => null,
        invalidate: () => {},
      },
      fetch: async (url) => {
        requestedUrls.push(url);
        await Bun.sleep(10);
        if (url.endsWith("/issues/10")) {
          return Response.json({
            state: "closed",
            pull_request: { merged_at: null },
          });
        }
        return new Response("Not Found", { status: 404 });
      },
    });

    const [a, b] = await Promise.all([
      service([
        "https://github.com/org/repo/pull/10",
        "https://github.com/org/repo/issues/999",
      ]),
      service(["https://github.com/org/repo/pull/10/commits"]),
    ]);

    expect(requestedUrls.sort()).toEqual([
      "https://api.github.com/repos/org/repo/issues/10",
      "https://api.github.com/repos/org/repo/issues/999",
    ]);
    expect(a).toEqual({
      "org/repo#10": { kind: "pull", state: "closed" },
      "org/repo#999": null,
    });
    expect(b).toEqual({
      "org/repo#10": { kind: "pull", state: "closed" },
    });
  });

  test("401 のときはトークンを再取得し、ダメなら未認証 REST にフォールバックする", async () => {
    let invalidated = 0;
    const calls: string[] = [];
    const service = createGitHubStatusService({
      tokenProvider: {
        get: async () => (invalidated === 0 ? "expired-token" : null),
        invalidate: () => {
          invalidated += 1;
        },
      },
      fetch: async (url) => {
        calls.push(url);
        if (url === "https://api.github.com/graphql") {
          return new Response("Unauthorized", { status: 401 });
        }
        return Response.json({ state: "open" });
      },
    });

    const result = await service(["https://github.com/org/repo/issues/5"]);
    expect(invalidated).toBe(1);
    expect(calls).toEqual([
      "https://api.github.com/graphql",
      "https://api.github.com/repos/org/repo/issues/5",
    ]);
    expect(result).toEqual({
      "org/repo#5": { kind: "issue", state: "open" },
    });
  });

  test("レート制限に達したらリセットまで追加リクエストを送らない", async () => {
    let fetchCount = 0;
    let currentTime = 1_000_000;
    const service = createGitHubStatusService({
      tokenProvider: { get: async () => null, invalidate: () => {} },
      fetch: async () => {
        fetchCount += 1;
        return new Response("rate limited", {
          status: 403,
          headers: {
            "x-ratelimit-remaining": "0",
            "x-ratelimit-reset": String(
              Math.floor((currentTime + 120_000) / 1000),
            ),
          },
        });
      },
      now: () => currentTime,
    });

    const first = await service(["https://github.com/org/repo/issues/1"]);
    expect(first).toEqual({ "org/repo#1": null });
    expect(fetchCount).toBe(1);

    // 別の URL でもバックオフ中は問い合わせない
    currentTime += 10_000;
    const second = await service(["https://github.com/org/repo/issues/2"]);
    expect(second).toEqual({ "org/repo#2": null });
    expect(fetchCount).toBe(1);
  });
});
