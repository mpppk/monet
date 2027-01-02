import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { relationToGraphItems } from "../../src/chat/visualization.ts";
import { openDatabase } from "../../src/db/index.ts";
import { MIGRATIONS, runMigrations } from "../../src/db/migrate.ts";
import * as schema from "../../src/db/schema.ts";
import {
  createTaskRepository,
  requireWikiId,
} from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  overlappingFrames,
  relationFrames,
} from "../../src/wiki/relation-frames.ts";
import {
  type GraphItem,
  graphLayout,
  patchNote,
  resolveSourceExcerpt,
  sourceRange,
} from "../../src/wiki/relation-graph.ts";
import { createRelationGraphService } from "../../src/wiki/relation-graph-service.ts";
import { createWikiToolHandlers } from "../../src/wiki/tools.ts";

const get = <T>(result: Result.Result<T, unknown>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};
const setup = () => {
  const { db } = get(openDatabase(":memory:"));
  const wiki = createWikiRepository(db);
  const tasks = createTaskRepository(db);
  const task = get(tasks.createTask({ name: "図のテスト" }));
  const wikiId = get(requireWikiId(task));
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
    tasks,
    taskId: task.id,
    allowed,
    history,
    target,
    plan,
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
    await s.service.apply(graph.id, preview.id, [0], [], [], s.allowed),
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
      await s.service.apply(graph.id, plan.id, [0], [], [], s.allowed),
    ),
  ).toBe(true);
  s.editA("登録率36%\n\n変更しないメモ");
  expect(
    Result.isFailure(
      await s.service.apply(graph.id, plan.id, [0], [0], [], s.allowed),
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
      await s.service.apply(
        graph.id,
        retry.id,
        [0],
        [0],
        [],
        new Set([s.a.id]),
      ),
    ),
  ).toBe(true);
  get(await s.service.apply(graph.id, retry.id, [0], [0], [], s.allowed));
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
  get(await s.service.apply(graph.id, review.id, [0], [], [], s.allowed));
  const stale = s.wiki.updatePage(
    s.a.id,
    { title: s.a.title, aliases: [], body: "登録率30%\n\n手元の下書き" },
    undefined,
    s.a.updatedAt.getTime(),
  );
  expect(Result.isFailure(stale)).toBe(true);
  expect(get(s.wiki.getPage(s.a.id)).body).toBe("登録率40%\n\n変更しないメモ");
});

test("会話の構成を保存し、位置を保って差分編集する。古い版と範囲外の読み書きは拒否する", async () => {
  const s = setup();
  const graph = get(
    await s.service.createFromItems(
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
      await s.service.editChanges(graph.id, 1, undefined, [change], s.allowed),
    ),
  ).toBe(true);
  const restricted = new Set([s.a.id]);
  expect(get(s.service.list(s.a.id, restricted))).toEqual([]);
  expect(
    Result.isFailure(
      await s.service.editChanges(
        graph.id,
        saved.revision,
        undefined,
        [change],
        restricted,
      ),
    ),
  ).toBe(true);
  const edited = get(
    await s.service.editChanges(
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
  const input = {
    noteId: s.a.id,
    id: graph.id,
    title: graph.title,
    expectedRevision: graph.revision,
  };
  const signal = new AbortController().signal;
  const deps = {
    wiki: s.wiki,
    tasks: s.tasks,
    relationGraphs: s.service,
  };
  const withoutConfirm = createWikiToolHandlers(deps, { taskId: s.taskId });
  expect(
    Result.isFailure(await withoutConfirm.deleteVisualization(input, signal)),
  ).toBe(true);
  const declined = createWikiToolHandlers(deps, {
    taskId: s.taskId,
    confirmVisualizationDelete: async () => false,
  });
  expect(
    Result.isFailure(await declined.deleteVisualization(input, signal)),
  ).toBe(true);
  const racing = createWikiToolHandlers(deps, {
    taskId: s.taskId,
    confirmVisualizationDelete: async () => {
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
  expect(
    Result.isFailure(await racing.deleteVisualization(input, signal)),
  ).toBe(true);
  const allowed = createWikiToolHandlers(deps, {
    taskId: s.taskId,
    confirmVisualizationDelete: async () => true,
  });
  expect(
    Result.isFailure(
      await allowed.deleteVisualization(
        { ...input, title: "違う名前", expectedRevision: 2 },
        signal,
      ),
    ),
  ).toBe(true);
  expect(
    Result.isSuccess(
      await allowed.deleteVisualization(
        { ...input, expectedRevision: 2 },
        signal,
      ),
    ),
  ).toBe(true);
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

test("0085 マイグレーションで既存の note_relation_graphs が visualization_resources へ移行される", () => {
  const sqlite = new Database(":memory:");
  try {
    sqlite.exec("PRAGMA foreign_keys = ON;");
    const before = MIGRATIONS.filter(
      (m) => m.name !== "0085_unify_relation_visualizations",
    );
    runMigrations(sqlite, before);
    const now = Date.now();
    sqlite
      .query("INSERT INTO wikis (id, name, created_at) VALUES (?, ?, ?)")
      .run("w1", "Wiki", now);
    sqlite
      .query(
        "INSERT INTO wiki_pages (id, wiki_id, title, aliases, body, origin, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run("p1", "w1", "目標", "[]", "登録率30%", "manual", now, now);
    const graphId = crypto.randomUUID();
    const legacyState = {
      sources: [{ noteId: "p1" }],
      items: [
        {
          kind: "node",
          id: "n1",
          label: "登録率30%",
          x: 16,
          y: 18,
          evidence: [{ noteId: "p1", quote: "登録率30%" }],
          inferred: false,
        },
        {
          kind: "node",
          id: "n2",
          label: "改善施策",
          x: 336,
          y: 18,
          evidence: [],
          inferred: true,
        },
        {
          kind: "edge",
          id: "e1",
          from: "n2",
          to: "n1",
          label: "改善する",
          evidence: [],
          inferred: true,
        },
      ],
      baseline: [],
      reviewedVersions: { p1: "hash-1" },
    };
    sqlite
      .query(
        "INSERT INTO note_relation_graphs (id, title, revision, state) VALUES (?, ?, ?, ?)",
      )
      .run(graphId, "移行対象の関係図", 2, JSON.stringify(legacyState));

    const applied = runMigrations(sqlite);
    expect(applied).toEqual(["0085_unify_relation_visualizations"]);

    const db = drizzle(sqlite, { schema });
    const wiki = createWikiRepository(db);
    const visual = get(wiki.getVisualization("w1", graphId));
    expect(visual.revision).toBe(2);
    expect(visual.data).toEqual({
      kind: "relation",
      title: "移行対象の関係図",
      nodes: [
        {
          id: "n1",
          label: "登録率30%",
          x: 16,
          y: 18,
          evidence: [{ noteId: "p1", quote: "登録率30%" }],
          inferred: false,
        },
        {
          id: "n2",
          label: "改善施策",
          x: 336,
          y: 18,
          evidence: [],
          inferred: true,
        },
      ],
      edges: [
        {
          id: "e1",
          from: "n2",
          to: "n1",
          label: "改善する",
          evidence: [],
          inferred: true,
        },
      ],
    });
    expect(visual.relationSync?.sources).toEqual([{ noteId: "p1" }]);
    const service = createRelationGraphService(db, async () => "[]");
    const loaded = get(service.get(graphId, new Set(["p1"])));
    expect(loaded.title).toBe("移行対象の関係図");
    expect(loaded.revision).toBe(2);
    expect(loaded.state.items).toHaveLength(3);
  } finally {
    sqlite.close();
  }
});

test("分類と説明は図だけの情報として扱い、差分で触れなければ残す", async () => {
  const s = setup();
  const graph = await s.create();
  const edited = get(
    s.service.edit(
      graph.id,
      graph.revision,
      graph.title,
      graph.state.items.map((item) =>
        item.id === "target"
          ? { ...item, group: "目標", description: "四半期で見直す。" }
          : item,
      ),
      s.allowed,
    ),
  );
  const target = (row: typeof edited) =>
    row.state.items.find((item) => item.id === "target");
  expect(target(edited)).toMatchObject({
    group: "目標",
    description: "四半期で見直す。",
  });
  // ノートに書き戻す対象ではないので、未同期の変更にしない。
  expect(get(s.service.get(graph.id, s.allowed)).graphChanged).toBe(false);
  // AI の同期の提案は分類と説明を含まない。適用しても消えない。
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
  ]);
  const review = get(
    await s.service.preview(graph.id, edited.revision, "graph", s.allowed),
  );
  get(await s.service.apply(graph.id, review.id, [0], [], [], s.allowed));
  const synced = get(s.service.get(graph.id, s.allowed));
  expect(target(synced)).toMatchObject({
    label: "登録率35%",
    group: "目標",
    description: "四半期で見直す。",
  });
  // 空文字を渡した項目だけを消す。
  const cleared = get(
    await s.service.editChanges(
      graph.id,
      synced.revision,
      undefined,
      [{ op: "put", item: { ...s.target, group: "" } }],
      s.allowed,
    ),
  );
  expect(target(cleared)?.group).toBeUndefined();
  expect(target(cleared)?.description).toBe("四半期で見直す。");
});

test("同期や差分で増えたノードだけを配置し、手で動かした位置を保つ。待つ間に変わった図は上書きしない", async () => {
  const s = setup();
  const graph = await s.create();
  const moved = get(
    s.service.edit(
      graph.id,
      graph.revision,
      graph.title,
      graph.state.items.map((item) =>
        item.id === "target" ? { ...item, x: 777, y: 333 } : item,
      ),
      s.allowed,
    ),
  );
  const positions = (row: typeof moved) =>
    new Map(
      row.state.items.flatMap((item) =>
        item.kind === "node" ? [[item.id, [item.x, item.y]] as const] : [],
      ),
    );
  const added = ["n1", "n2"].map((id) => ({
    op: "put" as const,
    item: {
      kind: "node" as const,
      id,
      label: id,
      evidence: [],
      inferred: true,
    },
  }));
  // 配置を待つ間に別の編集が保存されたら、古い版からの差分は拒否する。
  const late = s.service.editChanges(
    graph.id,
    moved.revision,
    undefined,
    added,
    s.allowed,
  );
  const saved = get(
    s.service.edit(
      graph.id,
      moved.revision,
      "先に保存した編集",
      moved.state.items,
      s.allowed,
    ),
  );
  expect(Result.isFailure(await late)).toBe(true);
  expect(get(s.service.get(graph.id, s.allowed)).title).toBe(
    "先に保存した編集",
  );

  const edited = get(
    await s.service.editChanges(
      graph.id,
      saved.revision,
      undefined,
      added,
      s.allowed,
    ),
  );
  expect(positions(edited).get("target")).toEqual([777, 333]);
  expect(positions(edited).get("plan")).toEqual(positions(moved).get("plan"));
  for (const id of ["n1", "n2"])
    expect(positions(edited).get(id)?.[1]).toBeGreaterThan(333 + 58);

  s.editA("登録率35%\n\n変更しないメモ");
  s.reply([
    {
      op: "put",
      item: {
        kind: "node",
        id: "n3",
        label: "n3",
        evidence: [],
        inferred: true,
      },
    },
  ]);
  const review = get(
    await s.service.preview(graph.id, edited.revision, "graph", s.allowed),
  );
  const synced = get(
    await s.service.apply(graph.id, review.id, [0], [], [], s.allowed),
  );
  for (const [id, at] of positions(edited))
    expect(positions(synced).get(id)).toEqual(at);
  expect(positions(synced).get("n3")).toBeDefined();
});

test("座標を保存していない以前の図は、開いても保存しても表示していた格子の位置を保つ", () => {
  const s = setup();
  const data = {
    kind: "relation" as const,
    title: "以前の図",
    nodes: ["a", "b", "c"].map((id) => ({ id, label: id })),
    edges: [{ id: "ab", from: "a", to: "b" }],
  };
  const row = get(s.wiki.createVisualization(s.a.wikiId, data));
  const shown = get(s.service.get(row.id, s.allowed));
  expect(shown.state.items).toEqual(graphLayout(relationToGraphItems(data)));
  const saved = get(
    s.service.edit(row.id, 1, "名前だけ変更", shown.state.items, s.allowed),
  );
  expect(saved.state.items).toEqual(shown.state.items);
});

test("枠を保存して読み直し、AI の差分で枠に入れたノードは重ならない位置にまとめる", async () => {
  const s = setup();
  const graph = await s.create();
  const moved = graph.state.items.map((item) =>
    item.kind === "node" && item.id === "plan"
      ? { ...item, frame: "施策", x: 700, y: 40 }
      : item,
  );
  const edited = get(
    s.service.edit(graph.id, graph.revision, graph.title, moved, s.allowed),
  );
  // 手で置いた位置と線を保ち、ノートに未同期の変更とはしない。
  const reread = get(
    createRelationGraphService(s.db, s.gen).get(graph.id, s.allowed),
  );
  expect(reread.state.items.find(({ id }) => id === "plan")).toMatchObject({
    frame: "施策",
    x: 700,
    y: 40,
  });
  expect(reread.state.items.filter(({ kind }) => kind === "edge")).toHaveLength(
    1,
  );
  expect(reread.graphChanged).toBe(false);

  // target は動かない。枠に入った既存の plan と新しい extra は、target を避けてまとまる。
  const extra: GraphItem = {
    ...s.plan,
    id: "extra",
    label: "追加",
    evidence: [],
    frame: "施策",
  };
  const updated = get(
    await s.service.editChanges(
      graph.id,
      edited.revision,
      undefined,
      [
        { op: "put", item: extra },
        {
          op: "put",
          item: {
            kind: "edge",
            id: "new",
            label: "",
            from: "extra",
            to: "target",
            evidence: [],
            inferred: true,
          },
        },
      ],
      s.allowed,
    ),
  );
  const at = (row: typeof updated, id: string) => {
    const item = row.state.items.find((entry) => entry.id === id);
    return item?.kind === "node" ? { x: item.x, y: item.y } : undefined;
  };
  expect(relationFrames(updated.state.items)[0]?.nodeIds).toEqual([
    "plan",
    "extra",
  ]);
  expect(overlappingFrames(updated.state.items)).toEqual([]);
  expect(at(updated, "target")).toEqual(at(edited, "target"));

  // 所属に触れない差分では、手で重ねた枠も動かさない。
  const overlapped = get(
    s.service.edit(
      graph.id,
      updated.revision,
      graph.title,
      updated.state.items.map((item) =>
        item.id === "target" && item.kind === "node"
          ? { ...item, ...at(updated, "plan") }
          : item,
      ),
      s.allowed,
    ),
  );
  const relabeled = get(
    await s.service.editChanges(
      graph.id,
      overlapped.revision,
      undefined,
      [{ op: "put", item: { ...s.plan, label: "改名" } }],
      s.allowed,
    ),
  );
  for (const id of ["target", "plan", "extra"])
    expect(at(relabeled, id)).toEqual(at(overlapped, id));
});
