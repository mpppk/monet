import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { makeSnippet } from "../../src/db/search-repository.ts";
import { router } from "../../src/router.ts";
import { slackMessageKey } from "../../src/search/slack-permalink.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

const setup = () => {
  const ctx = createTestContext({ query: createScriptedQuery() });
  return createRouterClient(router, { context: ctx.context });
};
type Client = ReturnType<typeof setup>;

const message = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const drain = async (stream: AsyncIterable<unknown>) => {
  for await (const _ of stream) {
    // 読み切る
  }
};

const say = async (client: Client, chatId: string, text: string) =>
  drain(await client.chat.send({ chatId, message: message(text) }));

describe("会話の検索（#115）", () => {
  test("タイトルと、ユーザー発言・回答の本文を部分一致で探す（英字は大文字・小文字を区別しない）", async () => {
    const client = setup();
    const a = await client.chats.create({});
    await say(client, a.id, "TypeScript の型について");
    const b = await client.chats.create({});
    await say(client, b.id, "関係タプルとは何ですか");

    const typed = await client.search.query({ q: "typescript" });
    expect(typed.titles.map((t) => t.chatId)).toEqual([a.id]);
    // ユーザー発言と、それを繰り返す回答の両方
    expect(typed.messages.map((m) => [m.chatId, m.role]).sort()).toEqual([
      [a.id, "assistant"],
      [a.id, "user"],
    ]);
    const hit = typed.messages.find((m) => m.role === "user");
    expect(hit?.snippet).toEqual({
      before: "",
      match: "TypeScript",
      after: " の型について",
    });

    const japanese = await client.search.query({ q: "タプル" });
    expect(japanese.messages.every((m) => m.chatId === b.id)).toBe(true);
    expect(japanese.messages).toHaveLength(2);

    expect(await client.search.query({ q: "見つからない語" })).toEqual({
      titles: [],
      messages: [],
      tasks: [],
      pages: [],
    });
  });

  test("% や _ も文字として扱う", async () => {
    const client = setup();
    const chat = await client.chats.create({});
    await say(client, chat.id, "進捗は 50% です");
    expect((await client.search.query({ q: "0%" })).messages).toHaveLength(2);
    expect((await client.search.query({ q: "_" })).messages).toHaveLength(0);
  });

  test("分岐した会話が引き継いだ発言は重複して出さない", async () => {
    const client = setup();
    const root = await client.chats.create({});
    await say(client, root.id, "元の質問");
    const { messages } = await client.chats.get({ id: root.id });
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: root.id,
      messageId: messages[1]?.id ?? "",
      branchId,
      message: message("分岐の質問"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    await waitFor(
      async () =>
        (await client.chats.get({ id: branchId })).chat.status === "idle",
    );

    const original = await client.search.query({ q: "元の質問" });
    expect(original.messages.map((m) => m.chatId)).toEqual([root.id, root.id]);
    const branch = await client.search.query({ q: "分岐の質問" });
    expect(branch.messages.map((m) => m.chatId)).toEqual([branchId, branchId]);
    expect(branch.messages.every((m) => m.groupId === root.id)).toBe(true);
  });
});

describe("makeSnippet", () => {
  test("前後を切り出し、改行を空白にする", () => {
    const text = `${"あ".repeat(50)}\n検索語\n${"い".repeat(50)}`;
    const snippet = makeSnippet(text, "検索語");
    expect(snippet.match).toBe("検索語");
    expect(snippet.before).toBe(`…${"あ".repeat(39)} `);
    expect(snippet.after).toBe(` ${"い".repeat(39)}…`);
  });
});

describe("タスクとノートの検索（#365）", () => {
  test("検索対象とタスクの状態で絞り込む（#692）", async () => {
    const client = setup();
    const active = await client.tasks.create({ name: "決済の確認" });
    const done = await client.tasks.create({ name: "決済の完了" });
    const archived = await client.tasks.create({ name: "決済の旧手順" });
    await client.tasks.updateProgress({ id: active.id, status: "in_progress" });
    await client.tasks.updateProgress({ id: done.id, status: "done" });
    const note = await client.wiki.create({
      taskId: done.id,
      title: "決済メモ",
      aliases: [],
      body: "決済の手順",
    });
    const activeChat = await client.chats.create({ taskId: active.id });
    const doneChat = await client.chats.create({ taskId: done.id });
    const archivedChat = await client.chats.create({ taskId: archived.id });
    const unassigned = await client.chats.create({});
    for (const chat of [activeChat, doneChat, archivedChat, unassigned]) {
      await say(client, chat.id, "決済の手順");
    }
    await client.tasks.setArchived({ id: archived.id, archived: true });

    const filtered = await client.search.query({
      q: "決済",
      statuses: ["in_progress"],
      includeUnassigned: false,
    });
    expect(filtered.tasks.map((task) => task.taskId)).toEqual([active.id]);
    expect(filtered.titles.map((title) => title.chatId)).toEqual([
      activeChat.id,
    ]);
    expect(filtered.messages.map((hit) => hit.chatId)).toEqual([
      activeChat.id,
      activeChat.id,
    ]);
    expect(filtered.pages.map((page) => page.pageId)).toContain(note.id);

    const threads = await client.search.query({
      q: "決済",
      kinds: ["thread"],
      includeArchived: false,
    });
    expect(threads.tasks).toEqual([]);
    expect(threads.pages).toEqual([]);
    expect(new Set(threads.titles.map((title) => title.chatId))).toEqual(
      new Set([activeChat.id, doneChat.id, unassigned.id]),
    );
    expect(threads.messages.some((hit) => hit.chatId === archivedChat.id)).toBe(
      false,
    );

    const notes = await client.search.query({
      q: "決済",
      kinds: ["note"],
      statuses: [],
    });
    expect(notes.tasks).toEqual([]);
    expect(notes.titles).toEqual([]);
    expect(notes.messages).toEqual([]);
    expect(notes.pages.map((page) => page.pageId)).toContain(note.id);
    expect(await client.search.query({ q: "決済", kinds: [] })).toEqual({
      titles: [],
      messages: [],
      tasks: [],
      pages: [],
    });
  });

  test("タスク名を部分一致で探す。英字の大文字・小文字は区別せず、アーカイブ済みも出す", async () => {
    const client = setup();
    const api = await client.tasks.create({ name: "決済 API の冪等性" });
    const archived = await client.tasks.create({ name: "旧 API の廃止" });
    await client.tasks.setArchived({ id: archived.id, archived: true });
    await client.tasks.create({ name: "認可基盤" });

    const { tasks } = await client.search.query({ q: "api" });
    expect(
      tasks.map((t) => [t.name, t.archived, t.environmentId !== null]).sort(),
    ).toEqual([
      ["旧 API の廃止", true, true],
      ["決済 API の冪等性", false, true],
    ]);
    expect(tasks.find((t) => t.taskId === api.id)?.status).toBe("not_started");
  });

  test("ノートのタイトル・別名・本文を探し、タイトル・別名の一致を先に並べる。本文の一致には抜粋を付ける", async () => {
    const client = setup();
    const task = await client.tasks.create({ name: "認可" });
    const create = (title: string, aliases: string[], body: string) =>
      client.wiki.create({ taskId: task.id, title, aliases, body });
    const byBody = await create(
      "設計メモ",
      [],
      "ロールと関係タプルの組み合わせで判断する。",
    );
    const byAlias = await create("ReBAC", ["関係ベースのアクセス制御"], "");
    const byTitle = await create("関係タプル", [], "主体と資源をつなぐ組。");

    const { pages } = await client.search.query({ q: "関係" });
    expect(pages.map((p) => [p.pageId, p.matchedIn])).toEqual([
      [byTitle.id, "title"],
      [byAlias.id, "alias"],
      [byBody.id, "body"],
    ]);
    expect(pages[1]?.alias).toBe("関係ベースのアクセス制御");
    expect(pages[2]?.snippet).toEqual({
      before: "ロールと",
      match: "関係",
      after: "タプルの組み合わせで判断する。",
    });
    expect(pages.every((p) => p.wikiId === task.wikiId)).toBe(true);
    // 英字の大文字・小文字は区別しない
    expect(
      (await client.search.query({ q: "rebac" })).pages.map((p) => p.pageId),
    ).toEqual([byAlias.id]);
  });
});

const permalink = "https://team.slack.com/archives/C0123ABC/p1700000000234567";
const reply =
  "https://org.enterprise.slack.com/archives/C0123ABC/p1700000000234567?cid=C0123ABC&thread_ts=1700000000.123456";
test("Slack のパーマリンクからチャンネルとメッセージの時刻を取り出す", () => {
  expect(slackMessageKey(permalink)).toBe("C0123ABC/p1700000000234567");
  expect(slackMessageKey(reply)).toBe(slackMessageKey(permalink));
  expect(
    slackMessageKey(permalink.replace("team.slack.com", "example.org")),
  ).toBeUndefined();
  expect(slackMessageKey("タスク名")).toBeUndefined();
});
test("関連リンクで一致したタスクにも状態とアーカイブの条件を適用する", async () => {
  const client = setup();
  const task = await client.tasks.create({ name: "設計レビュー" });
  await client.links.create({ taskId: task.id, url: permalink, label: "相談" });
  await client.links.create({
    taskId: task.id,
    url: "https://github.com/example/docs",
  });
  expect((await client.search.query({ q: reply })).tasks).toMatchObject([
    { taskId: task.id, matchedIn: "link", matchedLink: "相談" },
  ]);
  expect((await client.search.query({ q: "example/doc" })).tasks).toHaveLength(
    1,
  );
  expect(
    (await client.search.query({ q: reply.replace("234567", "123456") })).tasks,
  ).toHaveLength(0);
  await client.tasks.updateProgress({ id: task.id, status: "done" });
  expect(
    (await client.search.query({ q: reply, statuses: ["in_progress"] })).tasks,
  ).toHaveLength(0);
  await client.tasks.setArchived({ id: task.id, archived: true });
  expect(
    (await client.search.query({ q: reply, includeArchived: false })).tasks,
  ).toHaveLength(0);
  expect(
    (await client.search.query({ q: reply, includeArchived: true })).tasks,
  ).toHaveLength(1);
});
