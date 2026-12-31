import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { CITATION_INSTRUCTIONS } from "../../src/chat/citations.ts";
import { VISUALIZATION_SERVER } from "../../src/chat/visualization.ts";
import { DatabaseError } from "../../src/db/chat-repository.ts";
import type { TaskRow } from "../../src/db/schema.ts";
import { router } from "../../src/router.ts";
import { createWikiContextBuilder } from "../../src/wiki/context.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const setup = async () => {
  const fake = createFakeQuery(await loadFixture("text-partial"));
  const ctx = createTestContext({ query: fake.query });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, ...fake, client };
};

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const send = async (
  client: Awaited<ReturnType<typeof setup>>["client"],
  chatId: string,
  text: string,
) =>
  drain(
    await client.chat.send({
      chatId,
      message: {
        id: crypto.randomUUID(),
        role: "user",
        parts: [{ type: "text", text }],
      },
    }),
  );

/** query() に渡った prompt を [参照資料?, 質問] のテキストにする。 */
const textsOf = async (prompt: unknown): Promise<string[]> => {
  if (typeof prompt === "string") {
    return [prompt];
  }
  const texts: string[] = [];
  for await (const message of prompt as AsyncIterable<{
    message: { content: { type: string; text?: string }[] };
  }>) {
    for (const block of message.message.content) {
      if (block.type === "text" && block.text !== undefined) {
        texts.push(block.text);
      }
    }
  }
  return texts;
};

describe("wiki の CRUD", () => {
  test("作成・一覧・取得・更新・削除。別名は空と重複を除く", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "p" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: " 関係タプル ",
      aliases: ["tuple", " ", "tuple", "relation tuple"],
      body: "本文",
    });
    expect(page).toMatchObject({
      title: "関係タプル",
      aliases: ["tuple", "relation tuple"],
      wikiId: task.wikiId,
    });
    expect(
      (await client.wiki.list({ taskId: task.id })).map((p) => p.id),
    ).toEqual([page.id]);
    const updated = await client.wiki.update({
      id: page.id,
      title: "タプル",
      aliases: [],
      body: "新しい本文",
    });
    expect((await client.wiki.get({ id: page.id })).body).toBe("新しい本文");
    expect(updated.title).toBe("タプル");
    await client.wiki.delete({ id: page.id });
    expect(client.wiki.get({ id: page.id })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  test("存在しないタスク・ページは NOT_FOUND、空のタイトルは BAD_REQUEST", async () => {
    const { client } = await setup();
    expect(client.wiki.list({ taskId: "missing" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      client.wiki.create({
        taskId: "missing",
        title: "t",
        aliases: [],
        body: "",
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    const task = await client.tasks.create({ name: "p" });
    expect(
      client.wiki.create({
        taskId: task.id,
        title: " ",
        aliases: [],
        body: "",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(
      client.wiki.update({ id: "missing", title: "t", aliases: [], body: "" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("回答時の Wiki 参照", () => {
  const prepare = async () => {
    const s = await setup();
    const task = await s.client.tasks.create({ name: "認可基盤" });
    const page = await s.client.wiki.create({
      taskId: task.id,
      title: "関係タプル",
      aliases: ["relation tuple"],
      body: "主体・関係・対象の 3 つ組。",
    });
    return { ...s, task, page };
  };

  test("タスクのどのスレッドからでも、関連ページが質問とは別のブロックで届く", async () => {
    const { client, calls, task, page } = await prepare();
    const a = await client.chats.create({ taskId: task.id });
    const b = await client.chats.create({ taskId: task.id });
    await send(client, a.id, "関係タプルって何？");
    await send(client, b.id, "relation tuple の例を教えて");

    for (const call of calls) {
      const [reference, question] = await textsOf(call.prompt);
      expect(reference).toContain(`<wiki-page id="${page.id}"`);
      expect(reference).toContain("主体・関係・対象の 3 つ組。");
      expect(reference).not.toContain("[出典](wiki:ページID)");
      expect(reference).not.toContain("[タイトル](wiki:ページID)");
      expect(
        (call.options?.systemPrompt as { append?: string })?.append,
      ).toContain(CITATION_INSTRUCTIONS);
      expect(question).not.toContain("wiki-page");
    }

    // DB の発話には質問だけを保存し、回答の metadata に渡したページを残す
    const { messages } = await client.chats.get({ id: a.id });
    expect(messages[0]?.parts).toEqual([
      { type: "text", text: "関係タプルって何？" },
    ]);
    expect(messages[1]?.metadata).toMatchObject({
      wiki: {
        taskId: task.id,
        pages: [{ id: page.id, title: "関係タプル" }],
      },
    });
  });

  test("既存のセッションへの続きの送信でも、参照資料が届く", async () => {
    const { client, calls, task } = await prepare();
    const chat = await client.chats.create({ taskId: task.id });
    await send(client, chat.id, "こんにちは");
    await send(client, chat.id, "関係タプルについて");
    expect(calls[1]?.options?.resume).toBeString();
    expect((await textsOf(calls[1]?.prompt))[0]).toContain("<wiki-page");
  });

  test("関連ページが無い質問では、参照資料を送らない", async () => {
    const { client, calls, task } = await prepare();
    const chat = await client.chats.create({ taskId: task.id });
    await send(client, chat.id, "今日の天気は？");
    expect(calls[0]?.prompt).toBe("今日の天気は？");
    const { messages } = await client.chats.get({ id: chat.id });
    expect(
      (messages[1]?.metadata as { wiki?: unknown } | undefined)?.wiki,
    ).toBeUndefined();
  });

  test("未所属のスレッドや別のタスクからは参照できない", async () => {
    const { client, calls } = await prepare();
    const other = await client.tasks.create({ name: "別" });
    const loose = await client.chats.create({});
    const elsewhere = await client.chats.create({ taskId: other.id });
    await send(client, loose.id, "関係タプルって何？");
    await send(client, elsewhere.id, "関係タプルって何？");
    expect(calls.map((call) => call.prompt)).toEqual([
      "関係タプルって何？",
      "関係タプルって何？",
    ]);
  });

  test("再生成・編集でも参照資料を渡す", async () => {
    const { client, calls, task } = await prepare();
    const chat = await client.chats.create({ taskId: task.id });
    await send(client, chat.id, "関係タプルって何？");
    await drain(await client.chat.regenerate({ chatId: chat.id }));
    const { messages } = await client.chats.get({ id: chat.id });
    await drain(
      await client.chat.edit({
        chatId: chat.id,
        messageId: messages[0]?.id ?? "",
        text: "relation tuple を英語で",
      }),
    );
    expect(calls).toHaveLength(3);
    for (const call of calls) {
      expect((await textsOf(call.prompt))[0]).toContain("<wiki-page");
    }
  });
});

describe("Wiki の個別ページからの質問", () => {
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text }],
  });

  test("ページ名なしで質問でき、追加質問は会話と最新の本文を引き継ぐ", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "運用" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "認可",
      aliases: [],
      body: "委譲の旧ルール",
    });
    const target = { taskId: task.id, pageId: page.id };
    expect(await client.wiki.chat(target)).toBeNull();
    const { chatId } = await client.wiki.ask({
      ...target,
      message: message("要約して"),
    });
    await drain(await client.chat.reconnect({ chatId }));
    const [firstReference, firstQuestion] = await textsOf(calls[0]?.prompt);
    expect(firstReference).toContain(`<wiki-page id="${page.id}"`);
    expect(firstReference).toContain("委譲の旧ルール");
    expect(firstReference).not.toContain("[出典](wiki:ページID)");
    expect(
      (calls[0]?.options?.systemPrompt as { append?: string })?.append,
    ).toContain(CITATION_INSTRUCTIONS);
    expect(firstQuestion).toBe("要約して");

    await client.wiki.update({
      id: page.id,
      title: page.title,
      aliases: [],
      body: `${"別の説明。".repeat(500)}

## 委譲
新ルールでは管理者が承認する。`,
    });
    await send(client, chatId, "委譲って何？");
    const [nextReference, nextQuestion] = await textsOf(calls[1]?.prompt);
    expect(calls[1]?.options?.resume).toBeString();
    expect(nextReference).toContain("## 委譲\n新ルールでは管理者が承認する。");
    expect(nextReference).toContain("本文は抜粋です。");
    expect(nextReference).not.toContain("旧ルール");
    expect(nextQuestion).toBe("委譲って何？");
    const saved = await client.wiki.chat(target);
    expect(saved?.chat.id).toBe(chatId);
    expect(saved?.messages.map((entry) => entry.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(saved?.messages[2]?.parts).toEqual([
      { type: "text", text: "委譲って何？" },
    ]);
    expect(saved?.messages[3]?.metadata).toMatchObject({
      wiki: { excerpted: true },
    });
  });

  test("共有 Wiki でも履歴を分け、範囲外や削除済みのページを送信できない", async () => {
    const { client, calls } = await setup();
    const a = await client.tasks.create({ name: "開発" });
    const b = await client.tasks.create({
      name: "運用",
      environmentId: a.environmentId ?? "",
    });
    const other = await client.tasks.create({ name: "別の Wiki" });
    const page = await client.wiki.create({
      taskId: a.id,
      title: "手順",
      aliases: [],
      body: "手順の本文",
    });
    const target = (taskId: string) => ({ taskId, pageId: page.id });
    const ask = (taskId: string, text: string) =>
      client.wiki.ask({ ...target(taskId), message: message(text) });

    await expect(ask(other.id, "要約して")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    const first = await ask(a.id, "開発での質問");
    await drain(await client.chat.reconnect(first));
    expect(await client.wiki.chat(target(b.id))).toBeNull();
    const second = await ask(b.id, "運用での質問");
    await drain(await client.chat.reconnect(second));
    expect(first.chatId).not.toBe(second.chatId);
    await expect(
      client.chats.setTask({ id: first.chatId, taskId: b.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    await client.wiki.delete({ id: page.id });
    for (const [taskId, chatId, question] of [
      [a.id, first.chatId, "開発での質問"],
      [b.id, second.chatId, "運用での質問"],
    ] as const) {
      const history = await client.wiki.chat(target(taskId));
      expect(history?.chat.id).toBe(chatId);
      expect(history?.messages[0]?.parts).toEqual([
        { type: "text", text: question },
      ]);
      await expect(
        send(client, chatId, "もう一度要約して"),
      ).rejects.toMatchObject({
        code: "NOT_FOUND",
        message: expect.stringContaining("参照できません"),
      });
      await expect(client.chat.regenerate({ chatId })).rejects.toMatchObject({
        code: "NOT_FOUND",
      });
      expect(await client.wiki.chat(target(taskId))).toEqual(history);
    }
    expect(calls).toHaveLength(2);
    expect(await client.chats.list()).toHaveLength(2);
  });
});

describe("Wiki の共有", () => {
  test("同じ環境に作ったタスクは、同じページを読み書きし、回答の参照資料にも使う", async () => {
    const { client } = await setup();
    const a = await client.tasks.create({ name: "認可基盤" });
    const page = await client.wiki.create({
      taskId: a.id,
      title: "関係タプル",
      aliases: [],
      body: "社内では三つ組チケットと呼ぶ。",
    });
    const b = await client.tasks.create({
      name: "監査ログ",
      environmentId: a.environmentId ?? "",
    });
    expect(b.wikiId).toBe(a.wikiId);
    expect((await client.wiki.list({ taskId: b.id })).map((p) => p.id)).toEqual(
      [page.id],
    );
    expect(await client.wikis.list()).toEqual([
      { id: a.wikiId ?? "", name: "認可基盤", taskCount: 2 },
    ]);
    await client.wikis.rename({ id: a.wikiId ?? "", name: "共通用語集" });
    expect((await client.wikis.list())[0]?.name).toBe("共通用語集");

    // 新しい環境（と Wiki）を作ったタスクには見えない
    const c = await client.tasks.create({ name: "別件" });
    expect(c.wikiId).not.toBe(a.wikiId);
    expect(await client.wiki.list({ taskId: c.id })).toEqual([]);

    // 無い環境は指定できない
    await expect(
      client.tasks.create({ name: "x", environmentId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("createWikiContextBuilder", () => {
  test("Wiki の読み込みに失敗したら undefined（通常どおり生成する）", () => {
    const errors: unknown[] = [];
    const task = { id: "p", wikiId: "p" } as unknown as TaskRow;
    const failing = createWikiContextBuilder(
      { listPages: () => Result.fail(new DatabaseError()) },
      { getTask: () => Result.succeed(task) },
      (error) => errors.push(error),
    );
    expect(failing("p", "関係タプル")).toBeUndefined();
    const throwing = createWikiContextBuilder(
      {
        listPages: () => {
          throw new Error("boom");
        },
      },
      { getTask: () => Result.succeed(task) },
      (error) => errors.push(error),
    );
    expect(throwing("p", "関係タプル")).toBeUndefined();
    expect(errors).toHaveLength(2);
  });
});

describe("タスクのスレッドで、Claude が Wiki を読み書きする", () => {
  const message = (
    text: string,
    quote?: { text: string; sourcePage: { id: string; title: string } },
  ) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [
      ...(quote === undefined ? [] : [{ type: "data-quote", data: quote }]),
      { type: "text", text },
    ],
  });

  test("会話にタスクと可視化のツールを渡し、Wiki ツールはタスクに属する会話だけに渡す", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "運用" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "認可",
      aliases: [],
      body: "認可の本文",
    });
    const { chatId } = await client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      message: message("このページに例を追記して"),
    });
    await drain(await client.chat.reconnect({ chatId }));
    expect(Object.keys(calls[0]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);
    // 追加の質問（resume）でも渡す
    await send(client, chatId, "もう少し短く");
    expect(Object.keys(calls[1]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);

    // Wiki ページにひも付かない、ふつうのスレッドでも渡す
    const chat = await client.chats.create({ taskId: task.id });
    await send(client, chat.id, "認可のページを更新して");
    expect(Object.keys(calls[2]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);

    // タスクに属さないスレッドには Wiki が無いので渡さない。タスクを一覧・作成するツールは渡す（#436）
    const loose = await client.chats.create({});
    await send(client, loose.id, "ふつうの質問");
    expect(Object.keys(calls[3]?.options?.mcpServers ?? {})).toEqual([
      "task",
      VISUALIZATION_SERVER,
    ]);
  });

  test("Wiki を使わない環境のタスクでは Wiki を読み書きできない。wiki の MCP サーバはタスク限定ノートのために渡す（#232・#456）", async () => {
    const { client, calls } = await setup();
    const environment = await client.environments.create({
      name: "Wiki なし",
      directories: [process.cwd()],
      wikiId: null,
    });
    expect(environment).toMatchObject({ wikiId: null, wikiName: null });
    expect(await client.wikis.list()).toEqual([]);
    const task = await client.tasks.create({
      name: "調査",
      environmentId: environment.id,
    });
    expect(task.wikiId).toBeNull();

    const chat = await client.chats.create({ taskId: task.id });
    await send(client, chat.id, "調べて");
    expect(Object.keys(calls[0]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);

    expect(await client.wiki.list({ taskId: task.id })).toEqual([]);
    await expect(
      client.wiki.create({
        taskId: task.id,
        title: "用語",
        aliases: [],
        body: "",
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(
      client.wiki.undoState({ taskId: task.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });

    // あとから新しい Wiki を作って使うと、ふつうに読み書きできる
    const updated = await client.environments.update({
      id: environment.id,
      newWiki: true,
    });
    expect(updated).toMatchObject({ wikiName: "Wiki なし" });
    expect(updated.wikiId).not.toBeNull();
    await client.wiki.create({
      taskId: task.id,
      title: "用語",
      aliases: [],
      body: "",
    });
    expect(
      (await client.wiki.list({ taskId: task.id })).map((p) => p.title),
    ).toEqual(["用語"]);
    await send(client, chat.id, "もう一度");
    expect(Object.keys(calls[1]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);
  });

  test("本文から選んだ引用を質問に添えて渡し、発話に残す", async () => {
    const { client, calls } = await setup();
    const task = await client.tasks.create({ name: "運用" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "認可",
      aliases: [],
      body: "委譲では管理者が承認する。",
    });
    const quote = {
      text: "管理者が承認する",
      sourcePage: { id: page.id, title: page.title },
    };
    const { chatId } = await client.wiki.ask({
      taskId: task.id,
      pageId: page.id,
      message: message("誰が管理者？", quote),
    });
    await drain(await client.chat.reconnect({ chatId }));
    // 引用は質問の前に、質問と区別して渡す
    const [reference, prompt] = await textsOf(calls[0]?.prompt);
    expect(reference).toContain(`<wiki-page id="${page.id}"`);
    expect(prompt).toContain(`Wiki ページ「認可」（id: ${page.id}）`);
    expect(prompt).toContain("<quote>\n管理者が承認する\n</quote>");
    expect(prompt).toEndWith("誰が管理者？");
    const saved = await client.wiki.chat({ taskId: task.id, pageId: page.id });
    expect(saved?.messages[0]?.parts[0]).toEqual({
      type: "data-quote",
      data: quote,
    });
  });

  test("引用元の無い引用は受け付けない", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "運用" });
    const page = await client.wiki.create({
      taskId: task.id,
      title: "認可",
      aliases: [],
      body: "本文",
    });
    await expect(
      client.wiki.ask({
        taskId: task.id,
        pageId: page.id,
        message: {
          id: crypto.randomUUID(),
          role: "user",
          parts: [
            { type: "data-quote", data: { text: "本文" } },
            { type: "text", text: "質問" },
          ],
        },
      }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });
});

describe("wiki.taskPages（#447）", () => {
  const unwrap = <T, E>(result: Result.Result<T, E>): T => {
    if (Result.isFailure(result)) throw result.error;
    return result.value;
  };

  test("そのタスクのタスク限定ノートだけを、タイトル順に返す", async () => {
    const { client, wiki } = await setup();
    const taskA = await client.tasks.create({ name: "A" });
    const taskB = await client.tasks.create({ name: "B" });
    const scopeA = unwrap(wiki.ensureTaskScopeWiki(taskA.id));
    const scopeB = unwrap(wiki.ensureTaskScopeWiki(taskB.id));
    unwrap(
      wiki.createPage({
        wikiId: scopeA,
        title: "合意形成",
        aliases: ["コンセンサス"],
        body: "A の本文",
      }),
    );
    unwrap(
      wiki.createPage({
        wikiId: scopeA,
        title: "サーキットブレーカー",
        aliases: [],
        body: "A の本文",
      }),
    );
    unwrap(
      wiki.createPage({
        wikiId: scopeB,
        title: "B のノート",
        aliases: [],
        body: "B の本文",
      }),
    );
    // Wiki のノートとスレッド限定ノートは出さない
    await client.wiki.create({
      taskId: taskA.id,
      title: "Wiki のノート",
      aliases: [],
      body: "",
    });
    const chat = await client.chats.create({ taskId: taskA.id });
    const threadWiki = unwrap(wiki.ensureThreadScopeWiki(chat.groupId));
    unwrap(
      wiki.createPage({
        wikiId: threadWiki,
        title: "スレッド限定",
        aliases: [],
        body: "",
      }),
    );

    const pages = await client.wiki.taskPages({ taskId: taskA.id });
    expect(pages.map((page) => page.title)).toEqual([
      "サーキットブレーカー",
      "合意形成",
    ]);
    expect(pages.every((page) => page.scope === "task")).toBe(true);
    expect(pages[1]?.aliases).toEqual(["コンセンサス"]);
    expect(
      (await client.wiki.taskPages({ taskId: taskB.id })).map((p) => p.title),
    ).toEqual(["B のノート"]);
  });

  test("ノートが無ければ空、無いタスクは NOT_FOUND", async () => {
    const { client } = await setup();
    const task = await client.tasks.create({ name: "空" });
    expect(await client.wiki.taskPages({ taskId: task.id })).toEqual([]);
    await expect(
      client.wiki.taskPages({ taskId: "missing" }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("タスク限定ノートからの質問（#442）", () => {
  const unwrap = <T, E>(result: Result.Result<T, E>): T => {
    if (Result.isFailure(result)) throw result.error;
    return result.value;
  };
  const message = (text: string) => ({
    id: crypto.randomUUID(),
    role: "user" as const,
    parts: [{ type: "text", text }],
  });

  test("Wiki の無いタスクでも、同じノートに複数の会話を作り、ID で会話を続けられる（#699）", async () => {
    const { client, calls, wiki } = await setup();
    const environment = await client.environments.create({
      name: "Wiki なし",
      directories: [process.cwd()],
      wikiId: null,
    });
    const task = await client.tasks.create({
      name: "調査",
      environmentId: environment.id,
    });
    expect(task.wikiId).toBeNull();
    const scope = unwrap(wiki.ensureTaskScopeWiki(task.id));
    const note = unwrap(
      wiki.createPage({
        wikiId: scope,
        title: "合意形成",
        aliases: [],
        body: "タスク限定の本文",
      }),
    );
    const target = { taskId: task.id, pageId: note.id };
    expect(await client.wiki.chat(target)).toBeNull();

    const { chatId } = await client.wiki.ask({
      ...target,
      message: message("要約して"),
    });
    await drain(await client.chat.reconnect({ chatId }));
    const [reference, question] = await textsOf(calls[0]?.prompt);
    expect(reference).toContain(`<wiki-page id="${note.id}"`);
    expect(reference).toContain("タスク限定の本文");
    expect(question).toBe("要約して");
    // Wiki を使わないタスクにも、タスク限定ノートを扱う Wiki のツールを渡す（#456）
    expect(Object.keys(calls[0]?.options?.mcpServers ?? {})).toEqual([
      "wiki",
      "task",
      VISUALIZATION_SERVER,
    ]);

    // 新しい質問は別の会話にできる。既存の会話を続けるときは会話 ID を指定する。
    const again = await client.wiki.ask({
      ...target,
      message: message("もう少し詳しく"),
    });
    expect(again.chatId).not.toBe(chatId);
    await drain(await client.chat.reconnect(again));
    expect(calls[1]?.options?.resume).toBeUndefined();
    const listed = await client.wiki.chats(target);
    expect(listed.map((chat) => chat.id).sort()).toEqual(
      [chatId, again.chatId].sort(),
    );
    expect(
      (await client.wiki.chat({ ...target, chatId: again.chatId }))?.messages,
    ).toHaveLength(2);
    await drain(
      await client.chat.send({ chatId, message: message("最初の質問の続き") }),
    );
    expect(calls[2]?.options?.resume).toBeString();
    expect((await textsOf(calls[2]?.prompt))[0]).toContain("タスク限定の本文");
    const saved = await client.wiki.chat({ ...target, chatId });
    expect(saved?.messages.map((entry) => entry.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
  });

  test("同じ名前の Wiki のノートがあっても、選んだタスク限定ノートを使う。ほかのタスクからは質問できない", async () => {
    const { client, calls, wiki } = await setup();
    const task = await client.tasks.create({ name: "開発" });
    const sibling = await client.tasks.create({
      name: "運用",
      environmentId: task.environmentId ?? "",
    });
    await client.wiki.create({
      taskId: task.id,
      title: "合意形成",
      aliases: [],
      body: "共有 Wiki の本文",
    });
    const note = unwrap(
      wiki.createPage({
        wikiId: unwrap(wiki.ensureTaskScopeWiki(task.id)),
        title: "合意形成",
        aliases: [],
        body: "タスク限定の本文",
      }),
    );

    const { chatId } = await client.wiki.ask({
      taskId: task.id,
      pageId: note.id,
      message: message("要約して"),
    });
    await drain(await client.chat.reconnect({ chatId }));
    const [reference] = await textsOf(calls[0]?.prompt);
    expect(reference).toContain("タスク限定の本文");
    expect(reference).not.toContain("共有 Wiki の本文");
    // Wiki を使うタスクなので、Wiki のツールは渡す（タスク限定ノートは会話の対象として伝えない）
    expect(Object.keys(calls[0]?.options?.mcpServers ?? {})).toContain("wiki");

    // 同じ Wiki を共有するタスクでも、ほかのタスクのタスク限定ノートとその会話は使えない
    await expect(
      client.wiki.ask({
        taskId: sibling.id,
        pageId: note.id,
        message: message("要約して"),
      }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(
      await client.wiki.chat({ taskId: sibling.id, pageId: note.id }),
    ).toBeNull();
    expect(
      await client.wiki.qas({ taskId: sibling.id, pageId: note.id }),
    ).toEqual([]);
    await expect(
      client.chats.setTask({ id: chatId, taskId: sibling.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(calls).toHaveLength(1);
  });
});

test("お気に入りのノートはIDで保存され、編集やほかのノートの登録に影響されない（#1005）", async () => {
  const { client } = await setup();
  const task = await client.tasks.create({ name: "お気に入り" });
  const a = await client.wiki.create({
    taskId: task.id,
    title: "a",
    aliases: [],
    body: "",
  });
  const b = await client.wiki.create({
    taskId: task.id,
    title: "b",
    aliases: [],
    body: "",
  });
  expect(await client.preferences.favoriteNoteIds()).toEqual([]);
  expect(
    await client.preferences.setNoteFavorite({ id: a.id, favorite: true }),
  ).toEqual([a.id]);
  expect(
    await client.preferences.setNoteFavorite({ id: a.id, favorite: true }),
  ).toEqual([a.id]);
  expect(
    await client.preferences.setNoteFavorite({ id: b.id, favorite: true }),
  ).toEqual([a.id, b.id]);
  await client.wiki.update({
    id: a.id,
    title: "new title",
    aliases: [],
    body: "new body",
  });
  expect(await client.preferences.favoriteNoteIds()).toEqual([a.id, b.id]);
  expect(
    await client.preferences.setNoteFavorite({ id: "missing", favorite: true }),
  ).toEqual([a.id, b.id]);
  expect(
    await client.preferences.setNoteFavorite({ id: a.id, favorite: false }),
  ).toEqual([b.id]);
  expect(await client.preferences.favoriteNoteIds()).toEqual([b.id]);
});

test("ノートの用語照合は参照可能な範囲だけを優先順で返す（#1006）", async () => {
  const { client } = await setup();
  const a = await client.tasks.create({ name: "A" });
  const b = await client.tasks.create({ name: "B" });
  const taskA = await client.chats.create({ taskId: a.id });
  const taskB = await client.chats.create({ taskId: b.id });
  const threadA = await client.chats.create({});
  const threadB = await client.chats.create({});
  const input = { title: "同名用語", aliases: [], body: "説明" };
  const wiki = await client.wiki.create({ ...input, taskId: a.id });
  const onlyA = await client.wiki.createScoped({ ...input, chatId: taskA.id });
  const onlyB = await client.wiki.createScoped({ ...input, chatId: taskB.id });
  const scopedA = await client.wiki.createScoped({
    ...input,
    chatId: threadA.id,
  });
  const scopedB = await client.wiki.createScoped({
    ...input,
    chatId: threadB.id,
  });
  const direct = await client.wiki.noteTermPages({ taskId: a.id });
  expect(direct.map((p) => p.id)).toEqual([onlyA.id, wiki.id]);
  const mismatch = await client.wiki.noteTermPages({
    taskId: a.id,
    sourceChatId: taskB.id,
  });
  expect(mismatch.map((p) => p.id)).toEqual([onlyA.id, wiki.id]);
  expect(mismatch.some((p) => p.id === onlyB.id)).toBe(false);
  const thread = await client.wiki.noteTermPages({
    taskId: null,
    sourceChatId: threadA.id,
  });
  expect(thread.map((p) => p.id)).toContain(scopedA.id);
  expect(thread.map((p) => p.id)).not.toContain(scopedB.id);
});

test("バックリンクには用語リンク・明示リンクだけを返し、編集と限定ノートの範囲を守る（#1021）", async () => {
  const { client } = await setup();
  const a = await client.tasks.create({ name: "バックリンクA" });
  const b = await client.tasks.create({ name: "バックリンクB" });
  const chatA = await client.chats.create({ taskId: a.id });
  const chatB = await client.chats.create({ taskId: b.id });
  const target = await client.wiki.create({
    taskId: a.id,
    title: "正式名称",
    aliases: ["略称"],
    body: "元の説明",
  });
  const source = await client.wiki.create({
    taskId: a.id,
    title: "参照元",
    aliases: [],
    body: "正式名称と略称。 `正式名称`",
  });
  const explicit = await client.wiki.create({
    taskId: a.id,
    title: "明示リンク元",
    aliases: [],
    body: `[リンク](wiki:${target.id})`,
  });
  const own = await client.wiki.createScoped({
    chatId: chatA.id,
    title: "このタスク",
    aliases: [],
    body: "正式名称",
  });
  const other = await client.wiki.createScoped({
    chatId: chatB.id,
    title: "別タスクの限定",
    aliases: [],
    body: "正式名称",
  });
  const params = { pageId: target.id, taskId: a.id, sourceChatId: chatA.id };
  const initial = await client.wiki.backlinks(params);
  expect(initial).toHaveLength(3);
  expect(
    Object.fromEntries(initial.map(({ pageId, count }) => [pageId, count])),
  ).toEqual({
    [own.id]: 1,
    [explicit.id]: 1,
    [source.id]: 2,
  });
  expect(initial.some((row) => row.pageId === other.id)).toBe(false);
  expect(initial.every((row) => !("body" in row))).toBe(true);
  expect(
    await client.wiki.backlinks({ ...params, sourceChatId: chatB.id }),
  ).toEqual(initial);
  await expect(
    client.wiki.backlinks({ pageId: other.id, taskId: a.id }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    client.wiki.backlinks({
      pageId: other.id,
      taskId: null,
      sourceChatId: chatB.id,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await client.wiki.update({
    id: source.id,
    title: source.title,
    aliases: [],
    body: "リンク削除",
  });
  expect(
    (await client.wiki.backlinks(params)).map((row) => row.pageId),
  ).not.toContain(source.id);
  await client.wiki.delete({ id: explicit.id });
  expect(
    (await client.wiki.backlinks(params)).map((row) => row.pageId),
  ).toEqual([own.id]);
  const threadA = await client.chats.create({});
  const threadB = await client.chats.create({});
  const scoped = await client.wiki.createScoped({
    chatId: threadA.id,
    title: "スレッド用語",
    aliases: [],
    body: "",
  });
  const scopedSource = await client.wiki.createScoped({
    chatId: threadA.id,
    title: "参照の元",
    aliases: [],
    body: `スレッド用語 [明示](wiki:${scoped.id})`,
  });
  await client.wiki.createScoped({
    chatId: threadB.id,
    title: "別スレッド",
    aliases: [],
    body: "スレッド用語",
  });
  expect(
    (
      await client.wiki.backlinks({
        pageId: scoped.id,
        taskId: null,
        sourceChatId: threadA.id,
      })
    ).map(({ pageId, count }) => ({ pageId, count })),
  ).toEqual([{ pageId: scopedSource.id, count: 2 }]);
  await expect(
    client.wiki.backlinks({
      pageId: scoped.id,
      taskId: null,
      sourceChatId: threadB.id,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("ノートマージのプレビュー・AI案・版競合は保存と独立している", async () => {
  const { client, context } = await setup();
  context.suggestNoteMerge = async () => "AI整理案";
  const t = await client.tasks.create({ name: "merge" });
  const a = await client.wiki.create({
    taskId: t.id,
    title: "旧名称",
    aliases: [],
    body: "A",
  });
  const b = await client.wiki.create({
    taskId: t.id,
    title: "新名称",
    aliases: ["別名"],
    body: "B",
  });
  const plan = await client.wiki.mergePreview({
    sourceId: a.id,
    targetId: b.id,
  });
  expect(plan.body).toBe("B\n\n---\n\nA");
  const args = {
    sourceId: a.id,
    targetId: b.id,
    sourceUpdatedAt: new Date(plan.source.updatedAt).getTime(),
    targetUpdatedAt: new Date(plan.target.updatedAt).getTime(),
  };
  expect(await client.wiki.suggestMerge(args)).toEqual({ body: "AI整理案" });
  expect((await client.wiki.get({ id: a.id })).body).toBe("A");
  expect((await client.wiki.get({ id: b.id })).body).toBe("B");
  await client.wiki.update({
    id: a.id,
    title: a.title,
    aliases: [],
    body: "changed",
  });
  await expect(client.wiki.merge({ ...args, body: "stale" })).rejects.toThrow();
  const next = await client.wiki.mergePreview({
    sourceId: a.id,
    targetId: b.id,
  });
  const merged = await client.wiki.merge({
    ...args,
    sourceUpdatedAt: new Date(next.source.updatedAt).getTime(),
    body: next.body,
  });
  expect(merged.id).toBe(b.id);
  expect(await client.wiki.get({ id: a.id })).toMatchObject({
    id: b.id,
    redirectedPageIds: [a.id],
  });
  expect((await client.wiki.list({ taskId: t.id })).map((p) => p.id)).toEqual([
    b.id,
  ]);
  const state = await client.wiki.pageUndoState({ pageId: b.id });
  if (!state.undo) throw new Error("Missing undo state");
  await client.wiki.pageUndo({
    pageId: b.id,
    batchId: state.undo.batchId,
    redo: false,
  });
  expect(await client.wiki.get({ id: a.id })).toMatchObject({
    id: a.id,
    body: "changed",
  });
  expect(await client.wiki.get({ id: b.id })).toMatchObject({
    id: b.id,
    body: "B",
  });
});

test("セクションの参照索引と rename の一括更新、固定ID、競合拒否（#1039）", async () => {
  const { client } = await setup();
  const task = await client.tasks.create({ name: "section-test" });
  const target = await client.wiki.create({
    taskId: task.id,
    title: "対象",
    aliases: [],
    body: "# 認証方式\n本文\n# 詳細 {#auth}\n説明",
  });
  const source = await client.wiki.create({
    taskId: task.id,
    title: "参照元",
    aliases: [],
    body: `[認証方式](wiki:${target.id}#認証方式)\n[別の表記](wiki:${target.id}#認証方式)\n[詳細](wiki:${target.id}#auth)`,
  });
  const refs = await client.wiki.backlinks({
    pageId: target.id,
    taskId: task.id,
  });
  expect(
    refs
      .find((r) => r.pageId === source.id)
      ?.sections?.map((s) => [s.anchor, s.count]),
  ).toEqual([
    ["認証方式", 2],
    ["auth", 1],
  ]);
  const updated = await client.wiki.update({
    id: target.id,
    title: target.title,
    aliases: [],
    body: "# 認証の仕組み\n本文\n# 詳細 {#auth}\n説明",
    expectedUpdatedAt: new Date(target.updatedAt).getTime(),
  });
  expect(updated.sections?.[0]?.id).toBe(target.sections?.[0]?.id);
  expect(updated.sections?.[0]?.aliases).toContain("認証方式");
  const changed = await client.wiki.get({ id: source.id });
  expect(changed.body).toContain(encodeURIComponent("認証の仕組み"));
  expect(changed.body).toContain("[別の表記]");
  expect(changed.body).toContain("#auth");
  expect(
    client.wiki.update({
      id: source.id,
      title: source.title,
      aliases: [],
      body: "stale",
      expectedUpdatedAt: new Date(source.updatedAt).getTime(),
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(
    (await client.wiki.backlinks({ pageId: target.id, taskId: task.id })).find(
      (r) => r.pageId === source.id,
    )?.sections?.[0]?.anchor,
  ).toBe("認証の仕組み");
  await client.wiki.undo({ taskId: task.id });
  expect((await client.wiki.get({ id: target.id })).body).toBe(target.body);
  expect((await client.wiki.get({ id: source.id })).body).toBe(source.body);
  await client.wiki.undo({ taskId: task.id, redo: true });
  expect((await client.wiki.get({ id: source.id })).body).toBe(changed.body);
});

test("限定範囲外のセクションバックリンクや本文を自動更新しない", async () => {
  const { client } = await setup();
  const threadA = await client.chats.create({});
  const threadB = await client.chats.create({});
  const target = await client.wiki.createScoped({
    chatId: threadA.id,
    title: "共有しない",
    aliases: [],
    body: "# 見出し\n本文",
  });
  const source = await client.wiki.createScoped({
    chatId: threadB.id,
    title: "範囲外",
    aliases: [],
    body: `[見出し](wiki:${target.id}#見出し)`,
  });
  expect(
    await client.wiki.backlinks({
      pageId: target.id,
      taskId: null,
      sourceChatId: threadA.id,
    }),
  ).toEqual([]);
  const updated = await client.wiki.update({
    id: target.id,
    title: target.title,
    aliases: [],
    body: "# 新しい見出し\n本文",
  });
  expect(updated.sections?.[0]?.aliases).toContain("見出し");
  expect((await client.wiki.get({ id: source.id })).body).toBe(source.body);
  await expect(
    client.wiki.backlinks({
      pageId: target.id,
      taskId: null,
      sourceChatId: threadB.id,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});

test("同じタスクの別Wiki参照は旧アンカーで追従し、マージ旧IDも同名セクションを誤解決しない", async () => {
  const { client } = await setup();
  const task = await client.tasks.create({ name: "section-linked-scope" });
  const trigger = await client.chats.create({ taskId: task.id });
  const target = await client.wiki.create({
    taskId: task.id,
    title: "設計",
    aliases: [],
    body: "# 元の見出し\n同じ範囲の本文",
  });
  const scoped = await client.wiki.createScoped({
    chatId: trigger.id,
    title: "限定参照元",
    aliases: [],
    body: `[参照](wiki:${target.id}#元の見出し)`,
  });
  const updated = await client.wiki.update({
    id: target.id,
    title: target.title,
    aliases: [],
    body: "# 新しい見出し\n同じ範囲の本文",
  });
  expect(updated.sections?.[0]?.aliases).toContain("元の見出し");
  expect((await client.wiki.get({ id: scoped.id })).body).toBe(scoped.body);
  expect(
    (await client.wiki.backlinks({ pageId: target.id, taskId: task.id })).find(
      (r) => r.pageId === scoped.id,
    )?.sections?.[0]?.anchor,
  ).toBe("新しい見出し");
  const source = await client.wiki.create({
    taskId: task.id,
    title: "別設計",
    aliases: [],
    body: "# 新しい見出し\n移動元だけの本文",
  });
  const plan = await client.wiki.mergePreview({
    sourceId: source.id,
    targetId: target.id,
  });
  const merged = await client.wiki.merge({
    sourceId: source.id,
    targetId: target.id,
    sourceUpdatedAt: new Date(plan.source.updatedAt).getTime(),
    targetUpdatedAt: new Date(plan.target.updatedAt).getTime(),
    body: plan.body,
  });
  const link = merged.redirectedSections?.find(
    (x) => x.pageId === source.id && x.anchor === "新しい見出し",
  );
  expect(link?.targetAnchor).toBeDefined();
  expect(link?.targetAnchor).not.toBe(updated.sections?.[0]?.anchor);
});

test("図リソースを所属Wikiに限定して取得・更新・書き出しする", async () => {
  const { client } = await setup();
  const task = await client.tasks.create({ name: "chart" });
  const note = await client.wiki.create({
    taskId: task.id,
    title: "chart",
    aliases: [],
    body: "",
  });
  const scope = { taskId: task.id, noteId: note.id };
  const chart = {
    kind: "bar" as const,
    title: "chart",
    categories: ["A"],
    series: [{ name: "A", values: [1] }],
  };
  const resource = await client.visualization.create({ ...scope, data: chart });
  const other = await client.tasks.create({ name: "other" });
  const otherNote = await client.wiki.create({
    taskId: other.id,
    title: "other",
    aliases: [],
    body: "",
  });
  await expect(
    client.visualization.get({
      taskId: other.id,
      noteId: note.id,
      id: resource.id,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  await expect(
    client.visualization.get({ ...scope, id: resource.id, revision: 999 }),
  ).rejects.toThrow();
  await expect(
    client.visualization.get({
      taskId: other.id,
      noteId: otherNote.id,
      id: resource.id,
    }),
  ).rejects.toThrow();
  await client.wiki.update({
    id: note.id,
    title: "chart",
    aliases: [],
    body: `![chart](monet:visualization/${resource.id})`,
  });
  const updated = await client.visualization.update({
    ...scope,
    id: resource.id,
    expectedRevision: 1,
    data: { ...chart, title: "changed" },
  });
  expect(updated.revision).toBe(2);
  expect(
    (await client.visualization.get({ ...scope, id: resource.id, revision: 1 }))
      .data.title,
  ).toBe("chart");
  expect(
    (await client.visualization.export(scope)).visualizations[0]?.data.title,
  ).toBe("changed");
  await expect(
    client.visualization.delete({
      ...scope,
      id: resource.id,
      expectedRevision: 2,
    }),
  ).rejects.toThrow();
});

test("ZIP復元プレビューと確定は認可されたノートのみ、本文競合と改変した内容を拒否する", async () => {
  const { client } = await setup();
  const a = await client.tasks.create({ name: "export" });
  const b = await client.tasks.create({ name: "import" });
  const source = await client.wiki.create({
    taskId: a.id,
    title: "source",
    aliases: [],
    body: "",
  });
  const target = await client.wiki.create({
    taskId: b.id,
    title: "target",
    aliases: [],
    body: "既存",
  });
  const resource = await client.visualization.create({
    taskId: a.id,
    noteId: source.id,
    data: {
      kind: "bar",
      title: "図",
      categories: ["A"],
      series: [{ name: "A", values: [1] }],
    },
  });
  await client.wiki.update({
    id: source.id,
    title: "source",
    aliases: [],
    body: `![図](monet:visualization/${resource.id})`,
  });
  const bundle = await client.visualization.export({
    taskId: a.id,
    noteId: source.id,
  });
  const scope = { taskId: b.id, noteId: target.id };
  await expect(
    client.visualization.previewImport({
      taskId: a.id,
      noteId: target.id,
      bundle,
    }),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
  const preview = await client.visualization.previewImport({
    ...scope,
    bundle,
  });
  await expect(
    client.visualization.importBundle({
      ...scope,
      bundle: { ...bundle, markdown: "changed\\n" + bundle.markdown },
      expectedUpdatedAt: preview.expectedUpdatedAt,
      digest: preview.digest,
    }),
  ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  await client.wiki.update({
    id: target.id,
    title: "target",
    aliases: [],
    body: "別の編集",
  });
  await expect(
    client.visualization.importBundle({
      ...scope,
      bundle,
      expectedUpdatedAt: preview.expectedUpdatedAt,
      digest: preview.digest,
    }),
  ).rejects.toMatchObject({ code: "CONFLICT" });
  expect(await client.visualization.list(scope)).toEqual([]);
  const fresh = await client.visualization.previewImport({ ...scope, bundle });
  const imported = await client.visualization.importBundle({
    ...scope,
    bundle,
    expectedUpdatedAt: fresh.expectedUpdatedAt,
    digest: fresh.digest,
  });
  expect(imported.page.body).toContain("別の編集");
  expect(imported.page.body).not.toContain(resource.id);
  expect(imported.page.body).toContain("?revision=1");
  expect(await client.visualization.list(scope)).toHaveLength(1);
});

test("環境Wikiのノート会話は開き直しても環境Wikiの用語を照合する (#1100)", async () => {
  const { client } = await setup();
  const task = await client.tasks.create({ name: "両方のWiki" });
  await client.tasks.setWikiMode({ id: task.id, wikiMode: "both" });
  const environmentPage = await client.wiki.create({
    taskId: task.id,
    environmentWiki: true,
    title: "環境ノート",
    body: "環境の説明",
    aliases: [],
  });
  const taskPage = await client.wiki.create({
    taskId: task.id,
    title: "タスクWikiノート",
    body: "タスクの説明",
    aliases: [],
  });
  const { chatId } = await client.wiki.ask({
    taskId: task.id,
    pageId: environmentPage.id,
    environmentWiki: true,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "質問" }],
    },
  });
  await drain(await client.chat.reconnect({ chatId }));
  const terms = await client.wiki.chatPages({ chatId, environmentWiki: false });
  expect(terms.map((p) => p.id)).toContain(environmentPage.id);
  expect(terms.map((p) => p.id)).not.toContain(taskPage.id);
});
