import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Result } from "@praha/byethrow";
import type { Visualization } from "../../src/chat/visualization.ts";
import { openDatabase } from "../../src/db/index.ts";
import {
  createTaskRepository,
  requireWikiId,
} from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  parseVisualizationExportZip,
  visualizationExportZip,
} from "../../src/wiki/visualization-export.ts";
import {
  parseVisualizationReference,
  visualizationImages,
  visualizationMarkdown,
} from "../../src/wiki/visualization-references.ts";

const unwrap = <T>(r: Result.Result<T, unknown>): T => {
  if (Result.isFailure(r)) throw r.error;
  return r.value;
};
const data: Visualization = {
  kind: "bar",
  title: "売上",
  categories: ["4月"],
  series: [{ name: "A", values: [1] }],
};

test("独立した図の版、競合、同一スコープ、履歴、削除、エクスポート", () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const wiki = createWikiRepository(db);
  const history = createWikiHistoryRepository(db);
  const tasks = createTaskRepository(db);
  const wikiId = unwrap(requireWikiId(unwrap(tasks.createTask({ name: "A" }))));
  const other = unwrap(
    wiki.ensureTaskScopeWiki(unwrap(tasks.createTask({ name: "B" })).id),
  );
  const first = unwrap(wiki.createVisualization(wikiId, data, "chat:tool"));
  expect(unwrap(wiki.createVisualization(wikiId, data, "chat:tool")).id).toBe(
    first.id,
  );
  expect(Result.isFailure(wiki.getVisualization(other, first.id))).toBe(true);
  expect(
    Result.isFailure(wiki.createVisualization(wikiId, { ...data, series: [] })),
  ).toBe(true);
  const latest = visualizationMarkdown("売上", first.id);
  const fixed = visualizationMarkdown("売上", first.id, 1);
  const page = unwrap(
    wiki.createPage({ wikiId, title: "A", aliases: [], body: latest }),
  );
  const second = unwrap(
    wiki.createPage({
      wikiId,
      title: "B",
      aliases: [],
      body: latest + "\n" + fixed,
    }),
  );
  const v1 = unwrap(history.listPageVersions(page.id))[0];
  if (!v1) throw Error("missing version");
  const cp = unwrap(history.createCheckpoint({ wikiId, name: "before" }));
  const next = unwrap(
    wiki.updateVisualization(wikiId, first.id, 1, { ...data, title: "新版" }),
  );
  expect(next.revision).toBe(2);
  expect(
    Result.isFailure(wiki.updateVisualization(wikiId, first.id, 1, data)),
  ).toBe(true);
  expect(unwrap(wiki.getVisualization(wikiId, first.id, 1)).data.title).toBe(
    "売上",
  );
  expect(unwrap(wiki.getVisualization(wikiId, first.id)).data.title).toBe(
    "新版",
  );
  expect(
    unwrap(wiki.pinVisualizationBody(wikiId, page.body, v1.visualizationSeq)),
  ).toBe(fixed);
  expect(
    unwrap(wiki.exportVisualizations(wikiId, second.body)).visualizations,
  ).toHaveLength(2);
  expect(Result.isFailure(wiki.deleteVisualization(wikiId, first.id, 2))).toBe(
    true,
  );
  unwrap(history.restoreCheckpoint(cp.id));
  expect(unwrap(wiki.getPage(page.id)).body).toBe(fixed);
  unwrap(wiki.deletePage(page.id));
  unwrap(wiki.deletePage(second.id));
  expect(unwrap(wiki.getVisualization(wikiId, first.id)).revision).toBe(2);
  unwrap(wiki.deleteVisualization(wikiId, first.id, 2));
  expect(Result.isFailure(wiki.getVisualization(wikiId, first.id))).toBe(true);
  expect(unwrap(wiki.getVisualization(wikiId, first.id, 1)).data.title).toBe(
    "売上",
  );
  expect(Result.isFailure(wiki.getVisualization(wikiId, first.id, 999))).toBe(
    true,
  );
});
test("Markdownの画像参照だけを認識し、外部URLやコードを対象にしない", () => {
  const id = crypto.randomUUID();
  const md = visualizationMarkdown("A [B]", id);
  expect(visualizationImages(md)).toHaveLength(1);
  expect(visualizationImages("`" + md + "`")).toEqual([]);
  expect(
    parseVisualizationReference("https://example.org/" + id),
  ).toBeUndefined();
  expect(
    parseVisualizationReference("monet:visualization/" + id + "?revision=NaN"),
  ).toBeUndefined();
});

test("図のリソースと版はデータベースを閉じて再び開いても残る", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "monet-visualization-"));
  try {
    const first = unwrap(openDatabase(path.join(dir, "db.sqlite")));
    const wikiId = unwrap(
      requireWikiId(
        unwrap(createTaskRepository(first.db).createTask({ name: "persist" })),
      ),
    );
    const repo = createWikiRepository(first.db);
    const chart = unwrap(repo.createVisualization(wikiId, data));
    unwrap(
      repo.updateVisualization(wikiId, chart.id, 1, { ...data, title: "新版" }),
    );
    first.sqlite.close();
    const second = unwrap(openDatabase(path.join(dir, "db.sqlite")));
    try {
      const recovered = createWikiRepository(second.db);
      expect(
        unwrap(recovered.getVisualization(wikiId, chart.id)).data.title,
      ).toBe("新版");
      expect(
        unwrap(recovered.getVisualization(wikiId, chart.id, 1)).data.title,
      ).toBe("売上");
    } finally {
      second.sqlite.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("ZIP復元は新規DBで元IDと疎な固定版を保持し、別Wiki衝突は remap、既存本文と同一図を守る", () => {
  const first = unwrap(openDatabase(":memory:"));
  const source = createWikiRepository(first.db);
  const tasks = createTaskRepository(first.db);
  const sourceWiki = unwrap(
    requireWikiId(unwrap(tasks.createTask({ name: "source" }))),
  );
  const chart = unwrap(source.createVisualization(sourceWiki, data));
  unwrap(
    source.updateVisualization(sourceWiki, chart.id, 1, {
      ...data,
      title: "中間",
    }),
  );
  unwrap(
    source.updateVisualization(sourceWiki, chart.id, 2, {
      ...data,
      title: "新版",
    }),
  );
  const body = [
    visualizationMarkdown("初版", chart.id, 1),
    visualizationMarkdown("最新版", chart.id),
  ].join("\n\n");
  const output = unwrap(source.exportVisualizations(sourceWiki, body));
  expect(output.visualizations.map((row) => row.revision)).toEqual([1, 3]);
  const bundle = parseVisualizationExportZip(visualizationExportZip(output));
  const otherWiki = unwrap(
    source.ensureTaskScopeWiki(unwrap(tasks.createTask({ name: "target" })).id),
  );
  const target = unwrap(
    source.createPage({
      wikiId: otherWiki,
      title: "対象",
      aliases: [],
      body: "既存本文",
    }),
  );
  const preview = unwrap(
    source.previewVisualizationImport(otherWiki, target.id, bundle),
  );
  expect(preview).toMatchObject({ created: 1, reused: 0, revisions: 2 });
  unwrap(
    source.updatePage(target.id, {
      title: target.title,
      aliases: [],
      body: "新しい既存本文",
    }),
  );
  expect(
    Result.isFailure(
      source.importVisualizationBundle(
        otherWiki,
        target.id,
        bundle,
        preview.expectedUpdatedAt,
      ),
    ),
  ).toBe(true);
  expect(unwrap(source.listVisualizations(otherWiki))).toEqual([]);
  const updatedPreview = unwrap(
    source.previewVisualizationImport(otherWiki, target.id, bundle),
  );
  const imported = unwrap(
    source.importVisualizationBundle(
      otherWiki,
      target.id,
      bundle,
      updatedPreview.expectedUpdatedAt,
    ),
  );
  expect(imported.page.body.startsWith("新しい既存本文")).toBe(true);
  const refs = visualizationImages(imported.page.body);
  expect(refs.map((row) => row.revision)).toEqual([1, 3]);
  const id = refs[0]?.id;
  if (!id) throw Error("no chart");
  expect(id).not.toBe(chart.id);
  expect(refs[1]?.id).toBe(id);
  expect(unwrap(source.getVisualization(otherWiki, id, 1)).data.title).toBe(
    "売上",
  );
  expect(unwrap(source.getVisualization(otherWiki, id, 3)).data.title).toBe(
    "新版",
  );
  expect(Result.isFailure(source.getVisualization(otherWiki, id, 2))).toBe(
    true,
  );
  expect(Result.isFailure(source.getVisualization(otherWiki, chart.id))).toBe(
    true,
  );
  expect(unwrap(source.getVisualization(sourceWiki, chart.id)).data.title).toBe(
    "新版",
  );
  const sameNote = unwrap(
    source.createPage({
      wikiId: sourceWiki,
      title: "同じWiki",
      aliases: [],
      body: "",
    }),
  );
  const samePreview = unwrap(
    source.previewVisualizationImport(sourceWiki, sameNote.id, bundle),
  );
  expect(samePreview).toMatchObject({ created: 0, reused: 1, revisions: 2 });
  const same = unwrap(
    source.importVisualizationBundle(
      sourceWiki,
      sameNote.id,
      bundle,
      samePreview.expectedUpdatedAt,
    ),
  );
  expect(visualizationImages(same.page.body).map((r) => r.id)).toEqual([
    chart.id,
    chart.id,
  ]);

  const fresh = unwrap(openDatabase(":memory:"));
  const freshRepo = createWikiRepository(fresh.db);
  const freshWiki = unwrap(
    requireWikiId(
      unwrap(createTaskRepository(fresh.db).createTask({ name: "fresh" })),
    ),
  );
  const freshNote = unwrap(
    freshRepo.createPage({
      wikiId: freshWiki,
      title: "復元",
      aliases: [],
      body: "",
    }),
  );
  const freshPreview = unwrap(
    freshRepo.previewVisualizationImport(freshWiki, freshNote.id, bundle),
  );
  const restored = unwrap(
    freshRepo.importVisualizationBundle(
      freshWiki,
      freshNote.id,
      bundle,
      freshPreview.expectedUpdatedAt,
    ),
  );
  expect(restored.page.body).toBe(bundle.markdown);
  expect(
    unwrap(freshRepo.getVisualization(freshWiki, chart.id, 1)).data.title,
  ).toBe("売上");
  expect(unwrap(freshRepo.getVisualization(freshWiki, chart.id)).revision).toBe(
    3,
  );
  unwrap(
    freshRepo.updateVisualization(freshWiki, chart.id, 3, {
      ...data,
      title: "さらに新版",
    }),
  );
  expect(
    unwrap(freshRepo.getVisualization(freshWiki, chart.id, 3)).data.title,
  ).toBe("新版");
  expect(
    visualizationImages(unwrap(freshRepo.getPage(freshNote.id)).body).map(
      (r) => r.revision,
    ),
  ).toEqual([1, 3]);

  const colliding = {
    ...bundle,
    visualizations: bundle.visualizations.map((row) => ({
      ...row,
      data: { ...row.data, title: "違うデータ" },
    })),
  };
  const another = unwrap(
    freshRepo.createPage({
      wikiId: freshWiki,
      title: "collision",
      aliases: [],
      body: "",
    }),
  );
  const collisionPreview = unwrap(
    freshRepo.previewVisualizationImport(freshWiki, another.id, colliding),
  );
  const remapped = unwrap(
    freshRepo.importVisualizationBundle(
      freshWiki,
      another.id,
      colliding,
      collisionPreview.expectedUpdatedAt,
    ),
  );
  expect(visualizationImages(remapped.page.body)[0]?.id).not.toBe(chart.id);
  expect(
    unwrap(freshRepo.getVisualization(freshWiki, chart.id, 3)).data.title,
  ).toBe("新版");

  const huge = unwrap(
    freshRepo.createPage({
      wikiId: freshWiki,
      title: "large",
      aliases: [],
      body: "x".repeat(100_000),
    }),
  );
  const before = unwrap(freshRepo.listVisualizations(freshWiki)).length;
  expect(
    Result.isFailure(
      freshRepo.importVisualizationBundle(
        freshWiki,
        huge.id,
        colliding,
        huge.updatedAt.getTime(),
      ),
    ),
  ).toBe(true);
  expect(unwrap(freshRepo.listVisualizations(freshWiki))).toHaveLength(before);
  first.sqlite.close();
  fresh.sqlite.close();
});

test("関係図（kind: relation）を図リソースとして保存・更新・ZIP書き出し復元できる", () => {
  const first = unwrap(openDatabase(":memory:"));
  try {
    const repo = createWikiRepository(first.db);
    const tasks = createTaskRepository(first.db);
    const wikiId = unwrap(
      requireWikiId(unwrap(tasks.createTask({ name: "relation-zip" }))),
    );
    const relation: Visualization = {
      kind: "relation",
      title: "構成図",
      nodes: [
        { id: "ui", label: "Web UI", x: 16, y: 18 },
        { id: "api", label: "API", x: 336, y: 18 },
      ],
      edges: [{ id: "e1", from: "ui", to: "api", label: "呼び出す" }],
    };
    const created = unwrap(repo.createVisualization(wikiId, relation));
    expect(created.data.kind).toBe("relation");
    const updated = unwrap(
      repo.updateVisualization(wikiId, created.id, 1, {
        ...relation,
        title: "更新後の構成図",
      }),
    );
    expect(updated.revision).toBe(2);
    expect(
      unwrap(repo.getVisualization(wikiId, created.id, 1)).data.title,
    ).toBe("構成図");
    const md = visualizationMarkdown("更新後の構成図", created.id);
    const exported = unwrap(repo.exportVisualizations(wikiId, md));
    const parsed = parseVisualizationExportZip(
      visualizationExportZip(exported),
    );
    expect(parsed.visualizations[0]?.data).toEqual({
      ...relation,
      title: "更新後の構成図",
    });
  } finally {
    first.sqlite.close();
  }
});
