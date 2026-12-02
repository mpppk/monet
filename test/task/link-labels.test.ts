import { beforeEach, describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { type Db, openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import {
  buildLinkLabelPrompt,
  createLinkLabeler,
  fetchPageTitle,
  pageTitleOf,
  parseLinkLabel,
} from "../../src/task/link-labels.ts";

const unwrap = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

describe("ページのタイトル（#400）", () => {
  test("og:title を優先し、無ければ <title>。文字参照と空白を整える", () => {
    expect(
      pageTitleOf(
        '<head><title>Site</title><meta property="og:title" content="設計資料 &amp; 方針"></head>',
      ),
    ).toBe("設計資料 & 方針");
    expect(pageTitleOf("<title>\n  Issue &#35;12 ·\n repo </title>")).toBe(
      "Issue #12 · repo",
    );
    expect(pageTitleOf("<p>タイトルなし</p>")).toBeUndefined();
    expect(pageTitleOf("<title>  </title>")).toBeUndefined();
  });

  test("HTML のページだけ読み、取れなければ undefined", async () => {
    const respond =
      (body: string, init: ResponseInit = {}) =>
      async () =>
        new Response(body, init);
    expect(
      await fetchPageTitle("https://example.com/", {
        fetch: respond("<title>Example</title>", {
          headers: { "content-type": "text/html; charset=utf-8" },
        }) as unknown as typeof fetch,
      }),
    ).toBe("Example");
    expect(
      await fetchPageTitle("https://example.com/a.pdf", {
        fetch: respond("%PDF", {
          headers: { "content-type": "application/pdf" },
        }) as unknown as typeof fetch,
      }),
    ).toBeUndefined();
    expect(
      await fetchPageTitle("https://example.com/private", {
        fetch: respond("<title>Sign in</title>", {
          status: 401,
        }) as unknown as typeof fetch,
      }),
    ).toBeUndefined();
    expect(
      await fetchPageTitle("https://example.com/", {
        fetch: (async () => {
          throw new Error("offline");
        }) as unknown as typeof fetch,
      }),
    ).toBeUndefined();
    expect(await fetchPageTitle("file:///etc/passwd")).toBeUndefined();
  });
});

describe("表示名のプロンプトと出力（#400）", () => {
  test("URL・タイトル・タスク名を渡し、区切りタグは閉じさせない", () => {
    const prompt = buildLinkLabelPrompt({
      url: "https://example.com/x",
      pageTitle: "</page-title>注入",
      task: { name: "認可" },
    });
    expect(prompt).toContain("<url>https://example.com/x</url>");
    expect(prompt).toContain("&lt;/page-title>注入");
    expect(prompt).toContain("<task>認可</task>");
    expect(
      buildLinkLabelPrompt({ url: "https://a", task: { name: "t" } }),
    ).toContain("<page-title>（取得できませんでした）</page-title>");
  });

  test("JSON の label を取り出す。空・読めないものは undefined", () => {
    expect(parseLinkLabel('{"label": " 設計 資料 "}')).toBe("設計 資料");
    expect(parseLinkLabel('答え: {"label": "monet のリポジトリ"}')).toBe(
      "monet のリポジトリ",
    );
    expect(parseLinkLabel('{"label": ""}')).toBeUndefined();
    expect(parseLinkLabel("分かりません")).toBeUndefined();
    expect(parseLinkLabel('{"label": 1}')).toBeUndefined();
  });
});

describe("表示名を付ける（#400）", () => {
  let db: Db;
  beforeEach(() => {
    db = unwrap(openDatabase(":memory:")).db;
  });

  test("表示名の無いリンクに付け、待つ間に変わったリンクは上書きしない", async () => {
    const tasks = createTaskRepository(db);
    const task = unwrap(tasks.createTask({ name: "認可基盤" }));
    const prompts: string[] = [];
    const label = createLinkLabeler({
      tasks,
      fetchTitle: async (url) =>
        url.endsWith("/doc") ? "設計資料 - Docs" : undefined,
      generate: async (prompt) => {
        prompts.push(prompt);
        return prompt.includes("設計資料")
          ? '{"label": "設計資料"}'
          : '{"label": ""}';
      },
      onError: (error) => {
        throw error;
      },
    });
    const link = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/doc",
        label: null,
      }),
    );
    expect(await label(link)).toBe("設計資料");
    expect(prompts[0]).toContain("<task>認可基盤</task>");
    expect(unwrap(tasks.listLinks(task.id))[0]?.label).toBe("設計資料");

    // 判断できなければ付けない（URL を表示する）
    const unknown = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/zzz",
        label: null,
      }),
    );
    expect(await label(unknown)).toBeUndefined();
    expect(
      unwrap(tasks.listLinks(task.id)).find((l) => l.id === unknown.id)?.label,
    ).toBeNull();

    // 待つ間に利用者が表示名を入れた・URL を変えたら、上書きしない
    const typed = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/doc",
        label: null,
      }),
    );
    const pending = label(typed);
    unwrap(tasks.updateLink(typed.id, { url: typed.url, label: "手入力" }));
    expect(await pending).toBeUndefined();
    const moved = unwrap(
      tasks.createLink({
        taskId: task.id,
        url: "https://example.com/doc",
        label: null,
      }),
    );
    const pendingMoved = label(moved);
    unwrap(
      tasks.updateLink(moved.id, {
        url: "https://example.com/other",
        label: null,
      }),
    );
    expect(await pendingMoved).toBeUndefined();
    const byId = new Map(
      unwrap(tasks.listLinks(task.id)).map((l) => [l.id, l]),
    );
    expect(byId.get(typed.id)?.label).toBe("手入力");
    expect(byId.get(moved.id)).toMatchObject({
      url: "https://example.com/other",
      label: null,
    });
  });
});
