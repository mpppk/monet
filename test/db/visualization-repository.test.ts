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
