import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  createWikiContextBuilder,
  createWikiPageReader,
  WikiPageUnavailableError,
} from "../../src/wiki/context.ts";
import { createWikiPageGenerator } from "../../src/wiki/page-generation.ts";

const unwrap = <T, E>(result: Result.Result<T, E>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const tasks = createTaskRepository(db);
  const wiki = createWikiRepository(db);
  const prompts: string[] = [];
  const generate = createWikiPageGenerator({
    tasks,
    chats,
    wiki,
    readWikiPage: createWikiPageReader(wiki, tasks),
    generate: async (prompt) => {
      prompts.push(prompt);
      const term = /<term>\n([\s\S]*?)\n<\/term>/.exec(prompt)?.[1] ?? "用語";
      return `${term} の生成本文です。`;
    },
  });
  return {
    chats,
    tasks,
    wiki,
    generate,
    prompts,
    wikiContext: createWikiContextBuilder(wiki, tasks),
  };
};

const page = (
  wiki: ReturnType<typeof createWikiRepository>,
  wikiId: string,
  title: string,
  body: string,
) => unwrap(wiki.createPage({ wikiId, title, aliases: [], body }));

describe("限定ノートの選択範囲からのノート作成（#556）", () => {
  test("タスク限定ノートから作ったノートは、同じタスクのタスク限定ノートになる", async () => {
    const { tasks, wiki, generate, prompts } = setup();
    const task = unwrap(tasks.createTask({ name: "移行", directories: [] }));
    const taskWikiId = unwrap(wiki.ensureTaskScopeWiki(task.id));
    const source = page(wiki, taskWikiId, "移行手順", "Raft で合意をとる。");

    const created = unwrap(
      await generate({ taskId: task.id, pageId: source.id, term: "Raft" }),
    );
    expect(created).toMatchObject({ created: true, scope: "task" });
    expect(created.page.wikiId).toBe(taskWikiId);
    expect(prompts[0]).toContain('<source-page title="移行手順">');

    // 別のタスクからは、このタスク限定ノートを元に作れない
    const other = unwrap(tasks.createTask({ name: "別", directories: [] }));
    const denied = await generate({
      taskId: other.id,
      pageId: source.id,
      term: "合意",
    });
    expect(Result.isFailure(denied) && denied.error).toBeInstanceOf(
      WikiPageUnavailableError,
    );
  });

  test("Wiki のノートから作ったノートは、従来どおりタスクの Wiki に作る", async () => {
    const { tasks, wiki, generate } = setup();
    const task = unwrap(tasks.createTask({ name: "移行", directories: [] }));
    if (task.wikiId === null) throw new Error("Wiki がありません");
    const source = page(wiki, task.wikiId, "設計", "Paxos を使う。");
    const created = unwrap(
      await generate({ taskId: task.id, pageId: source.id, term: "Paxos" }),
    );
    expect(created).toMatchObject({ created: true, scope: "wiki" });
    expect(created.page.wikiId).toBe(task.wikiId);
  });

  test("スレッド限定ノートから作ったノートは同じスレッドに置き、別のスレッドからは作れない", async () => {
    const { chats, wiki, generate } = setup();
    const chat = unwrap(chats.createChat({ cwd: "/repo" }));
    const threadWikiId = unwrap(wiki.ensureThreadScopeWiki(chat.groupId));
    const source = page(wiki, threadWikiId, "Raft", "ログ複製を使う。");

    const created = unwrap(
      await generate({ chatId: chat.id, pageId: source.id, term: "ログ複製" }),
    );
    expect(created).toMatchObject({ created: true, scope: "thread" });
    expect(unwrap(wiki.getPageWithScope(created.page.id))).toMatchObject({
      wikiId: threadWikiId,
      scope: "thread",
    });

    const other = unwrap(chats.createChat({ cwd: "/repo" }));
    const denied = await generate({
      chatId: other.id,
      pageId: source.id,
      term: "複製",
    });
    expect(Result.isFailure(denied) && denied.error).toBeInstanceOf(
      WikiPageUnavailableError,
    );
    expect(unwrap(wiki.listThreadScopePages(other.groupId))).toEqual([]);
  });
});

describe("引用したノートの参照資料（#556）", () => {
  test("引用したノートは、質問に関係しなくても参照資料の先頭に入れる", () => {
    const { chats, wiki, wikiContext } = setup();
    const chat = unwrap(chats.createChat({ cwd: "/repo" }));
    const threadWikiId = unwrap(wiki.ensureThreadScopeWiki(chat.groupId));
    const quoted = page(wiki, threadWikiId, "Raft", "ログ複製を使う。");
    const related = page(wiki, threadWikiId, "選挙", "選挙について。");

    const context = wikiContext(
      { groupId: chat.groupId, taskId: null },
      "選挙について教えて",
      [quoted.id],
    );
    expect(context?.pages).toEqual([
      { id: quoted.id, title: "Raft" },
      { id: related.id, title: "選挙" },
    ]);
  });

  test("会話から参照できない範囲のノートは、引用していても参照資料に入れない", () => {
    const { chats, wiki, wikiContext } = setup();
    const chat = unwrap(chats.createChat({ cwd: "/repo" }));
    const other = unwrap(chats.createChat({ cwd: "/repo" }));
    const otherWikiId = unwrap(wiki.ensureThreadScopeWiki(other.groupId));
    const hidden = page(wiki, otherWikiId, "Raft", "別スレッドのノート。");

    expect(
      wikiContext({ groupId: chat.groupId, taskId: null }, "Raft", [hidden.id]),
    ).toBeUndefined();
  });
});
