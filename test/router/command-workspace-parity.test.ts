import { expect, test } from "bun:test";
import { createRouterClient } from "@orpc/server";
import type { AgentCommandsLoader } from "../../src/agents/commands.ts";
import { router } from "../../src/router.ts";
import { createTestContext } from "../helpers/context.ts";

test("コマンド補完は開いている会話の作業ディレクトリと実送信の環境を使う（#1103）", async () => {
  const { context, sqlite } = createTestContext();
  const calls: Parameters<AgentCommandsLoader>[0][] = [];
  context.listAgentCommands = async (params) => {
    calls.push(params);
    return [{ name: "test", description: "test" }];
  };
  try {
    const client = createRouterClient(router, { context });
    const env = await client.environments.create({
      name: "作業環境",
      directories: ["/tmp", "/workspace"],
    });
    const task = await client.tasks.create({
      name: "質問先",
      environmentId: env.id,
    });
    const chat = await client.chats.create({ taskId: task.id });
    await client.system.commands({ agent: "claude-code", taskId: task.id });
    expect(calls.at(-1)).toMatchObject({
      agent: "claude-code",
      cwd: "/tmp",
      additionalDirectories: ["/workspace"],
    });
    await client.system.commands({
      agent: "codex",
      chatId: chat.id,
      cwd: "/wrong",
      taskId: null,
    });
    expect(calls.at(-1)).toMatchObject({
      agent: "codex",
      cwd: "/tmp",
      additionalDirectories: ["/workspace"],
    });
    const count = calls.length;
    expect(
      await client.system.commands({ agent: "claude-code", chatId: "missing" }),
    ).toEqual([]);
    expect(calls).toHaveLength(count);
  } finally {
    sqlite.close();
  }
});
