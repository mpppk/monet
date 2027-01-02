import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createApprovalBroker } from "../../src/chat/approval-broker.ts";
import { createRelationGraphService } from "../../src/wiki/relation-graph-service.ts";
import { WIKI_TOOL_NAMES, wikiToolLabel } from "../../src/wiki/tool-names.ts";
import {
  createWikiToolHandlers,
  createWikiToolServers,
  WikiToolInputError,
  wikiToolInstructions,
} from "../../src/wiki/tools.ts";
import { createTestContext } from "../helpers/context.ts";

const setup = () => {
  const ctx = createTestContext();
  const task = Result.unwrap(ctx.tasks.createTask({ name: "決済" }));
  const other = Result.unwrap(ctx.tasks.createTask({ name: "別の Wiki" }));
  const wikiId = task.wikiId ?? task.id;
  const page = Result.unwrap(
    ctx.wiki.createPage({
      wikiId,
      title: "冪等性キー",
      aliases: ["idempotency key"],
      body: "同じ要求を何度送っても結果が変わらないようにするキー。\n\n## 使いどころ\n\n決済 API の再送。",
    }),
  );
  const handlers = createWikiToolHandlers(
    { wiki: ctx.wiki, tasks: ctx.tasks },
    { taskId: task.id },
  );
  return { ...ctx, task, other, page, handlers, wikiId };
};

const errorOf = (result: Result.Result<string, unknown>) => {
  expect(Result.isFailure(result)).toBe(true);
  return Result.isFailure(result) ? result.error : undefined;
};

describe("Wiki のツール（Claude が Wiki を読み書きする）", () => {
  test("一覧をタイトル・別名で絞り込み、既定30件の続きから最後まで読める（#1219）", () => {
    const { handlers, wiki, wikiId, page } = setup();
    for (let i = 0; i < 32; i++)
      Result.unwrap(
        wiki.createPage({
          wikiId,
          title: `API ${i}`,
          aliases: [],
          body: "本文",
        }),
      );
    const first = Result.unwrap(handlers.listPages());
    expect(first).toContain("全 33 件");
    expect(first).toContain("offset: 30");
    expect(first.match(/^- /gm)).toHaveLength(30);
    const rest = Result.unwrap(handlers.listPages({ offset: 30 }));
    expect(rest).not.toContain("offset:");
    expect(
      new Set(
        [
          ...first.matchAll(/id: ([\w-]+)/g),
          ...rest.matchAll(/id: ([\w-]+)/g),
        ].map((m) => m[1]),
      ).size,
    ).toBe(33);
    expect(
      Result.unwrap(handlers.listPages({ query: " IDEMPOTENCY " })),
    ).toContain(page.id);
    expect(
      Result.unwrap(handlers.listPages({ query: "api", limit: 1 })),
    ).toContain("全 32 件");
    expect(Result.unwrap(handlers.listPages({ query: "本文" }))).toContain(
      "全 0 件",
    );
    expect(Result.unwrap(handlers.listPages({ offset: 33 }))).toContain(
      "表示するノートはありません",
    );
  });

  test("一覧と読み込み", () => {
    const { handlers, page } = setup();
    const list = Result.unwrap(handlers.listPages());
    expect(list).toContain(
      `冪等性キー（id: ${page.id}、別名: idempotency key）`,
    );
    const read = Result.unwrap(handlers.readPage({ id: page.id }));
    expect(read).toContain(`id: ${page.id}`);
    expect(read).toContain("タイトル: 冪等性キー");
    expect(read).toContain("## 使いどころ");
  });

  test("ほかの Wiki のページは id を指定しても読めない・書けない", () => {
    const { handlers, wiki, other } = setup();
    const foreign = Result.unwrap(
      wiki.createPage({
        wikiId: other.wikiId ?? other.id,
        title: "よその手順",
        aliases: [],
        body: "秘密",
      }),
    );
    expect(errorOf(handlers.readPage({ id: foreign.id }))).toBeInstanceOf(
      WikiToolInputError,
    );
    expect(
      errorOf(handlers.updatePage({ id: foreign.id, body: "上書き" })),
    ).toBeInstanceOf(WikiToolInputError);
    expect(Result.unwrap(wiki.getPage(foreign.id)).body).toBe("秘密");
    expect(errorOf(handlers.readPage({ id: "missing" }))).toBeInstanceOf(
      WikiToolInputError,
    );
  });

  test("ページを作る。同じ名前（タイトルか別名）があれば作らない", () => {
    const { handlers, wiki, wikiId } = setup();
    const created = Result.unwrap(
      handlers.createPage({
        title: " 再送 ",
        aliases: ["retry", " ", "retry"],
        body: "失敗した要求をもう一度送ること。",
      }),
    );
    expect(created).toContain("ページ「再送」を作成しました");
    const pages = Result.unwrap(wiki.listPages(wikiId));
    expect(pages.find((p) => p.title === "再送")).toMatchObject({
      aliases: ["retry"],
      origin: "manual",
    });

    const duplicate = errorOf(
      handlers.createPage({ title: "Idempotency Key", body: "重複" }),
    );
    expect(duplicate).toBeInstanceOf(WikiToolInputError);
    expect((duplicate as Error).message).toContain("冪等性キー");
    expect(Result.unwrap(wiki.listPages(wikiId))).toHaveLength(2);
  });

  test("タイトル・別名・本文を書き換える。指定しない項目はそのまま", () => {
    const { handlers, wiki, page } = setup();
    expect(Result.isFailure(handlers.updatePage({ id: page.id }))).toBe(true);
    Result.unwrap(handlers.updatePage({ id: page.id, aliases: ["冪等キー"] }));
    const updated = Result.unwrap(wiki.getPage(page.id));
    expect(updated).toMatchObject({
      title: "冪等性キー",
      aliases: ["冪等キー"],
      body: page.body,
    });

    Result.unwrap(
      handlers.createPage({ title: "再送", aliases: [], body: "再送の説明" }),
    );
    // ほかのページと名前が重なる書き換えはしない
    expect(
      errorOf(handlers.updatePage({ id: page.id, title: "再送" })),
    ).toBeInstanceOf(WikiToolInputError);
    expect(Result.unwrap(wiki.getPage(page.id)).title).toBe("冪等性キー");
  });

  test("本文の一部を置き換える。見つからない・複数あるときは書き換えない", () => {
    const { handlers, wiki, page } = setup();
    Result.unwrap(
      handlers.editPage({
        id: page.id,
        old_string: "決済 API の再送。",
        new_string: "決済 API の再送。再送は切断後にも使う。",
      }),
    );
    expect(Result.unwrap(wiki.getPage(page.id)).body).toEndWith(
      "決済 API の再送。再送は切断後にも使う。",
    );

    const missing = errorOf(
      handlers.editPage({ id: page.id, old_string: "無い文", new_string: "x" }),
    );
    expect((missing as Error).message).toContain("見つかりません");
    const multiple = errorOf(
      handlers.editPage({ id: page.id, old_string: "再送", new_string: "x" }),
    );
    expect((multiple as Error).message).toContain("2 箇所");

    Result.unwrap(
      handlers.editPage({
        id: page.id,
        old_string: "再送",
        new_string: "リトライ",
        replace_all: true,
      }),
    );
    const body = Result.unwrap(wiki.getPage(page.id)).body;
    expect(body).not.toContain("再送");
    expect(body.split("リトライ")).toHaveLength(3);
  });

  test("置き換えの文字列に $ が入っていても、そのまま書く", () => {
    const { handlers, wiki, page } = setup();
    Result.unwrap(
      handlers.editPage({
        id: page.id,
        old_string: "決済 API の再送。",
        new_string: "料金は $& と $1 で表す。",
      }),
    );
    expect(Result.unwrap(wiki.getPage(page.id)).body).toEndWith(
      "料金は $& と $1 で表す。",
    );
  });

  test("会話ごとの MCP サーバは wiki という名前で、ページにひも付かない会話や削除済みのページでも作る", () => {
    const { wiki, tasks, task, page } = setup();
    const servers = createWikiToolServers({ wiki, tasks });
    for (const pageId of [page.id, null, "missing"]) {
      const created = servers({ taskId: task.id, pageId });
      expect(Object.keys(created)).toEqual(["wiki"]);
      expect(created.wiki).toMatchObject({ type: "sdk", name: "wiki" });
    }
  });

  test("Wiki ページの会話ではそのページを、ほかの会話では Wiki の使い方だけを伝える", () => {
    const forPage = wikiToolInstructions({ id: "page-1", title: "冪等性キー" });
    expect(forPage).toContain("Wiki ページ「冪等性キー」（id: page-1）");
    const general = wikiToolInstructions(undefined);
    expect(general).not.toContain("この会話は Wiki ページ");
    expect(general).toContain("利用者が求めていない編集や削除はしない");
  });

  test("読むツールは承認なしで使え、書くツールは承認を求める", async () => {
    const broker = createApprovalBroker();
    const emitted: unknown[] = [];
    const canUseTool = broker.createCanUseTool(
      "chat-1",
      (chunk) => emitted.push(chunk),
      { cwd: "/work", additionalDirectories: [] },
    );
    const context = {
      signal: new AbortController().signal,
      toolUseID: "tool-1",
      suggestions: [],
    } as unknown as Parameters<typeof canUseTool>[2];
    expect(
      await canUseTool(WIKI_TOOL_NAMES.readPage, { id: "p" }, context),
    ).toMatchObject({ behavior: "allow" });
    expect(
      await canUseTool(WIKI_TOOL_NAMES.listPages, {}, context),
    ).toMatchObject({ behavior: "allow" });
    expect(emitted).toHaveLength(0);

    const pending = canUseTool(
      WIKI_TOOL_NAMES.editPage,
      { id: "p", old_string: "a", new_string: "b" },
      context,
    );
    expect(broker.pendingFor("chat-1")).toHaveLength(1);
    broker.denyAll("chat-1");
    expect(await pending).toMatchObject({ behavior: "deny" });
  });

  test("画面に出す名前", () => {
    expect(wikiToolLabel(WIKI_TOOL_NAMES.editPage)).toBe("Wiki: ノートを編集");
    expect(wikiToolLabel("Bash")).toBeUndefined();
  });
});

test("AI はノートの所属内で図リソースを新規作成し、版を明示して更新できる", async () => {
  const { handlers, page, wiki, other } = setup();
  const data = {
    kind: "line" as const,
    title: "AIの図",
    categories: ["A"],
    series: [{ name: "A", values: [1] }],
  };
  const created = JSON.parse(
    Result.unwrap(
      await handlers.createVisualization({ noteId: page.id, data }),
    ),
  );
  expect(created.markdown).toContain("monet:visualization/");
  expect(
    Result.unwrap(handlers.listVisualizations({ noteId: page.id })),
  ).toContain(created.id);
  const foreign = Result.unwrap(
    wiki.createPage({
      wikiId: other.wikiId ?? other.id,
      title: "外部",
      aliases: [],
      body: "",
    }),
  );
  expect(
    Result.isFailure(
      handlers.readVisualization({ noteId: foreign.id, id: created.id }),
    ),
  ).toBe(true);
  expect(
    Result.isFailure(
      await handlers.updateVisualization({
        noteId: page.id,
        id: created.id,
        expectedRevision: 99,
        data,
      }),
    ),
  ).toBe(true);
  const edited = JSON.parse(
    Result.unwrap(
      await handlers.updateVisualization({
        noteId: page.id,
        id: created.id,
        expectedRevision: 1,
        data: { ...data, title: "新版" },
      }),
    ),
  );
  expect(edited.revision).toBe(2);
  expect(
    JSON.parse(
      Result.unwrap(
        handlers.readVisualization({
          noteId: page.id,
          id: created.id,
          revision: 1,
        }),
      ),
    ).data.title,
  ).toBe("AIの図");
  Result.unwrap(handlers.updatePage({ id: page.id, body: created.markdown }));
  expect(Result.unwrap(wiki.getPage(page.id)).body).toBe(created.markdown);
});

test("AI は create_visualization / update_visualization で出典付き関係図を作成・差分更新できる", async () => {
  const ctx = createTestContext();
  const task = Result.unwrap(ctx.tasks.createTask({ name: "関係図統合" }));
  const wikiId = task.wikiId ?? task.id;
  const page = Result.unwrap(
    ctx.wiki.createPage({
      wikiId,
      title: "決済設計",
      aliases: [],
      body: "決済 API は冪等性キーで重複実行を防ぐ。",
    }),
  );
  const relationGraphs = createRelationGraphService(ctx.db, async () => "[]");
  const handlers = createWikiToolHandlers(
    { wiki: ctx.wiki, tasks: ctx.tasks, relationGraphs },
    { taskId: task.id, confirmVisualizationDelete: async () => true },
  );
  const created = JSON.parse(
    Result.unwrap(
      await handlers.createVisualization({
        noteId: page.id,
        sources: [{ noteId: page.id }],
        data: {
          kind: "relation",
          title: "決済の関係図",
          nodes: [
            {
              id: "api",
              label: "決済 API",
              evidence: [{ noteId: page.id, quote: "決済 API" }],
            },
            {
              id: "key",
              label: "冪等性キー",
              evidence: [{ noteId: page.id, quote: "冪等性キー" }],
            },
          ],
          edges: [{ id: "e1", from: "api", to: "key", label: "利用する" }],
        },
      }),
    ),
  );
  expect(created.markdown).toContain("monet:visualization/");
  expect(created.url).toContain(`?graph=${created.id}`);
  expect(created.sources).toHaveLength(1);

  const updated = JSON.parse(
    Result.unwrap(
      await handlers.updateVisualization({
        noteId: page.id,
        id: created.id,
        expectedRevision: created.revision,
        title: "決済の関係図（更新）",
        changes: [
          {
            op: "put",
            item: {
              kind: "node",
              id: "api",
              label: "決済 API v2",
              evidence: [{ noteId: page.id, quote: "決済 API" }],
              inferred: false,
            },
          },
        ],
      }),
    ),
  );
  expect(updated.revision).toBe(2);
  expect(updated.title).toBe("決済の関係図（更新）");
  expect(updated.data.nodes[0]?.label).toBe("決済 API v2");

  const listed = JSON.parse(
    Result.unwrap(handlers.listVisualizations({ noteId: page.id })),
  );
  expect(listed).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        id: created.id,
        kind: "relation",
        title: "決済の関係図（更新）",
      }),
    ]),
  );

  const read = JSON.parse(
    Result.unwrap(
      handlers.readVisualization({ noteId: page.id, id: created.id }),
    ),
  );
  expect(read.url).toContain(`?graph=${created.id}`);
  expect(read.graphChanged).toBe(true);

  const deleted = JSON.parse(
    Result.unwrap(
      await handlers.deleteVisualization(
        {
          noteId: page.id,
          id: created.id,
          expectedRevision: updated.revision,
          title: updated.title,
        },
        new AbortController().signal,
      ),
    ),
  );
  expect(deleted.id).toBe(created.id);
});
