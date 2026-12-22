import { expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createSearchRepository } from "../../src/db/search-repository.ts";
import {
  createTaskRepository,
  requireWikiId,
} from "../../src/db/task-repository.ts";
import { createWikiHistoryRepository } from "../../src/db/wiki-history-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";

const unwrap = <T>(r: Result.Result<T, unknown>): T => {
  if (Result.isFailure(r)) throw r.error;
  return r.value;
};
const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const tasks = createTaskRepository(db);
  const task = unwrap(tasks.createTask({ name: "test" }));
  const wikiId = unwrap(requireWikiId(task));
  const wiki = createWikiRepository(db);
  const history = createWikiHistoryRepository(db);
  const chats = createChatRepository(db);
  const search = createSearchRepository(db);
  const make = (
    title: string,
    aliases: string[] = [],
    body = `${title}の本文`,
    id = wikiId,
  ) => unwrap(wiki.createPage({ wikiId: id, title, aliases, body }));
  const merge = (sourceId: string, targetId: string) => {
    const p = unwrap(wiki.mergePreview(sourceId, targetId));
    return unwrap(
      wiki.mergePages({
        sourceId,
        targetId,
        sourceUpdatedAt: p.source.updatedAt.getTime(),
        targetUpdatedAt: p.target.updatedAt.getTime(),
        body: p.body,
      }),
    );
  };
  return { tasks, task, wikiId, wiki, history, chats, search, make, merge };
};

test("ノートを原子的にマージし、旧ID・検索・関連会話とQ&Aを維持、undo/redo", () => {
  const { wiki, history, chats, task, wikiId, search, make, merge } = setup();
  const source = make("旧名称", ["旧略称", "ＴＥＳＴ", "正式名称"], "元の本文");
  const target = make("正式名称", ["test", "略称"], "先の本文");
  const chat = unwrap(
    chats.createWikiChat({
      id: crypto.randomUUID(),
      taskId: task.id,
      wikiPageId: source.id,
      title: "元の会話",
      cwd: "/tmp",
    }),
  );
  const qa = unwrap(
    wiki.saveQa({
      taskId: task.id,
      wikiPageId: source.id,
      chatId: chat.id,
      messageId: "m",
      question: "問い",
      answer: "答え",
    }),
  );
  if (qa === undefined) throw new Error("Q&A was not created");
  const result = merge(source.id, target.id);
  expect(result).toMatchObject({
    id: target.id,
    title: "正式名称",
    aliases: ["test", "略称", "旧名称", "旧略称"],
    body: "先の本文\n\n---\n\n元の本文",
    redirectedPageIds: [source.id],
  });
  expect(unwrap(wiki.getPage(source.id)).id).toBe(target.id);
  expect(unwrap(wiki.listPages(wikiId)).map((row) => row.id)).toEqual([
    target.id,
  ]);
  expect(unwrap(wiki.mergedSources(target.id))).toMatchObject([
    { id: source.id, body: "元の本文" },
  ]);
  expect(unwrap(wiki.listQas(task.id, target.id)).map((row) => row.id)).toEqual(
    [qa.id],
  );
  expect(
    unwrap(chats.listWikiChats(task.id, target.id)).map((row) => row.id),
  ).toEqual([chat.id]);
  expect(
    unwrap(
      wiki.listAccessiblePages({
        groupId: "",
        taskId: task.id,
        activeWikiId: wikiId,
        pageIds: [source.id],
      }),
    ).map((row) => row.id),
  ).toEqual([target.id]);
  expect(unwrap(history.listPageVersions(source.id))[0]?.mergedIntoPageId).toBe(
    target.id,
  );
  expect(
    unwrap(search.search("旧名称")).pages.map((row) => row.pageId),
  ).toEqual([target.id]);
  expect(
    Result.isFailure(
      wiki.updatePage(source.id, {
        title: "旧",
        aliases: [],
        body: "古い編集",
      }),
    ),
  ).toBe(true);
  expect(Result.isFailure(wiki.deletePage(source.id))).toBe(true);
  const batch = unwrap(history.undoState(wikiId)).undo;
  expect(batch?.pages.map((p) => p.pageId)).toContain(source.id);
  unwrap(history.undo(wikiId));
  expect(unwrap(wiki.getPage(source.id)).body).toBe("元の本文");
  expect(unwrap(wiki.getPage(target.id)).body).toBe("先の本文");
  expect(unwrap(wiki.listQas(task.id, target.id))).toEqual([]);
  expect(unwrap(wiki.listQas(task.id, source.id))).toHaveLength(1);
  unwrap(history.undo(wikiId, true));
  expect(unwrap(wiki.getPage(source.id)).id).toBe(target.id);
  expect(unwrap(wiki.listQas(task.id, target.id))).toHaveLength(1);
});

test("マージの競合、範囲外、自己、版競合、多段転送を安全に扱う", () => {
  const { wiki, history, task, wikiId, make, merge } = setup();
  const a = make("AAA", ["collision"]);
  const b = make("BBB");
  const c = make("CCC", ["collision"]);
  const privateId = unwrap(wiki.ensureTaskScopeWiki(task.id));
  const privateNote = make("private", [], "private", privateId);
  expect(Result.isFailure(wiki.mergePreview(a.id, a.id))).toBe(true);
  expect(Result.isFailure(wiki.mergePreview(a.id, privateNote.id))).toBe(true);
  expect(unwrap(wiki.mergeCandidates(a.id)).map((p) => p.id)).not.toContain(
    privateNote.id,
  );
  const p = unwrap(wiki.mergePreview(a.id, b.id));
  expect(p.conflicts).toMatchObject([{ pageId: c.id, name: "collision" }]);
  const args = {
    sourceId: a.id,
    targetId: b.id,
    sourceUpdatedAt: p.source.updatedAt.getTime(),
    targetUpdatedAt: p.target.updatedAt.getTime(),
    body: p.body,
  };
  expect(Result.isFailure(wiki.mergePages(args))).toBe(true);
  unwrap(wiki.updatePage(c.id, { title: c.title, aliases: [], body: c.body }));
  unwrap(
    wiki.updatePage(b.id, { title: b.title, aliases: [], body: "changed" }),
  );
  expect(Result.isFailure(wiki.mergePages(args))).toBe(true);
  expect(unwrap(wiki.getPage(a.id)).id).toBe(a.id);
  merge(a.id, b.id);
  merge(b.id, c.id);
  expect(unwrap(wiki.getPage(a.id)).id).toBe(c.id);
  expect(unwrap(wiki.getPage(b.id)).id).toBe(c.id);
  expect(
    unwrap(wiki.mergedSources(c.id))
      .map((p) => p.id)
      .sort(),
  ).toEqual([a.id, b.id].sort());
  expect(Result.isFailure(wiki.mergePreview(c.id, a.id))).toBe(true);
  const mergeBatch = unwrap(history.undoState(wikiId)).undo?.batchId;
  unwrap(
    wiki.updatePage(c.id, { title: c.title, aliases: [], body: "後の変更" }),
  );
  expect(Result.isFailure(history.undo(wikiId, false, mergeBatch))).toBe(true);
  expect(unwrap(wiki.getPage(a.id)).body).toBe("後の変更");
  unwrap(history.undo(wikiId));
  unwrap(history.undo(wikiId));
  expect(unwrap(wiki.getPage(a.id)).id).toBe(b.id);
  expect(unwrap(wiki.getPage(c.id)).id).toBe(c.id);
  unwrap(history.undo(wikiId, true));
  expect(unwrap(wiki.getPage(a.id)).id).toBe(c.id);
});
