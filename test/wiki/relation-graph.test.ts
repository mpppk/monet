import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { openDatabase } from "../../src/db/index.ts";
import {
  createTaskRepository,
  requireWikiId,
} from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  type GraphItem,
  patchNote,
  resolveSourceExcerpt,
  sourceRange,
} from "../../src/wiki/relation-graph.ts";
import { createRelationGraphService } from "../../src/wiki/relation-graph-service.ts";
import { makeGraphToolHandlers } from "../../src/wiki/relation-graph-tools.ts";

const get = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
const setup = () => {
  const { db } = get(openDatabase(":memory:"));
  const wiki = createWikiRepository(db);
  const tasks = createTaskRepository(db);
  const wikiId = get(
    requireWikiId(get(tasks.createTask({ name: "図のテスト" }))),
  );
  const a = get(
    wiki.createPage({
      wikiId,
      title: "目標",
      aliases: [],
      body: "登録率30%\n\n変更しないメモ",
    }),
  );
  const b = get(
    wiki.createPage({
      wikiId,
      title: "施策",
      aliases: [],
      body: "登録フロー改善",
    }),
  );
  const c = get(
    wiki.createPage({
      wikiId,
      title: "対象外",
      aliases: [],
      body: "選んでいないノート",
    }),
  );
  const history = createWikiHistoryRepository(db);
  const allowed = new Set([a.id, b.id, c.id]);
  const target: GraphItem = {
    kind: "node",
    id: "target",
    label: "登録率30%",
    evidence: [{ noteId: a.id, quote: "登録率30%" }],
    inferred: false,
  };
  const plan: GraphItem = {
    kind: "node",
    id: "plan",
    label: "登録を簡略化",
    evidence: [{ noteId: b.id, quote: "登録フロー改善" }],
    inferred: false,
  };
  const edge: GraphItem = {
    kind: "edge",
    id: "rel",
    label: "改善する",
    from: "plan",
    to: "target",
    evidence: [{ noteId: c.id, quote: "選んでいないノート" }],
    inferred: false,
  };
  let reply: unknown = [target, plan, edge];
  let prompt = "";
  const gen = async (input: string) => {
    prompt = input;
    return JSON.stringify(reply);
  };
  const service = createRelationGraphService(db, gen);
  const create = async () =>
    get(
      await service.create(
        "登録改善",
        [{ noteId: a.id }, { noteId: b.id }],
        allowed,
      ),
    );
  const editA = (body: string) =>
    get(wiki.updatePage(a.id, { title: a.title, aliases: [], body }));
  return {
    a,
    b,
    c,
    db,
    wiki,
    allowed,
    history,
    target,
    service,
    create,
    editA,
    gen,
    reply: (value: unknown) => {
      reply = value;
    },
    prompt: () => prompt,
  };
};

test("複数ノートから保存し、範囲外の根拠を捨て、どの参照ノートからも再取得できる", async () => {
  const s = setup();
  const graph = await s.create();
  const reopened = createRelationGraphService(s.db, s.gen);
  expect(get(reopened.list(s.a.id, s.allowed))).toEqual(
    get(reopened.list(s.b.id, s.allowed)),
  );
  expect(get(reopened.get(graph.id, s.allowed)).state.items[2]).toMatchObject({
    kind: "edge",
    evidence: [],
    inferred: true,
  });
  expect(s.prompt()).not.toContain("選んでいないノート");
  expect(get(reopened.list(s.a.id, new Set([s.a.id])))).toEqual([]);
  expect(Result.isFailure(reopened.get(graph.id, new Set([s.a.id])))).toBe(
    true,
  );
});

test("ノートの差分だけを選んで反映し、位置と未承認の要素を保持する", async () => {
  const s = setup();
  const graph = await s.create();
  const moved = graph.state.items.map((item) =>
    item.kind === "node" && item.id === "target"
      ? { ...item, x: 180, y: 130 }
      : item,
  );
  const edited = get(
    s.service.edit(graph.id, graph.revision, graph.title, moved, s.allowed),
  );
  s.editA("登録率35%\n\n変更しないメモ");
  s.reply([
    {
      op: "put",
      item: {
        ...s.target,
        label: "登録率35%",
        evidence: [{ noteId: s.a.id, quote: "登録率35%" }],
      },
    },
    { op: "remove", id: "rel" },
  ]);
  const preview = get(
    await s.service.preview(graph.id, edited.revision, "graph", s.allowed),
  );
  expect(preview.entries).toHaveLength(2);
  expect(preview.entries[0]?.conflict).toBe(false);
  expect(get(s.service.get(graph.id, s.allowed)).state.items[0]?.label).toBe(
    "登録率30%",
  );
  const next = get(
    s.service.apply(graph.id, preview.id, [0], [], [], s.allowed),
  );
  expect(next.state.items[0]).toMatchObject({
    label: "登録率35%",
    x: 180,
    y: 130,
  });
  expect(next.state.items).toHaveLength(3);
  expect(get(s.service.get(graph.id, s.allowed)).notesChanged).toBe(true);
});

test("両側の編集とプレビュー後の版更新を検出し、承認前に書き込まない", async () => {
  const s = setup();
  const graph = await s.create();
  const updated = get(
    s.service.edit(
      graph.id,
      graph.revision,
      graph.title,
      graph.state.items.map((item) =>
        item.id === "target" ? { ...item, label: "登録率40%" } : item,
      ),
      s.allowed,
    ),
  );
  s.editA("登録率35%\n\n変更しないメモ");
  s.reply([
    {
      itemId: "target",
      noteId: s.a.id,
      before: "登録率35%",
      after: "登録率40%",
    },
  ]);
  const plan = get(
    await s.service.preview(graph.id, updated.revision, "notes", s.allowed),
  );
  expect(plan.entries[0]?.conflict).toBe(true);
  expect(
    Result.isFailure(
      s.service.apply(graph.id, plan.id, [0], [], [], s.allowed),
    ),
  ).toBe(true);
  s.editA("登録率36%\n\n変更しないメモ");
  expect(
    Result.isFailure(
      s.service.apply(graph.id, plan.id, [0], [0], [], s.allowed),
    ),
  ).toBe(true);
  expect(get(s.wiki.getPage(s.a.id)).body).toBe("登録率36%\n\n変更しないメモ");
  s.reply([
    {
      itemId: "target",
      noteId: s.a.id,
      before: "登録率36%",
      after: "登録率40%",
    },
  ]);
  const retry = get(
    await s.service.preview(graph.id, updated.revision, "notes", s.allowed),
  );
  expect(
    Result.isFailure(
      s.service.apply(graph.id, retry.id, [0], [0], [], new Set([s.a.id])),
    ),
  ).toBe(true);
  get(s.service.apply(graph.id, retry.id, [0], [0], [], s.allowed));
  expect(get(s.wiki.getPage(s.a.id)).body).toBe("登録率40%\n\n変更しないメモ");
  expect(get(s.wiki.getPage(s.b.id)).body).toBe("登録フロー改善");
  expect(get(s.history.listPageVersions(s.a.id))[0]?.body).toBe(
    "登録率40%\n\n変更しないメモ",
  );
});

test("部分参照は周囲の位置から追い、曖昧な置換や範囲外の置換を拒否する", () => {
  const source = sourceRange("導入\n\n以前の案\n\n補足", {
    noteId: "a",
    excerpt: "以前の案",
  });
  expect(resolveSourceExcerpt("導入\n\n更新案\n\n補足", source)).toBe("更新案");
  expect(resolveSourceExcerpt("別の導入と補足", source)).toBeUndefined();
  expect(
    patchNote(
      {
        id: "a",
        title: "テスト",
        body: "導入\n\n更新案\n\n補足",
        excerpt: "更新案",
      },
      [{ itemId: "x", noteId: "a", before: "補足", after: "外を変更" }],
    ),
  ).toBeUndefined();
  expect(
    patchNote({ id: "a", title: "テスト", body: "同じ\n\n同じ" }, [
      { itemId: "x", noteId: "a", before: "同じ", after: "変更" },
    ]),
  ).toBeUndefined();
});

test("図から同期したノートを、同期前に開いていたエディタが上書きしない", async () => {
  const s = setup();
  const graph = await s.create();
  const edited = get(
    s.service.edit(
      graph.id,
      graph.revision,
      graph.title,
      graph.state.items.map((item) =>
        item.id === "target" ? { ...item, label: "登録率40%" } : item,
      ),
      s.allowed,
    ),
  );
  s.reply([
    {
      itemId: "target",
      noteId: s.a.id,
      before: "登録率30%",
      after: "登録率40%",
    },
  ]);
  const review = get(
    await s.service.preview(graph.id, edited.revision, "notes", s.allowed),
  );
  get(s.service.apply(graph.id, review.id, [0], [], [], s.allowed));
  const stale = s.wiki.updatePage(
    s.a.id,
    { title: s.a.title, aliases: [], body: "登録率30%\n\n手元の下書き" },
    undefined,
    s.a.updatedAt.getTime(),
  );
  expect(Result.isFailure(stale)).toBe(true);
  expect(get(s.wiki.getPage(s.a.id)).body).toBe("登録率40%\n\n変更しないメモ");
});

test("会話の構成を保存し、位置を保って差分編集する。古い版と範囲外の読み書きは拒否する", () => {
  const s = setup();
  const graph = get(
    s.service.createFromItems(
      "会話の関係図",
      [{ noteId: s.a.id }, { noteId: s.b.id }],
      [s.target],
      s.allowed,
    ),
  );
  expect(s.prompt()).toBe("");
  const saved = get(
    s.service.edit(
      graph.id,
      1,
      graph.title,
      [{ ...s.target, x: 100, y: 120 }],
      s.allowed,
    ),
  );
  const change = {
    op: "put" as const,
    item: {
      ...s.target,
      label: "会話で決めた名前",
      evidence: [{ noteId: s.a.id, quote: "原文にない文字列" }],
    },
  };
  expect(
    Result.isFailure(
      s.service.editChanges(graph.id, 1, undefined, [change], s.allowed),
    ),
  ).toBe(true);
  const restricted = new Set([s.a.id]);
  expect(get(s.service.list(s.a.id, restricted))).toEqual([]);
  expect(
    Result.isFailure(
      s.service.editChanges(
        graph.id,
        saved.revision,
        undefined,
        [change],
        restricted,
      ),
    ),
  ).toBe(true);
  const edited = get(
    s.service.editChanges(
      graph.id,
      saved.revision,
      undefined,
      [change],
      s.allowed,
    ),
  );
  expect(edited.state.items[0]).toMatchObject({
    label: "会話で決めた名前",
    evidence: [],
    inferred: true,
    x: 100,
    y: 120,
  });
  expect(get(s.wiki.getPage(s.a.id)).body).toBe(s.a.body);
});

test("削除は確認を必須にし、確認中に図が変われば失敗する", async () => {
  const s = setup();
  const graph = await s.create();
  const input = { id: graph.id, title: graph.title, revision: graph.revision };
  const signal = new AbortController().signal;
  const deps = {
    service: s.service,
    getAllowed: () => Result.succeed(s.allowed),
    taskId: "test",
  };
  const withoutConfirm = makeGraphToolHandlers(deps);
  expect(await withoutConfirm.deleteGraph(input, signal)).toHaveProperty(
    "isError",
    true,
  );
  const declined = makeGraphToolHandlers({
    ...deps,
    confirm: async () => false,
  });
  expect(await declined.deleteGraph(input, signal)).toHaveProperty(
    "isError",
    true,
  );
  const racing = makeGraphToolHandlers({
    ...deps,
    confirm: async () => {
      get(
        s.service.edit(
          graph.id,
          graph.revision,
          graph.title,
          graph.state.items,
          s.allowed,
        ),
      );
      return true;
    },
  });
  expect(await racing.deleteGraph(input, signal)).toHaveProperty(
    "isError",
    true,
  );
  const allowed = makeGraphToolHandlers({ ...deps, confirm: async () => true });
  expect(
    await allowed.deleteGraph(
      { ...input, title: "違う名前", revision: 2 },
      signal,
    ),
  ).toHaveProperty("isError", true);
  expect(
    await allowed.deleteGraph({ ...input, revision: 2 }, signal),
  ).not.toHaveProperty("isError");
  expect(get(s.service.list(s.a.id, s.allowed))).toEqual([]);
  expect(get(s.service.list(s.b.id, s.allowed))).toEqual([]);
  expect(get(s.wiki.getPage(s.a.id)).body).toBe(s.a.body);
});

test("マージ元を参照する関係図は元の根拠を保持し、転送先から読めるが同期は拒否する", async () => {
  const s = setup();
  const graph = await s.create();
  const p = get(s.wiki.mergePreview(s.a.id, s.c.id));
  expect(p.graphCount).toBe(1);
  const merged = get(
    s.wiki.mergePages({
      sourceId: s.a.id,
      targetId: s.c.id,
      sourceUpdatedAt: p.source.updatedAt.getTime(),
      targetUpdatedAt: p.target.updatedAt.getTime(),
      body: "整理後の本文",
    }),
  );
  expect(
    get(s.service.list(s.c.id, s.allowed, merged.redirectedPageIds)),
  ).toEqual([{ id: graph.id, title: graph.title }]);
  const saved = get(s.service.get(graph.id, s.allowed));
  expect(saved.mergedSources).toBe(true);
  expect(saved.state.items).toEqual(graph.state.items);
  expect(get(s.wiki.mergedSources(s.c.id))[0]?.body).toBe(s.a.body);
  expect(
    Result.isFailure(
      await s.service.preview(graph.id, graph.revision, "notes", s.allowed),
    ),
  ).toBe(true);
});
