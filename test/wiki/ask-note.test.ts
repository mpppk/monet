import { describe, expect, test } from "bun:test";
import { Result } from "@praha/byethrow";
import { createApprovalBroker } from "../../src/chat/approval-broker.ts";
import {
  type ChatUIMessage,
  createChatService,
  toUserContent,
} from "../../src/chat/chat-service.ts";
import { noteRefsOf, noteRefText } from "../../src/chat/quote.ts";
import { RunnerRegistry } from "../../src/chat/runner-registry.ts";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createWikiRepository } from "../../src/db/wiki-repository.ts";
import {
  createWikiContextBuilder,
  createWikiPageReader,
} from "../../src/wiki/context.ts";

const unwrap = <T, E>(result: Result.Result<T, E>): T => {
  if (Result.isFailure(result)) throw result.error;
  return result.value;
};

const setup = () => {
  const { db } = unwrap(openDatabase(":memory:"));
  const chats = createChatRepository(db);
  const tasks = createTaskRepository(db);
  const wiki = createWikiRepository(db);
  const wikiContext = createWikiContextBuilder(wiki, tasks);
  const readWikiPage = createWikiPageReader(wiki, tasks);
  return { chats, tasks, wiki, wikiContext, readWikiPage };
};

const createPage = (
  wiki: ReturnType<typeof createWikiRepository>,
  wikiId: string,
  title: string,
  body: string,
) => unwrap(wiki.createPage({ wikiId, title, aliases: [], body }));

describe("参照ノート（data-note-ref）の組み立てとプロンプト（#557）", () => {
  test("noteRefsOf と toUserContent が参照ノートのタイトルと ID をモデルへ渡す", () => {
    const parts: ChatUIMessage["parts"] = [
      {
        type: "data-note-ref",
        data: { pageId: "page-123", title: "認可モデル" },
      },
      { type: "text", text: "要点を教えて" },
    ];
    expect(noteRefsOf(parts)).toEqual([
      { pageId: "page-123", title: "認可モデル" },
    ]);
    expect(noteRefText({ pageId: "page-123", title: "認可モデル" })).toContain(
      "id: page-123",
    );
    const content = toUserContent(parts);
    expect(Array.isArray(content)).toBe(true);
    if (!Array.isArray(content)) return;
    expect(content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("認可モデル"),
    });
    expect(content[0]).toEqual({
      type: "text",
      text: expect.stringContaining("id: page-123"),
    });
    expect(content[1]).toEqual({ type: "text", text: "要点を教えて" });
  });

  test("同名のノートがタスク限定と Wiki にあっても、指定した ID のノートだけが参照資料に入る", () => {
    const { chats, tasks, wiki, wikiContext } = setup();
    const task = unwrap(
      tasks.createTask({ name: "設計検討", directories: [] }),
    );
    if (task.wikiId === null) throw new Error("Wiki がありません");
    const taskScopeWikiId = unwrap(wiki.ensureTaskScopeWiki(task.id));
    const chat = unwrap(chats.createChat({ taskId: task.id, cwd: "/repo" }));

    const wikiPage = createPage(
      wiki,
      task.wikiId,
      "設計方針",
      "チーム共有の設計方針。",
    );
    const taskPage = createPage(
      wiki,
      taskScopeWikiId,
      "設計方針",
      "このタスク限定の設計メモ。",
    );

    // Wiki 側の ID を明示指定したら、タスク限定側に同名ノートがあっても Wiki 側だけが入る
    const forWiki = wikiContext(
      { groupId: chat.groupId, taskId: task.id },
      "設計方針のポイントは？",
      [wikiPage.id],
    );
    expect(forWiki?.pages).toEqual([{ id: wikiPage.id, title: "設計方針" }]);
    expect(forWiki?.text).toContain("チーム共有の設計方針。");
    expect(forWiki?.text).not.toContain("このタスク限定の設計メモ。");

    // タスク限定側の ID を明示指定したら、タスク限定側だけが入る
    const forTask = wikiContext(
      { groupId: chat.groupId, taskId: task.id },
      "ポイントを教えて",
      [taskPage.id],
    );
    expect(forTask?.pages).toEqual([{ id: taskPage.id, title: "設計方針" }]);
    expect(forTask?.text).toContain("このタスク限定の設計メモ。");
    expect(forTask?.text).not.toContain("チーム共有の設計方針。");
  });

  test("別タスクのタスク限定ノートや別スレッドのスレッド限定ノートは ID を指定しても参照資料に入らない", () => {
    const { chats, tasks, wiki, wikiContext } = setup();
    const taskA = unwrap(tasks.createTask({ name: "A", directories: [] }));
    const taskB = unwrap(tasks.createTask({ name: "B", directories: [] }));
    const taskAWikiId = unwrap(wiki.ensureTaskScopeWiki(taskA.id));
    const secretTaskNote = createPage(
      wiki,
      taskAWikiId,
      "秘密メモ",
      "タスク A だけの情報。",
    );

    const chatB = unwrap(chats.createChat({ taskId: taskB.id, cwd: "/repo" }));
    expect(
      wikiContext(
        { groupId: chatB.groupId, taskId: taskB.id },
        "内容を教えて",
        [secretTaskNote.id],
      ),
    ).toBeUndefined();

    const threadA = unwrap(chats.createChat({ cwd: "/repo" }));
    const threadB = unwrap(chats.createChat({ cwd: "/repo" }));
    const threadAWikiId = unwrap(wiki.ensureThreadScopeWiki(threadA.groupId));
    const secretThreadNote = createPage(
      wiki,
      threadAWikiId,
      "スレッドメモ",
      "スレッド A だけの情報。",
    );
    expect(
      wikiContext({ groupId: threadB.groupId, taskId: null }, "内容を教えて", [
        secretThreadNote.id,
      ]),
    ).toBeUndefined();
    const allowed = wikiContext(
      { groupId: threadA.groupId, taskId: null },
      "内容を教えて",
      [secretThreadNote.id],
    );
    expect(allowed?.pages).toEqual([
      { id: secretThreadNote.id, title: "スレッドメモ" },
    ]);
  });

  test("ChatService.send でノートにひもづく会話から別のノートを data-note-ref で参照できる", async () => {
    const { chats, tasks, wiki, wikiContext, readWikiPage } = setup();
    const task = unwrap(tasks.createTask({ name: "参照", directories: [] }));
    if (task.wikiId === null) throw new Error("Wiki がありません");
    const pageA = createPage(wiki, task.wikiId, "ノートA", "A の本文。");
    const pageB = createPage(wiki, task.wikiId, "ノートB", "B の本文。");
    const wikiChat = unwrap(
      chats.getOrCreateWikiChat({
        id: "wiki-chat-1",
        taskId: task.id,
        wikiPageId: pageA.id,
        title: pageA.title,
        cwd: "/repo",
      }),
    );

    const capturedContexts: string[] = [];
    const fakeModel = {
      specificationVersion: "v3" as const,
      provider: "claude-code",
      modelId: "default",
      supportedUrls: {},
      doGenerate: async () => {
        throw new Error("not used");
      },
      doStream: async (options: {
        providerOptions?: Record<string, Record<string, unknown>>;
      }) => {
        const ctx = options.providerOptions?.["claude-code"]?.context;
        if (typeof ctx === "string") capturedContexts.push(ctx);
        return {
          stream: new ReadableStream({
            start(controller) {
              controller.enqueue({
                type: "text-start",
                id: "t1",
              });
              controller.enqueue({
                type: "text-delta",
                id: "t1",
                delta: "回答です。",
              });
              controller.enqueue({
                type: "text-end",
                id: "t1",
              });
              controller.enqueue({
                type: "finish",
                finishReason: { unified: "stop", raw: "end_turn" },
                usage: {
                  inputTokens: {
                    total: 10,
                    noCache: 10,
                    cacheRead: 0,
                    cacheWrite: 0,
                  },
                  outputTokens: {
                    total: 5,
                    text: 5,
                    reasoning: 0,
                  },
                },
              });
              controller.close();
            },
          }),
        };
      },
    };

    const service = createChatService({
      chats,
      registry: new RunnerRegistry(),
      approvals: createApprovalBroker(),
      languageModel: () => fakeModel as never,
      wikiContext,
      readWikiPage,
    });

    const runner = unwrap(
      service.send({
        chatId: wikiChat.id,
        message: {
          id: "u1",
          role: "user",
          parts: [
            {
              type: "data-note-ref",
              data: { pageId: pageB.id, title: pageB.title },
            },
            { type: "text", text: "この内容はどう関係しますか？" },
          ],
        },
      }),
    );
    await runner.done;
    expect(capturedContexts[0]).toContain("B の本文。");
    expect(capturedContexts[0]).toContain(`id="${pageB.id}"`);
  });
});
