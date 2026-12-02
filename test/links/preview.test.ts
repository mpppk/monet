import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  createLinkContentFetcher,
  decodeHtmlEntities,
  extractHttpUrlsFromText,
  isLikelyAuthenticatedUrl,
  isReadOnlyConnectorTool,
  LinkContentFetchError,
  parseHtmlContent,
} from "../../src/links/content.ts";
import {
  createLinkPreviewService,
  parseAuthenticatedLinkJson,
} from "../../src/links/preview.ts";

describe("URL 本文抽出（#405 / #402 共用）", () => {
  test("HTML からタイトル・本文・関連 URL を抽出し、script/style を除く", () => {
    const html = `<!doctype html>
      <html>
        <head>
          <title>API &amp; 設計ガイド</title>
          <style>.hidden { display: none; }</style>
        </head>
        <body>
          <main>
            <h1>見出し</h1>
            <p>再試行と冪等性キーの基本ルールです。</p>
            <a href="https://github.com/org/repo/pull/12">PR #12</a>
            <a href="/docs/retry">相対リンク</a>
            <a href="/assets/app.js">JS は除外</a>
            <script>console.log("ignore me")</script>
          </main>
        </body>
      </html>`;
    const parsed = parseHtmlContent(html, "https://example.com/guide");
    expect(parsed.title).toBe("API & 設計ガイド");
    expect(parsed.body).toContain("再試行と冪等性キーの基本ルールです。");
    expect(parsed.body).not.toContain("ignore me");
    expect(parsed.extractedUrls).toEqual([
      "https://github.com/org/repo/pull/12",
      "https://example.com/docs/retry",
    ]);
  });

  test("HTML 文字参照やテキスト内 URL、認証必須 URL、読み取り専用ツール判定が正しく動く", () => {
    expect(decodeHtmlEntities("A &lt; B &amp; &#39;C&#39; &#x21;")).toBe(
      "A < B & 'C' !",
    );
    expect(
      extractHttpUrlsFromText(
        "参考: https://example.com/a と https://example.com/b。",
        "https://example.com/a",
      ),
    ).toEqual(["https://example.com/b"]);
    expect(
      isLikelyAuthenticatedUrl(
        "https://team.slack.com/archives/C123/p1700000000",
      ),
    ).toBe(true);
    expect(isLikelyAuthenticatedUrl("https://scrapbox.io/proj/page")).toBe(
      true,
    );
    expect(isLikelyAuthenticatedUrl("https://example.com/public")).toBe(false);

    expect(isReadOnlyConnectorTool("mcp__slack__read_thread")).toBe(true);
    expect(isReadOnlyConnectorTool("mcp__slack__send_message")).toBe(false);
    expect(isReadOnlyConnectorTool("mcp__wiki__get_page")).toBe(false);
    expect(isReadOnlyConnectorTool("Bash")).toBe(false);
  });

  test("公開 Web ページを取得でき、Slack などの認証 URL は既存接続を使う", async () => {
    const called: string[] = [];
    const fetchContent = createLinkContentFetcher({
      fetch: async (url) => {
        called.push(`http:${url}`);
        if (url === "https://example.com/ok") {
          return new Response(
            "<html><head><title>公開記事</title></head><body><p>これは公開ページの本文です。</p></body></html>",
            { status: 200, headers: { "content-type": "text/html" } },
          );
        }
        return new Response("Not Found", { status: 404 });
      },
      readAuthenticated: async (url) => {
        called.push(`auth:${url}`);
        if (url.includes("slack.com")) {
          return Result.succeed({
            url,
            title: "#general の依頼",
            body: "キャッシュ設定を更新してください。",
            extractedUrls: [],
          });
        }
        return Result.fail(new LinkContentFetchError({ reason: "権限なし" }));
      },
    });

    const pub = await fetchContent("https://example.com/ok");
    expect(Result.isSuccess(pub)).toBe(true);
    if (Result.isSuccess(pub)) {
      expect(pub.value.title).toBe("公開記事");
      expect(pub.value.body).toContain("公開ページの本文");
    }

    const slack = await fetchContent(
      "https://team.slack.com/archives/C1/p12345",
    );
    expect(Result.isSuccess(slack)).toBe(true);
    if (Result.isSuccess(slack)) {
      expect(slack.value.title).toBe("#general の依頼");
    }
    expect(called).toContain("auth:https://team.slack.com/archives/C1/p12345");
    expect(called).not.toContain(
      "http:https://team.slack.com/archives/C1/p12345",
    );

    const missing = await fetchContent("https://example.com/missing");
    expect(Result.isFailure(missing)).toBe(true);
  });

  test("認証付きリンク読み取りの JSON 出力を安全にパースする", () => {
    expect(
      parseAuthenticatedLinkJson(
        "https://team.slack.com/archives/C1/p1",
        '```json\n{"ok":true,"title":"依頼","body":"修正お願いします","links":["https://github.com/org/repo/issues/1"]}\n```',
      ),
    ).toEqual({
      url: "https://team.slack.com/archives/C1/p1",
      title: "依頼",
      body: "修正お願いします",
      extractedUrls: ["https://github.com/org/repo/issues/1"],
    });
    expect(
      parseAuthenticatedLinkJson("https://example.com", '{"ok":false}'),
    ).toBeNull();
  });
});

describe("createLinkPreviewService（#405）", () => {
  test("要約と短時間キャッシュ・同時リクエスト統合を行い、要約失敗時は本文抜粋にフォールバックする", async () => {
    let now = 1_000;
    let fetchCalls = 0;
    let summarizeCalls = 0;
    const preview = createLinkPreviewService({
      now: () => now,
      ttlMs: 10_000,
      failureTtlMs: 2_000,
      fetchContent: async (url) => {
        fetchCalls += 1;
        if (url.includes("/fail")) {
          return Result.fail(new LinkContentFetchError({ reason: "404" }));
        }
        return Result.succeed({
          url,
          title: "タイトル",
          body: "本文の詳しい内容です。",
          extractedUrls: [],
        });
      },
      summarize: async (prompt) => {
        summarizeCalls += 1;
        if (prompt.includes("/fallback")) {
          throw new Error("summarizer unavailable");
        }
        return "要約された短い概要です。";
      },
    });

    // 同時呼び出しは 1 回にまとまり、TTL 内はキャッシュを再利用する
    const [a, b] = await Promise.all([
      preview("https://example.com/doc"),
      preview("https://example.com/doc"),
    ]);
    expect(fetchCalls).toBe(1);
    expect(summarizeCalls).toBe(1);
    expect(Result.isSuccess(a) && a.value).toEqual({
      url: "https://example.com/doc",
      title: "タイトル",
      summary: "要約された短い概要です。",
    });
    expect(b).toEqual(a);

    // TTL 経過後は再取得する
    now += 10_001;
    await preview("https://example.com/doc");
    expect(fetchCalls).toBe(2);

    // 要約モデル失敗時は本文の抜粋にフォールバックする
    const fb = await preview("https://example.com/fallback");
    expect(Result.isSuccess(fb) && fb.value.summary).toBe(
      "本文の詳しい内容です。",
    );

    // 取得失敗は Failure を返す
    const failed = await preview("https://example.com/fail");
    expect(Result.isFailure(failed)).toBe(true);
  });
});
