import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import { Result } from "@praha/byethrow";
import type { TranscriptEntry } from "../../src/claude/sessions.ts";
import { router } from "../../src/router.ts";
import { createScriptedQuery } from "../e2e/scripted-query.ts";
import { createTestContext } from "../helpers/context.ts";
import { waitFor } from "../helpers/wait-for.ts";

test("クラウドの履歴を重複なく保存し、次の質問をローカル session/cwd で再開", async () => {
  const transcripts = new Map<string, TranscriptEntry[]>();
  const mocked = createScriptedQuery({
    onTeleportAnswer: ({ sessionId, question, assistantUuid, teleport }) => {
      expect(teleport).toBe("session_fixture");
      transcripts.set(sessionId, [
        {
          type: "user",
          uuid: "cloud-q",
          message: { content: "クラウドの質問" },
        },
        {
          type: "assistant",
          uuid: "cloud-a",
          message: { content: "クラウドの回答" },
        },
        { type: "user", uuid: "local-q", message: { content: question } },
        {
          type: "assistant",
          uuid: assistantUuid,
          message: { content: "続き" },
        },
      ]);
    },
  });
  const calls: { cwd?: string; resume?: string; teleport?: string | null }[] =
    [];
  const context = createTestContext({
    query: (args) => {
      calls.push({
        cwd: args.options?.cwd,
        resume: args.options?.resume,
        teleport: args.options?.extraArgs?.teleport,
      });
      return mocked(args);
    },
    sessionReader: {
      lastModified: async () => undefined,
      messages: async (id, cwd) => {
        expect(cwd).toBe("/isolated/checkout");
        return transcripts.get(id) ?? [];
      },
    },
    prepareTeleportCheckout: async () => Result.succeed("/isolated/checkout"),
  });
  const client = createRouterClient(router, { context: context.context });
  const env = await client.environments.create({
    name: "作業環境",
    directories: [process.cwd()],
  });
  await expect(
    client.chats.teleport({
      environmentId: env.id,
      session: "invalid",
      question: "続けて",
    }),
  ).rejects.toThrow();
  const { chatId } = await client.chats.teleport({
    environmentId: env.id,
    session: "https://claude.ai/code/session_fixture",
    question: "続けて",
  });
  await waitFor(
    async () => (await client.chats.get({ id: chatId })).chat.status === "idle",
  );
  const imported = await client.chats.get({ id: chatId });
  expect(imported.chat.environmentId).toBe(env.id);
  expect(imported.chat.cwd).toBe("/isolated/checkout");
  const stored = context.chats.getChatRow(chatId);
  if (Result.isFailure(stored)) throw stored.error;
  const sessionId = stored.value.sessionId;
  expect(sessionId).not.toBeNull();
  const body = (messages: typeof imported.messages) =>
    messages.map((message) =>
      message.parts
        .flatMap((value) => {
          const part = value as { type?: string; text?: string };
          return part.type === "text" && typeof part.text === "string"
            ? [part.text]
            : [];
        })
        .join(""),
    );
  expect(body(imported.messages)).toEqual([
    "クラウドの質問",
    "クラウドの回答",
    "続けて",
    "了解: 続けて",
  ]);
  const stream = await client.chat.send({
    chatId,
    message: {
      id: crypto.randomUUID(),
      role: "user",
      parts: [{ type: "text", text: "次は？" }],
    },
  });
  for await (const _ of stream) {
  }
  const options = calls.find((call) => call.teleport === "session_fixture");
  expect(options?.cwd).toBe("/isolated/checkout");
  expect(options?.resume).toBeUndefined();
  expect(
    calls.some(
      (call) =>
        call.resume === sessionId &&
        call.cwd === "/isolated/checkout" &&
        call.teleport === undefined,
    ),
  ).toBe(true);
  expect(body((await client.chats.get({ id: chatId })).messages)).toEqual([
    "クラウドの質問",
    "クラウドの回答",
    "続けて",
    "了解: 続けて",
    "次は？",
    "了解: 次は？",
  ]);
});

test("SDK が取り込みに失敗しても未確認 sessionId を保存しない", async () => {
  const context = createTestContext({
    query: () => ({
      async *[Symbol.asyncIterator]() {
        yield {
          type: "system",
          subtype: "init",
          session_id: "unverified-local",
          uuid: "init",
        } as unknown as import("@anthropic-ai/claude-agent-sdk").SDKMessage;
        yield {
          type: "result",
          subtype: "error_during_execution",
          session_id: "unverified-local",
          errors: ["cloud repository mismatch"],
          is_error: true,
          uuid: "error",
        } as unknown as import("@anthropic-ai/claude-agent-sdk").SDKMessage;
      },
    }),
    prepareTeleportCheckout: async () => Result.succeed("/isolated/checkout"),
  });
  const client = createRouterClient(router, { context: context.context });
  const env = await client.environments.create({
    name: "作業環境",
    directories: [process.cwd()],
  });
  const { chatId } = await client.chats.teleport({
    environmentId: env.id,
    session: "cse_failure",
    question: "続けて",
  });
  await waitFor(
    async () =>
      (await client.chats.get({ id: chatId })).chat.status === "error",
  );
  const stored = context.chats.getChatRow(chatId);
  if (Result.isFailure(stored)) throw stored.error;
  expect(stored.value.sessionId).toBeNull();
  expect(stored.value.cwd).toBe("/isolated/checkout");
});
