import { describe, expect, test } from "bun:test";
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import { RESUME_FALLBACK_MESSAGE } from "../../src/chat/chat-service.ts";
import type { QueryFunction } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import type { createFakeSessions } from "../helpers/fake-sessions.ts";
import { waitFor } from "../helpers/wait-for.ts";

/**
 * Claude Desktop に引き継いだ会話を、Desktop がコンパクションしたあとに monet で分岐・編集する（#724）。
 * コンパクションすると、境界より前の回答はセッションの今の鎖から外れ、そこからは再開できない。
 */
const setup = () => {
  let sessions: ReturnType<typeof createFakeSessions> | undefined;
  // 実物の CLI と同じく、今の会話の鎖に無い位置からは再開できない
  const scripted = createScriptedQuery({
    isOnChain: (sessionId, uuid) =>
      sessions === undefined ||
      !sessions.has(sessionId) ||
      sessions.isOnChain(sessionId, uuid),
  });
  const calls: Options[] = [];
  const query: QueryFunction = (params) => {
    calls.push(params.options ?? {});
    return scripted(params);
  };
  const ctx = createTestContext({ query });
  sessions = ctx.sessions;
  const client = createRouterClient(router, { context: ctx.context });
  return { ...ctx, client, calls };
};

type Client = ReturnType<typeof setup>["client"];

const drain = async (iterable: AsyncIterable<unknown>) => {
  for await (const _ of iterable) {
    // 読み切る
  }
};

const userMessage = (text: string, id = crypto.randomUUID()) => ({
  id,
  role: "user" as const,
  parts: [{ type: "text" as const, text }],
});

const send = async (client: Client, chatId: string, text: string) =>
  drain(await client.chat.send({ chatId, message: userMessage(text) }));

const idle = (client: Client, chatId: string) =>
  waitFor(
    async () => (await client.chats.get({ id: chatId })).chat.status === "idle",
  );

const lastAnswer = async (client: Client, chatId: string) => {
  const { messages } = await client.chats.get({ id: chatId });
  const answer = messages.at(-1);
  const parts = (answer?.parts ?? []) as {
    type: string;
    text?: string;
    data?: { message: string };
  }[];
  return {
    text: parts.flatMap((p) => (p.type === "text" ? [p.text] : [])).join(""),
    fallback: parts.find((p) => p.type === "data-claude-resume-fallback")?.data,
  };
};

/** 会話の Claude Code セッション（DTO には出さないので DB から読む）。 */
const sessionOf = (ctx: ReturnType<typeof setup>, chatId: string) => {
  const found = ctx.chats.getChat(chatId);
  if (Result.isFailure(found) || found.value.chat.sessionId === null) {
    throw new Error("セッションがありません");
  }
  return found.value.chat.sessionId;
};

/** 2 往復したあと、Claude Desktop で開いてコンパクションした会話。 */
const compactedInDesktop = async (
  client: Client,
  ctx: ReturnType<typeof setup>,
) => {
  const chat = await client.chats.create({});
  await send(client, chat.id, "合言葉は青い灯台です");
  await send(client, chat.id, "設計を進めて");
  const { messages } = await client.chats.get({ id: chat.id });
  const sessionId = sessionOf(ctx, chat.id);
  ctx.sessions.compact(sessionId);
  ctx.sessions.appendExternal(sessionId, "Desktop で足した質問");
  return { chatId: chat.id, sessionId, messages };
};

describe("Claude Desktop でコンパクションした会話の分岐・編集（#724）", () => {
  test("境界より前の回答から分岐すると、分岐点までの履歴を渡して新しいセッションで答える", async () => {
    const ctx = setup();
    const { client, calls } = ctx;
    const { chatId, sessionId, messages } = await compactedInDesktop(
      client,
      ctx,
    );
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: chatId,
      // 最初の回答（Desktop のコンパクションで鎖から外れた）
      messageId: messages[1]?.id ?? "",
      branchId,
      message: userMessage("引き継いだ合言葉を確認"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    await idle(client, branchId);

    // 分岐元のセッションを再開せず、保存した履歴（最初の質問を含む）を渡した
    const call = calls.at(-1);
    expect(call?.resume).toBeUndefined();
    expect(call?.resumeSessionAt).toBeUndefined();
    expect(call?.forkSession).toBeUndefined();
    const answer = await lastAnswer(client, branchId);
    expect(answer.text).toBe("新しいセッションに青い灯台を引き継ぎました。");
    expect(answer.fallback).toEqual({ message: RESUME_FALLBACK_MESSAGE });

    // 新しいセッションは分岐した会話のものになり、次の質問からはそれを再開する
    const branchSession = sessionOf(ctx, branchId);
    expect(branchSession).not.toBe(sessionId);
    await send(client, branchId, "同じセッションを確認");
    expect(calls.at(-1)?.resume).toBe(branchSession);
    expect((await lastAnswer(client, branchId)).text).toBe(
      "前のセッションを再開しました。",
    );
  });

  test("コンパクションのあとに残った最後の回答からは、今までどおり分岐元のセッションを分岐点まで巻き戻す", async () => {
    const ctx = setup();
    const { client, calls } = ctx;
    const { chatId, sessionId, messages } = await compactedInDesktop(
      client,
      ctx,
    );
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: chatId,
      messageId: messages[3]?.id ?? "",
      branchId,
      message: userMessage("続きを確認"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    await idle(client, branchId);

    const call = calls.at(-1);
    expect(call?.resume).toBe(sessionId);
    expect(call?.resumeSessionAt).toBeString();
    expect(call?.forkSession).toBe(true);
    const answer = await lastAnswer(client, branchId);
    expect(answer.text).toBe("了解: 続きを確認");
    expect(answer.fallback).toBeUndefined();
  });

  test("境界より前の回答のあとの質問を編集すると、それまでの履歴を渡して新しいセッションで答え直す", async () => {
    const ctx = setup();
    const { client, calls } = ctx;
    const { chatId, messages } = await compactedInDesktop(client, ctx);
    await drain(
      await client.chat.edit({
        chatId,
        messageId: messages[2]?.id ?? "",
        text: "引き継いだ合言葉を確認",
      }),
    );
    await idle(client, chatId);

    const call = calls.at(-1);
    expect(call?.resume).toBeUndefined();
    expect(call?.resumeSessionAt).toBeUndefined();
    const answer = await lastAnswer(client, chatId);
    expect(answer.text).toBe("新しいセッションに青い灯台を引き継ぎました。");
    expect(answer.fallback).toEqual({ message: RESUME_FALLBACK_MESSAGE });
  });

  test("コンパクションしていなければ、分岐点まで巻き戻して分岐元のセッションを再開する", async () => {
    const ctx = setup();
    const { client, calls } = ctx;
    const chat = await client.chats.create({});
    await send(client, chat.id, "合言葉は青い灯台です");
    await send(client, chat.id, "設計を進めて");
    const { messages } = await client.chats.get({ id: chat.id });
    const branchId = crypto.randomUUID();
    await client.chat.branch({
      parentId: chat.id,
      messageId: messages[1]?.id ?? "",
      branchId,
      message: userMessage("続きを確認"),
    });
    await drain(await client.chat.reconnect({ chatId: branchId }));
    await idle(client, branchId);

    expect(calls.at(-1)?.resume).toBe(sessionOf(ctx, chat.id));
    expect(calls.at(-1)?.forkSession).toBe(true);
    expect((await lastAnswer(client, branchId)).fallback).toBeUndefined();
  });
});
