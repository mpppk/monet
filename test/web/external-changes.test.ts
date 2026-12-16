import { describe, expect, test } from "bun:test";
import {
  externalChangeContext,
  externalChangesOfPart,
  formatChromeFallbackTitle,
  formatChromeTitle,
} from "../../src/web/lib/external-changes.ts";

type Part = Parameters<typeof externalChangesOfPart>[0];

const bash = (
  command: string,
  output: string,
  state = "output-available",
): Part => ({
  type: "dynamic-tool",
  toolName: "Bash",
  state,
  input: { command },
  ...(state === "output-error" ? { errorText: output } : { output }),
});

const changesOf = (parts: Part[]) => {
  const context = externalChangeContext(parts);
  return parts.flatMap((part) => externalChangesOfPart(part, context));
};

const PROJECT = "https://scrapbox.io/my-notes";

const preview = (id: string, status: "create" | "update") =>
  [
    `previewId: ${id}`,
    "expireAt: 2026-12-10T10:00:00Z",
    `status: ${status}`,
    "project: my-notes",
    "title: 議事録",
    ...(status === "update" ? ["commitId: c0"] : []),
    "ops:",
    "> 新しい行 # l1",
  ].join("\n");

const submit = (title: string, extra: string[] = []) =>
  [
    "commitId: c1",
    `title:    ${title}`,
    `url:      ${PROJECT}/${encodeURIComponent(title)}`,
    `readableLink: ${PROJECT}/${title}`,
    ...extra,
  ].join("\n");

describe("Cosense", () => {
  test("同じ回答の previewEdit の status から作成か更新かを決める", () => {
    expect(
      changesOf([
        bash(
          `printf '%s' '議事録' | cosense previewEdit --new ${PROJECT}`,
          preview("p-new", "create"),
        ),
        bash(`cosense submitEdit ${PROJECT} p-new`, submit("議事録")),
        bash(
          `cosense previewEdit ${PROJECT} page1 < ops.json`,
          preview("p-upd", "update"),
        ),
        bash(`cosense submitEdit '${PROJECT}' 'p-upd'`, submit("週報")),
      ]),
    ).toEqual([
      {
        kind: "cosense",
        action: "create",
        project: "my-notes",
        title: "議事録",
        url: `${PROJECT}/議事録`,
      },
      {
        kind: "cosense",
        action: "update",
        project: "my-notes",
        title: "週報",
        url: `${PROJECT}/週報`,
      },
    ]);
  });

  test("preview と submit を 1 つのコマンドでつないでも読める", () => {
    expect(
      changesOf([
        bash(
          `ID=$(cosense previewEdit --new ${PROJECT} < a.txt | grep previewId | cut -d' ' -f2); cosense previewEdit --new ${PROJECT} < a.txt && cosense submitEdit ${PROJECT} "$ID"`,
          `${preview("p1", "create")}\n${submit("メモ")}`,
        ),
      ]),
    ).toMatchObject([{ action: "create", title: "メモ" }]);
  });

  test("preview が見つからなければ「編集」、タイトルの変更と削除も読む", () => {
    expect(
      changesOf([
        bash(
          `cosense submitEdit ${PROJECT} p9`,
          submit("新しい名前", ['titleChanged: "古い名前" -> "新しい名前"']),
        ),
        bash(
          `cosense submitEdit ${PROJECT} p10`,
          ["commitId: c2", "title:    不要なページ", "deleted:  true"].join(
            "\n",
          ),
        ),
      ]),
    ).toEqual([
      {
        kind: "cosense",
        action: "edit",
        project: "my-notes",
        title: "新しい名前",
        url: `${PROJECT}/新しい名前`,
        previousTitle: "古い名前",
      },
      {
        kind: "cosense",
        action: "delete",
        project: "my-notes",
        title: "不要なページ",
        url: undefined,
      },
    ]);
  });

  test("preview だけ・失敗した submit・ほかのコマンドは出さない", () => {
    expect(
      changesOf([
        bash(`cosense previewEdit --new ${PROJECT}`, preview("p1", "create")),
        bash(
          `cosense submitEdit ${PROJECT} p1`,
          'HTTP 409 {"error":"NotFastForward"}',
          "output-error",
        ),
        bash(`cat notes.txt`, submit("ただのファイル")),
        {
          ...bash(`cosense submitEdit ${PROJECT} p1`, ""),
          state: "input-available",
        },
      ]),
    ).toEqual([]);
  });
});

describe("Slack", () => {
  const draft: Part = {
    type: "dynamic-tool",
    toolName: "mcp__claude_ai_Slack__slack_send_message_draft",
    state: "output-available",
    input: { channel_id: "C1", thread_ts: "1.2", message: "確認お願いします" },
    output: JSON.stringify({
      channel_link: "https://example.slack.com/archives/C1",
      channel_info: { channel_id: "C1", name: "dev-team", is_dm: false },
      result: "Draft created.",
    }),
  };
  const send: Part = {
    type: "dynamic-tool",
    toolName: "mcp__claude_ai_Slack__slack_send_message",
    state: "output-available",
    input: { channel_id: "C1", thread_ts: "1.2", message: "確認お願いします" },
    output: JSON.stringify({
      message_link: "https://example.slack.com/archives/C1/p3",
      message_context: { message_ts: "3", channel_id: "C1" },
    }),
  };

  test("下書きと送信を読み、送信のチャンネル名は下書きの結果から補う", () => {
    expect(changesOf([draft, send])).toEqual([
      {
        kind: "slack",
        action: "draft",
        channel: "dev-team",
        threadReply: true,
        url: "https://example.slack.com/archives/C1/p12",
      },
      {
        kind: "slack",
        action: "send",
        channel: "dev-team",
        threadReply: true,
        url: "https://example.slack.com/archives/C1/p3",
      },
    ]);
  });

  test("チャンネル名が分からない送信・エラーの結果", () => {
    expect(
      changesOf([
        { ...send, input: { channel_id: "C9", message: "やあ" } },
        {
          ...send,
          output: JSON.stringify({ ok: false, error: "not_in_channel" }),
        },
        { ...send, state: "output-error", output: undefined },
      ]),
    ).toEqual([
      {
        kind: "slack",
        action: "send",
        channel: undefined,
        threadReply: false,
        url: "https://example.slack.com/archives/C1/p3",
      },
    ]);
  });

  test("Codex の MCP 結果形式の Slack 下書きも読む（#849）", () => {
    expect(
      changesOf([
        {
          type: "dynamic-tool",
          toolName: "mcp__slack__slack_send_message_draft",
          state: "output-available",
          input: {
            channel_id: "C1",
            thread_ts: "1.2",
            message: "Codex からの下書き",
          },
          output: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  channel_link: "https://example.slack.com/archives/C1",
                  channel_info: {
                    channel_id: "C1",
                    name: "dev-team",
                    is_dm: false,
                  },
                  draft_id: "Dr1",
                  widget_id: "W1",
                }),
              },
            ],
            structuredContent: null,
            _meta: null,
          },
        },
      ]),
    ).toEqual([
      {
        kind: "slack",
        action: "draft",
        channel: "dev-team",
        threadReply: true,
        url: "https://example.slack.com/archives/C1/p12",
      },
    ]);
  });
});

describe("Chrome のタブ", () => {
  const tool = (
    name: string,
    input: unknown,
    output: unknown = "OK",
  ): Part => ({
    type: "dynamic-tool",
    toolName: `mcp__claude-in-chrome__${name}`,
    state: "output-available",
    input,
    output,
  });
  const go = (tabId: number, url: string) => tool("navigate", { tabId, url });
  const context = (ids: number[]) =>
    [
      "Tab Context:",
      ...ids.map(
        (id) => `  • tabId ${id}: "資料${id}" ("https://example.org/${id}")`,
      ),
    ].join("\n");
  const row = (tabId: number) => ({
    kind: "chrome" as const,
    tabId,
    url: `https://example.org/${tabId}`,
    title: `資料${tabId}`,
  });
  test("browser_batch の navigate だけでも移動後のタイトルと URL が出る", () => {
    expect(
      changesOf([
        tool(
          "browser_batch",
          {
            actions: [
              {
                name: "navigate",
                input: { tabId: 1, url: "https://example.org/" },
              },
              { name: "computer", input: { tabId: 2 } },
            ],
          },
          context([1, 2]),
        ),
      ]),
    ).toEqual([row(1)]);
  });
  test("同じ browser_batch で移動したタブをそれぞれ 1 行ずつ出す", () => {
    const batch = tool("browser_batch", {
      actions: [
        { name: "navigate", input: { tabId: 1, url: "https://example.org/1" } },
        {
          name: "mcp__claude-in-chrome__navigate",
          input: { tabId: 2, url: "https://example.org/2" },
        },
      ],
    });
    expect(changesOf([batch])).toEqual(
      [1, 2].map((id) => ({ ...row(id), title: `example.org/${id}` })),
    );
  });
  test("最初からあるタブを除き、クリックで開いたタブは初出の位置にだけ出す", () => {
    const initial = tool("tabs_context_mcp", {}, { availableTabs: [row(1)] });
    const click = tool("computer", { tabId: 1 }, context([1, 2]));
    const read = tool("read_page", {}, context([1, 2]));
    const ctx = externalChangeContext([initial, click, read]);
    expect(externalChangesOfPart(initial, ctx)).toEqual([]);
    expect(externalChangesOfPart(click, ctx)).toEqual([row(2)]);
    expect(externalChangesOfPart(read, ctx)).toEqual([]);
  });
  test("後から Tab Context と JSON の両方に現れたタブは JSON のタイトルを使う", () => {
    const output = JSON.stringify({ availableTabs: [row(1), row(2)] });
    expect(
      changesOf([
        tool("read_page", {}, context([1])),
        tool(
          "tabs_context_mcp",
          {},
          `${output}\n${context([1, 2]).replace("資料2", "読み込み中")}`,
        ),
      ]),
    ).toEqual([row(2)]);
  });
  test("戻る・進むは Tab Context の URL を使い、既存タブも移動すれば出す", () => {
    const initial = tool("read_page", {}, context([1, 2, 3]));
    const batch = tool("browser_batch", {
      actions: [
        { name: "navigate", input: { tabId: 1, url: "back" } },
        { name: "navigate", input: { tabId: 2, url: "forward" } },
      ],
    });
    expect(changesOf([initial, batch])).toEqual([]);
    expect(
      changesOf([initial, batch, tool("read_page", {}, context([1, 2, 3]))]),
    ).toEqual([row(1), row(2)]);
  });
  test("移動したタブだけに最後のページとタイトルを出す", () => {
    const url = "https://example.org/docs";
    const output = JSON.stringify({
      availableTabs: [
        { tabId: 1, url, title: "資料" },
        { tabId: 3, url },
      ],
    });
    for (const result of [
      output,
      `${output}\n\nTab Context:\n  • tabId 1: "資料 {v1}" ("${url}")`,
      { content: [{ type: "text", text: output }] },
    ]) {
      expect(
        changesOf([
          go(1, "https://example.org/"),
          go(2, url),
          go(1, `${url}?old`),
          tool("tabs_context_mcp", {}, result),
        ]),
      ).toEqual([
        { kind: "chrome", tabId: 2, url, title: "example.org/docs" },
        { kind: "chrome", tabId: 1, url, title: "資料" },
      ]);
    }
  });
  test("Tab Context と get_page_text の Title からタイトルを取り、URL 形のタイトルは無視する（#783）", () => {
    const url = "https://p.secure.freee.co.jp/approval_requests#/approvals";
    expect(
      changesOf([
        tool(
          "navigate",
          { tabId: 10, url },
          `Navigated\n\nTab Context:\n  • tabId 10: "https://accounts.secure.freee.co.jp/" ("https://accounts.secure.freee.co.jp/")`,
        ),
        tool(
          "read_page",
          { tabId: 10 },
          `Page content\n\nTab Context:\n  • tabId 10: "freeeアカウントでログイン | freee" ("https://accounts.secure.freee.co.jp/login")`,
        ),
        tool(
          "computer",
          { tabId: 10 },
          `Clicked\n\nTab Context:\n  • tabId 10: "https://p.secure.freee.co.jp/approval_requests" ("${url}")`,
        ),
      ]),
    ).toEqual([
      {
        kind: "chrome",
        tabId: 10,
        url,
        title: "freeeアカウントでログイン | freee",
      },
    ]);

    // get_page_text の Title: を優先し、さらに後ろのツールで分かった新しいタイトルで上書きする
    expect(
      changesOf([
        go(11, url),
        tool(
          "get_page_text",
          { tabId: 11 },
          `Title: 承認する | バクラク申請・経費精算\nURL: ${url}\n\n本文`,
        ),
        tool(
          "get_page_text",
          { tabId: 11 },
          `Title: No.39637：12月利用分_カード利用報告_14,200円 | バクラク申請・経費精算\nURL: ${url}\n\n詳細`,
        ),
      ]),
    ).toEqual([
      {
        kind: "chrome",
        tabId: 11,
        url,
        title: "No.39637：12月利用分_カード利用報告_14,200円",
        fullTitle:
          "No.39637：12月利用分_カード利用報告_14,200円 | バクラク申請・経費精算",
      },
    ]);
  });
  test("長いタイトルはサイト名を落とし、それでも長ければ「…」で切る（#783）", () => {
    expect(formatChromeTitle("freeeアカウントでログイン | freee")).toEqual({
      title: "freeeアカウントでログイン | freee",
    });
    expect(formatChromeTitle("承認する | バクラク申請・経費精算")).toEqual({
      title: "承認する | バクラク申請・経費精算",
    });
    expect(
      formatChromeTitle(
        "No.39637：12月利用分_カード利用報告_14,200円 | バクラク申請・経費精算",
      ),
    ).toEqual({
      title: "No.39637：12月利用分_カード利用報告_14,200円",
      fullTitle:
        "No.39637：12月利用分_カード利用報告_14,200円 | バクラク申請・経費精算",
    });
    // ハイフン・ダッシュ区切りも落とす
    expect(
      formatChromeTitle(
        "2026年12月度の定例会議アジェンダと議事録まとめ — 社内ドキュメント管理サービス",
      ),
    ).toEqual({
      title: "2026年12月度の定例会議アジェンダと議事録まとめ",
      fullTitle:
        "2026年12月度の定例会議アジェンダと議事録まとめ — 社内ドキュメント管理サービス",
    });
    // サイト名を落としても長ければ「…」で切る
    const veryLong =
      "とても長い日本語のページタイトルで一覧の1行にはどうしても収まらないような詳細な業務申請の画面 | サイト名";
    const truncated = formatChromeTitle(veryLong);
    expect(truncated.title.endsWith("…")).toBe(true);
    expect(truncated.fullTitle).toBe(veryLong);
    // 先頭が短すぎるときはサイト名を落とさず末尾を切る
    const shortHead =
      "設定 - アカウントとセキュリティとプライバシーと通知に関する詳細な管理画面";
    const shortHeadRes = formatChromeTitle(shortHead);
    expect(shortHeadRes.title.startsWith("設定 - ")).toBe(true);
    expect(shortHeadRes.title.endsWith("…")).toBe(true);
    expect(shortHeadRes.fullTitle).toBe(shortHead);
  });
  test("タイトル不明時はホストとパス（? と # を除く）にし、長ければ切る（#783）", () => {
    expect(
      formatChromeFallbackTitle(
        "https://p.secure.freee.co.jp/approval_requests?page=2#/approvals",
      ),
    ).toEqual({
      title: "p.secure.freee.co.jp/approval_requests",
    });
    const longUrl =
      "https://very-long-subdomain.example.com/organizations/engineering/projects/monet/deployments/2026/12/13?tab=logs#top";
    const fallback = formatChromeFallbackTitle(longUrl);
    expect(fallback.title.endsWith("…")).toBe(true);
    expect(fallback.title).not.toContain("?");
    expect(fallback.title).not.toContain("#");
    expect(fallback.fullTitle).toBe(
      "very-long-subdomain.example.com/organizations/engineering/projects/monet/deployments/2026/12/13",
    );
  });
  test("作成・読み取りだけ、失敗、戻るタブ、危険な URL は除く", () => {
    expect(
      changesOf([
        tool("tabs_create_mcp", {}),
        tool("read_page", { tabId: 1 }),
        go(2, "http://localhost:123/t/task?return=chrome"),
        go(3, "javascript:alert(1)"),
        { ...go(4, "https://example.org"), state: "output-error" },
      ]),
    ).toEqual([]);
  });
});
