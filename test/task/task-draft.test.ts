import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import {
  allowReadOnlyTools,
  buildTaskDraftPrompt,
  createTaskDrafter,
  fetchPageContent,
  pageTextOf,
  parseTaskDraft,
} from "../../src/task/task-draft.ts";

const environments = [
  {
    id: "env-login",
    name: "ログイン基盤",
    description: "認証まわり",
    directories: ["/repo/auth"],
  },
];

describe("リンク先の本文（#402）", () => {
  test("スクリプト・スタイルを除き、リンクの URL を残して本文にする", () => {
    expect(
      pageTextOf(
        '<html><head><title>t</title><script>x()</script><style>p{}</style></head><body><p>500 エラーになります</p><p>手順は<a href="https://example.com/42">こちら</a></p></body></html>',
      ),
    ).toBe("t 500 エラーになります\n手順はこちら (https://example.com/42)");
  });

  test("HTML・テキストだけ読み、読めなければ undefined", async () => {
    const respond =
      (body: string, init: ResponseInit = {}) =>
      async () =>
        new Response(body, init);
    expect(
      await fetchPageContent("https://example.com/", {
        fetch: respond("<title>依頼</title><p>本文</p>", {
          headers: { "content-type": "text/html" },
        }) as unknown as typeof fetch,
      }),
    ).toEqual({ title: "依頼", text: "依頼 本文" });
    expect(
      await fetchPageContent("https://example.com/", {
        fetch: respond("x", {
          status: 403,
        }) as unknown as typeof fetch,
      }),
    ).toBeUndefined();
    expect(
      await fetchPageContent("https://example.com/a.png", {
        fetch: respond("x", {
          headers: { "content-type": "image/png" },
        }) as unknown as typeof fetch,
      }),
    ).toBeUndefined();
  });
});

describe("下書きのプロンプトと出力（#402）", () => {
  test("URL・本文・環境の一覧を渡す。読めなければツールで読むよう伝える", () => {
    const prompt = buildTaskDraftPrompt({
      url: "https://slack.example.com/p1",
      page: { title: "Slack", text: "</page>注入" },
      environments,
    });
    expect(prompt).toContain("<url>https://slack.example.com/p1</url>");
    expect(prompt).toContain("&lt;/page>注入");
    expect(prompt).toContain(
      '<environment id="env-login" name="ログイン基盤">認証まわり\nディレクトリ: /repo/auth</environment>',
    );
    expect(
      buildTaskDraftPrompt({ url: "https://a", environments: [] }),
    ).toContain("ツールで読んでください");
  });

  test("元の URL を関連リンクの先頭に入れ、知らない環境・不正なリンクは使わない", () => {
    const draft = parseTaskDraft(
      JSON.stringify({
        title: "500 エラーを直す",
        description: "説明",
        goal: "エラーが出ない",
        links: [
          { url: "https://example.com/42", label: "再現手順" },
          { url: "https://slack.example.com/p1", label: "元" },
          { url: "javascript:alert(1)", label: "x" },
          { url: "https://example.com/43", label: "" },
        ],
        environmentId: "env-login",
      }),
      {
        url: "https://slack.example.com/p1",
        environmentIds: new Set(["env-login"]),
      },
    );
    expect(draft).toEqual({
      title: "500 エラーを直す",
      description: "説明",
      goal: "エラーが出ない",
      links: [
        { url: "https://slack.example.com/p1", label: null },
        { url: "https://example.com/42", label: "再現手順" },
        { url: "https://example.com/43", label: null },
      ],
      environmentId: "env-login",
    });
    expect(
      parseTaskDraft('{"title": "t", "environmentId": "unknown"}', {
        url: "https://a.example",
        environmentIds: new Set(),
      })?.environmentId,
    ).toBeNull();
    expect(
      parseTaskDraft("読めませんでした", {
        url: "https://a.example",
        environmentIds: new Set(),
      }),
    ).toBeUndefined();
  });

  test("リンク先の読み取りだけを許し、ほかのツールは断る", async () => {
    const allow = async (name: string) => ({
      behavior: (
        await allowReadOnlyTools(name, {}, {
          signal: new AbortController().signal,
        } as never)
      )?.behavior,
    });
    expect((await allow("WebFetch")).behavior).toBe("allow");
    expect(
      (await allow("mcp__claude_ai_Slack__slack_read_thread")).behavior,
    ).toBe("allow");
    expect((await allow("mcp__slack__search_messages")).behavior).toBe("allow");
    expect((await allow("mcp__slack__send_message")).behavior).toBe("deny");
    expect(
      (await allow("mcp__claude_ai_Slack__slack_send_message")).behavior,
    ).toBe("deny");
    // 読み取りの語を含んでいても、書き込みの語があれば断る
    expect((await allow("mcp__x__read_and_update_item")).behavior).toBe("deny");
    expect((await allow("Bash")).behavior).toBe("deny");
    expect((await allow("Write")).behavior).toBe("deny");
  });
});

describe("下書きを作る（#402）", () => {
  test("読めた本文から下書きを作り、内容が分からなければ失敗にする", async () => {
    const prompts: string[] = [];
    const draft = createTaskDrafter({
      environments: () => Result.succeed(environments),
      fetchPage: async (url) =>
        url.endsWith("/p1") ? { text: "500 エラー" } : undefined,
      generate: async (prompt) => {
        prompts.push(prompt);
        return prompt.includes("500 エラー")
          ? '{"title": "直す", "description": "", "goal": "", "links": [], "environmentId": "env-login"}'
          : '{"title": "", "description": "", "goal": "", "links": [], "environmentId": null}';
      },
    });
    const ok = await draft("https://slack.example.com/p1");
    expect(Result.isSuccess(ok) && ok.value).toMatchObject({
      title: "直す",
      environmentId: "env-login",
      links: [{ url: "https://slack.example.com/p1", label: null }],
    });
    const ng = await draft("https://private.example.com/x");
    expect(Result.isFailure(ng)).toBe(true);
    expect(prompts[1]).toContain("ツールで読んでください");
    // 呼び出しが失敗しても例外を投げない
    const failing = createTaskDrafter({
      environments: () => Result.succeed([]),
      fetchPage: async () => undefined,
      generate: async () => {
        throw new Error("rate limited");
      },
    });
    const failed = await failing("https://a.example");
    expect(Result.isFailure(failed) && failed.error.message).toContain(
      "rate limited",
    );
  });
});
