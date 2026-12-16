import { describe, expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createRouterClient } from "@orpc/server";
import type { UIMessageChunk } from "ai";
import { ClaudeCodeApiError } from "../../src/provider/index.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";
import { createFakeQuery, loadFixture } from "../provider/fake-query.ts";

const collect = async (iterable: AsyncIterable<UIMessageChunk>) => {
  const chunks: UIMessageChunk[] = [];
  for await (const chunk of iterable) {
    chunks.push(chunk);
  }
  return chunks;
};

describe("PC のスリープによる回答中断（#848）", () => {
  test("スリープ中断のエラーを判別し、簡潔なログと data-sleep-interrupted を残す", async () => {
    const lines = await loadFixture("text-no-partial");
    const init = lines.find((l) => l.type === "system");
    const assistant = lines.find((l) => l.type === "assistant") as Extract<
      SDKMessage,
      { type: "assistant" }
    >;
    const sleepAssistant = {
      ...assistant,
      error: "server_error",
      message: {
        ...assistant.message,
        content: [
          {
            type: "text",
            text: "API Error: Your computer went to sleep mid-response. The response above may be incomplete.",
          },
        ],
      },
    };
    const logged: unknown[] = [];
    const fake = createFakeQuery([
      ...(init ? [init] : []),
      sleepAssistant as SDKMessage,
    ]);
    const ctx = createTestContext({
      query: fake.query,
      shouldSuggestPreventIdleSleep: () => true,
      onStreamError: (error) => logged.push(error),
    });
    const client = createRouterClient(router, { context: ctx.context });
    const chat = await client.chats.create({ model: "haiku" });

    const chunks = await collect(
      await client.chat.send({
        chatId: chat.id,
        message: {
          id: "u1",
          role: "user",
          parts: [{ type: "text", text: "長い作業をして" }],
        },
      }),
    );

    expect(logged).toHaveLength(1);
    expect(logged[0]).toBeInstanceOf(ClaudeCodeApiError);
    expect(chunks.some((c) => c.type === "data-sleep-interrupted")).toBe(true);
    const errorChunk = chunks.find((c) => c.type === "error") as
      | { type: "error"; errorText?: string }
      | undefined;
    expect(errorChunk?.errorText).toContain(
      "PC がスリープしたため回答が途中で中断されました。",
    );
    expect(errorChunk?.errorText).toContain(
      "回答の生成中は Mac のスリープを防ぐ",
    );

    const saved = await client.chats.get({ id: chat.id });
    const savedAssistant = saved.messages.find((m) => m.role === "assistant");
    expect(savedAssistant?.parts).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "data-sleep-interrupted",
          data: {
            message: expect.stringContaining(
              "PC がスリープしたため回答が途中で中断されました。",
            ),
          },
        }),
      ]),
    );
  });
});
