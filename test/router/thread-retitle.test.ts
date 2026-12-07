import { describe, expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

/** タイトルの付け直し（#547）に渡したやり取り（タグの中だけ）。 */
const transcriptOf = (prompt: string | undefined) =>
  /<transcript>\n([\s\S]*?)\n<\/transcript>/.exec(prompt ?? "")?.[1] ?? "";

const setup = (generate?: (prompt: string) => Promise<string>) => {
  const prompts: string[] = [];
  const ctx = createTestContext({
    query: createScriptedQuery(),
    generateThreadTitle:
      generate ??
      (async (prompt) => {
        prompts.push(prompt);
        return "「料金プランの比較」";
      }),
  });
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, client, prompts };
};

type Client = ReturnType<typeof setup>["client"];

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const userMessage = (text: string) => ({
  id: crypto.randomUUID(),
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const send = async (client: Client, chatId: string, text: string) =>
  drain(await client.chat.send({ chatId, message: userMessage(text) }));

const titlesOf = async (client: Client, groupId: string) =>
  (await client.chats.list())
    .filter((chat) => chat.groupId === groupId)
    .map((chat) => chat.title);

describe("スレッドのタイトルを AI で更新（#547）", () => {
  test("開いている会話の質問と回答から今の話題のタイトルを作り、スレッドの共有タイトルにする", async () => {
    const { client, prompts } = setup();
    const chat = await client.chats.create({});
    await send(client, chat.id, "ログインの不具合を調べて");
    await send(client, chat.id, "料金プランを比べて");
    const before = (await client.chats.get({ id: chat.id })).chat.title;

    const result = await client.chats.generateTitle({ id: chat.id });
    expect(result).toEqual({
      groupId: chat.groupId,
      title: "料金プランの比較",
      saved: true,
    });
    expect(await titlesOf(client, chat.groupId)).toEqual(["料金プランの比較"]);
    // 今のタイトルと、質問・回答のやり取りを渡す
    expect(prompts[0]).toContain(
      `<current-title>\n${before}\n</current-title>`,
    );
    const transcript = transcriptOf(prompts[0]);
    expect(transcript).toContain("ログインの不具合を調べて");
    expect(transcript).toContain("了解: 料金プランを比べて");
  });

  test("分岐した会話で実行すると、その会話のやり取りから、属するスレッドのタイトルを変える", async () => {
    const { client, prompts } = setup();
    const root = await client.chats.create({});
    await send(client, root.id, "A: 設計案は？");
    await send(client, root.id, "B: 同期で進めて");
    const { messages } = await client.chats.get({ id: root.id });
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: root.id,
      messageId: messages[1]?.id ?? "",
      branchId,
      message: userMessage("C: 非同期だと？"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    await waitFor(
      async () =>
        (await client.chats.get({ id: branchId })).chat.status === "idle",
    );

    const result = await client.chats.generateTitle({ id: branchId });
    expect(result.groupId).toBe(root.groupId);
    expect(result.saved).toBe(true);
    // 分岐元と分岐した会話の両方で、共有タイトルが変わる
    expect(await titlesOf(client, root.groupId)).toEqual([
      "料金プランの比較",
      "料金プランの比較",
    ]);
    const transcript = transcriptOf(prompts[0]);
    expect(transcript).toContain("A: 設計案は？");
    expect(transcript).toContain("C: 非同期だと？");
    expect(transcript).not.toContain("B: 同期で進めて");
  });

  test("生成中に利用者が名前を変えたら、変えた名前を残す", async () => {
    let client: Client | undefined;
    let groupId = "";
    const ctx = setup(async () => {
      await client?.chats.rename({ id: chatId, title: "手で付けた名前" });
      return "生成したタイトル";
    });
    client = ctx.client;
    const chat = await client.chats.create({});
    const chatId = chat.id;
    groupId = chat.groupId;
    await send(client, chat.id, "最初の質問");

    const result = await client.chats.generateTitle({ id: chat.id });
    expect(result).toEqual({
      groupId,
      title: "生成したタイトル",
      saved: false,
    });
    expect(await titlesOf(client, groupId)).toEqual(["手で付けた名前"]);
  });

  test("生成に失敗したら、タイトルを変えずにエラーにする", async () => {
    const { client } = setup(async () => {
      throw new Error("boom");
    });
    const chat = await client.chats.create({});
    await send(client, chat.id, "最初の質問");
    const before = await titlesOf(client, chat.groupId);
    await expect(
      client.chats.generateTitle({ id: chat.id }),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message:
        "スレッドのタイトルを生成できませんでした。時間をおいて、もう一度お試しください。",
    });
    // 空の出力も失敗として扱う
    const empty = setup(async () => "  ");
    const other = await empty.client.chats.create({});
    await send(empty.client, other.id, "質問");
    await expect(
      empty.client.chats.generateTitle({ id: other.id }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(await titlesOf(client, chat.groupId)).toEqual(before);
  });

  test("メッセージのない会話では実行できない", async () => {
    const { client, prompts } = setup();
    const chat = await client.chats.create({});
    await expect(
      client.chats.generateTitle({ id: chat.id }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(prompts).toHaveLength(0);
  });
});
