import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { createEnvironmentRepository } from "../../src/db/environment-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createSearchRepository } from "../../src/db/search-repository.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import { createWikiContextBuilder } from "../../src/wiki/context.ts";
import {
  ChatWithoutTaskError,
  createWikiPageGenerator,
  InvalidNoteTargetError,
} from "../../src/wiki/page-generation.ts";
import { createTermMatcher } from "../../src/wiki/term-matcher.ts";

const unwrap = <T, E>(result: Result.Result<T, E>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db, sqlite } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const tasks = createTaskRepository(db);
  const environments = createEnvironmentRepository(db);
  const wiki = createWikiRepository(db);
  const search = createSearchRepository(db);
  const generate = createWikiPageGenerator({
    tasks,
    chats,
    wiki,
    generate: async (prompt) => {
      const term = /<term>\n([\s\S]*?)\n<\/term>/.exec(prompt)?.[1] ?? "用語";
      return `${term} の生成本文です。`;
    },
  });
  const wikiContext = createWikiContextBuilder(wiki, tasks);
  return {
    db,
    sqlite,
    chats,
    tasks,
    environments,
    wiki,
    search,
    generate,
    wikiContext,
  };
};

const seedTurn = (
  chats: ReturnType<typeof createChatRepository>,
  chatId: string,
  answerId: string,
  question: string,
  answer: string,
) => {
  unwrap(
    chats.saveMessage(chatId, {
      id: `${answerId}-q`,
      role: "user",
      parts: [{ type: "text", text: question }],
    }),
  );
  unwrap(
    chats.saveMessage(chatId, {
      id: answerId,
      role: "assistant",
      parts: [{ type: "text", text: answer }],
    }),
  );
};

describe("スレッド限定・タスク限定ノート（#407）", () => {
  test("未所属スレッドでスレッド限定ノートを作成でき、分岐やタスク追加後も紐づいたままになる", async () => {
    const { chats, tasks, wiki, generate, wikiContext, search } = setup();
    const rootChat = unwrap(chats.createChat({ cwd: "/repo" }));
    seedTurn(
      chats,
      rootChat.id,
      "m1",
      "分散合意について教えて",
      "Raft は合意アルゴリズムです。",
    );

    // 未所属スレッドでは task / wiki 向けには作れない
    const taskTargetErr = await generate({
      chatId: rootChat.id,
      messageId: "m1",
      term: "Raft",
      target: "task",
    });
    expect(Result.isFailure(taskTargetErr)).toBe(true);
    if (Result.isFailure(taskTargetErr)) {
      expect(taskTargetErr.error).toBeInstanceOf(ChatWithoutTaskError);
    }

    // スレッド限定ノートを作成
    const created = unwrap(
      await generate({
        chatId: rootChat.id,
        messageId: "m1",
        term: "Raft",
        target: "thread",
      }),
    );
    expect(created.created).toBe(true);
    expect(created.scope).toBe("thread");
    expect(created.page.title).toBe("Raft");
    expect(unwrap(wiki.getPageWithScope(created.page.id)).scope).toBe("thread");

    // 同じスレッドの分岐からも参照でき、別スレッドからは見えない
    const branch = unwrap(
      chats.createBranch({
        id: crypto.randomUUID(),
        parent: rootChat,
        forkMessageId: "m1",
        upToSeq: 1,
        branchTitle: "分岐",
        forkSessionId: "session-1",
        forkFromUuid: "uuid-1",
        model: "default",
        effort: null,
        selectBranch: true,
      }),
    );
    const otherChat = unwrap(chats.createChat({ cwd: "/repo" }));

    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: branch.groupId,
          taskId: branch.taskId,
          activeWikiId: null,
        }),
      ).map((p) => [p.id, p.scope]),
    ).toEqual([[created.page.id, "thread"]]);
    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: otherChat.groupId,
          taskId: null,
          activeWikiId: null,
        }),
      ),
    ).toEqual([]);

    // 未所属スレッドでも AI の参照資料にスレッド限定ノートが含まれる
    const ctx = wikiContext(
      { groupId: branch.groupId, taskId: null },
      "Raft について詳しく",
    );
    expect(ctx?.taskId).toBeNull();
    expect(ctx?.pages).toEqual([{ id: created.page.id, title: "Raft" }]);

    // グローバル検索（Wiki ページ一覧）には表示しない
    expect(unwrap(search.search("Raft")).pages).toEqual([]);

    // あとからタスクに追加しても、スレッドと分岐に紐づいたまま残る（別スレッドには漏れない）
    const task = unwrap(
      tasks.createTask({ name: "移行先タスク", directories: ["/repo"] }),
    );
    unwrap(chats.setGroupTask(rootChat.groupId, task.id));
    const anotherTaskChat = unwrap(
      chats.createChat({ cwd: "/repo", taskId: task.id }),
    );
    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: branch.groupId,
          taskId: task.id,
          activeWikiId: task.wikiId,
        }),
      ).map((p) => [p.id, p.scope]),
    ).toEqual([[created.page.id, "thread"]]);
    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: anotherTaskChat.groupId,
          taskId: task.id,
          activeWikiId: task.wikiId,
        }),
      ),
    ).toEqual([]);

    // スレッドを削除するとスレッド限定ノートも消える
    unwrap(chats.deleteGroup(rootChat.groupId));
    expect(Result.isFailure(wiki.getPage(created.page.id))).toBe(true);
  });

  test("タスク所属スレッドではタスク限定ノートを Wiki の有無にかかわらず作成でき、スレッド限定は拒否される", async () => {
    const { chats, tasks, environments, wiki, generate, wikiContext, search } =
      setup();
    const noWikiEnv = unwrap(
      environments.createEnvironment({
        name: "Wikiなし環境",
        directories: ["/repo"],
        wikiId: null,
      }),
    );
    const taskA = unwrap(
      tasks.createTask({
        name: "タスクA",
        environmentId: noWikiEnv.id,
      }),
    );
    const taskB = unwrap(
      tasks.createTask({
        name: "タスクB",
        environmentId: noWikiEnv.id,
      }),
    );
    const chatA1 = unwrap(chats.createChat({ cwd: "/repo", taskId: taskA.id }));
    const chatA2 = unwrap(chats.createChat({ cwd: "/repo", taskId: taskA.id }));
    const chatB = unwrap(chats.createChat({ cwd: "/repo", taskId: taskB.id }));
    seedTurn(chats, chatA1.id, "m1", "概要", "冪等性キーで重複を防ぎます。");

    // タスク所属スレッドではスレッド限定は作れない
    const threadErr = await generate({
      chatId: chatA1.id,
      messageId: "m1",
      term: "冪等性キー",
      target: "thread",
    });
    expect(Result.isFailure(threadErr)).toBe(true);
    if (Result.isFailure(threadErr)) {
      expect(threadErr.error).toBeInstanceOf(InvalidNoteTargetError);
    }

    // Wiki が無い環境でもタスク限定ノートを作れる（useTaskWiki === false でも作れる）
    const created = unwrap(
      await generate({
        chatId: chatA1.id,
        messageId: "m1",
        term: "冪等性キー",
        target: "task",
      }),
    );
    expect(created.created).toBe(true);
    expect(created.scope).toBe("task");

    // 同じタスクの別スレッドからも参照でき、別タスクからは見えない
    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: chatA2.groupId,
          taskId: taskA.id,
          activeWikiId: null,
        }),
      ).map((p) => [p.id, p.scope]),
    ).toEqual([[created.page.id, "task"]]);
    expect(
      unwrap(
        wiki.listAccessiblePages({
          groupId: chatB.groupId,
          taskId: taskB.id,
          activeWikiId: null,
        }),
      ),
    ).toEqual([]);

    // 同じタスクの AI 参照資料にも含まれる（Wiki なし環境でも参照できる）
    const ctx = wikiContext(
      { groupId: chatA2.groupId, taskId: taskA.id },
      "冪等性キーの使い方",
    );
    expect(ctx?.pages).toEqual([{ id: created.page.id, title: "冪等性キー" }]);

    // グローバル検索（Wiki 一覧）には出ない
    expect(unwrap(search.search("冪等性キー")).pages).toEqual([]);

    // タスクを消すとタスク限定ノートも消える
    unwrap(tasks.deleteTask(taskA.id));
    expect(Result.isFailure(wiki.getPage(created.page.id))).toBe(true);
  });

  test("同名のノートがあるとき、用語リンクと AI 参照資料は スレッド限定 → タスク限定 → Wiki の順で優先する", async () => {
    const { chats, tasks, wiki, wikiContext } = setup();
    const task = unwrap(
      tasks.createTask({ name: "優先順タスク", directories: ["/repo"] }),
    );
    const wikiId = task.wikiId;
    if (wikiId === null) throw new Error("expected task wikiId");
    const chat = unwrap(chats.createChat({ cwd: "/repo", taskId: task.id }));

    const wikiPage = unwrap(
      wiki.createPage({
        wikiId,
        title: "キャッシュ",
        aliases: [],
        body: "Wiki の説明",
      }),
    );
    const taskScopeWikiId = unwrap(wiki.ensureTaskScopeWiki(task.id));
    const taskPage = unwrap(
      wiki.createPage({
        wikiId: taskScopeWikiId,
        title: "キャッシュ",
        aliases: [],
        body: "タスク限定の説明",
      }),
    );
    const threadScopeWikiId = unwrap(wiki.ensureThreadScopeWiki(chat.groupId));
    const threadPage = unwrap(
      wiki.createPage({
        wikiId: threadScopeWikiId,
        title: "キャッシュ",
        aliases: [],
        body: "スレッド限定の説明",
      }),
    );

    // 3 範囲すべてあるときはスレッド限定が先頭（用語リンクでも優先）
    const allPages = unwrap(
      wiki.listAccessiblePages({
        groupId: chat.groupId,
        taskId: task.id,
        activeWikiId: wikiId,
      }),
    );
    expect(allPages.map((p) => [p.id, p.scope])).toEqual([
      [threadPage.id, "thread"],
      [taskPage.id, "task"],
      [wikiPage.id, "wiki"],
    ]);
    const matcherAll = createTermMatcher(
      allPages.map((p) => ({ pageId: p.id, names: [p.title, ...p.aliases] })),
    );
    expect(matcherAll("キャッシュを使う")[0]?.pageId).toBe(threadPage.id);
    expect(
      wikiContext(
        { groupId: chat.groupId, taskId: task.id },
        "キャッシュの方針",
      )?.pages,
    ).toEqual([{ id: threadPage.id, title: "キャッシュ" }]);

    // スレッド限定を消すとタスク限定が Wiki より優先される
    unwrap(wiki.deletePage(threadPage.id));
    const taskAndWiki = unwrap(
      wiki.listAccessiblePages({
        groupId: chat.groupId,
        taskId: task.id,
        activeWikiId: wikiId,
      }),
    );
    const matcherTask = createTermMatcher(
      taskAndWiki.map((p) => ({
        pageId: p.id,
        names: [p.title, ...p.aliases],
      })),
    );
    expect(matcherTask("キャッシュを使う")[0]?.pageId).toBe(taskPage.id);
    expect(
      wikiContext(
        { groupId: chat.groupId, taskId: task.id },
        "キャッシュの方針",
      )?.pages,
    ).toEqual([{ id: taskPage.id, title: "キャッシュ" }]);

    // タスク限定は Wiki 画面の一覧（listPages(wikiId)）には出ない
    expect(unwrap(wiki.listPages(wikiId)).map((p) => p.id)).toEqual([
      wikiPage.id,
    ]);
  });
});
