import { expect, test } from "bun:test";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { Result } from "@praha/byethrow";
import { eq } from "drizzle-orm";
import { createChatRepository } from "../../src/db/chat-repository.ts";
import { openDatabase } from "../../src/db/index.ts";
import { chats } from "../../src/db/schema.ts";
import { createTaskRepository } from "../../src/db/task-repository.ts";
import { createUsageRepository } from "../../src/db/usage-repository.ts";
import { StreamMapper } from "../../src/provider/map-stream.ts";
import { summarizeToolUsage } from "../../src/usage/tool-usage.ts";

test("ツールの複数回の使用と読み込みを区別し、使用しない会話を分母に含める", () => {
  const records = summarizeToolUsage([
    { chatId: "a", origin: "routine", tool: "Read", output: null },
    { chatId: "a", origin: "routine", tool: "Read", output: null },
    {
      chatId: "a",
      origin: "routine",
      tool: "ToolSearch",
      output:
        "[tool_reference: Read]\n[tool_reference: Edit]\n[tool_reference]",
    },
    { chatId: "b", origin: "routine", tool: null, output: null },
  ]);
  expect(records[0]).toMatchObject({
    total: 2,
    unknown: 1,
    tools: [
      { name: "Read", used: 1, calls: 2, loads: 1 },
      { name: "ToolSearch", used: 1, calls: 1, loads: 0 },
      { name: "Edit", used: 0, calls: 0, loads: 1 },
    ],
  });
});

test("ToolSearch で読み込んだ名前を結果に残す", () => {
  const mapper = new StreamMapper();
  mapper.map({
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", name: "ToolSearch", id: "tool", input: {} },
      ],
    },
  } as SDKMessage);
  const result = mapper.map({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "tool",
          content: [
            { type: "tool_reference", tool_name: "mcp__task__add_link" },
          ],
        },
      ],
    },
  } as SDKMessage);
  expect(result).toMatchObject([
    { type: "tool-result", result: "[tool_reference: mcp__task__add_link]" },
  ]);
});

test("所属・期間を分け、引き継いだ履歴と作成中の呼び出しは数えない", () => {
  const { db, sqlite } = Result.unwrap(openDatabase(":memory:"));
  try {
    const repo = createChatRepository(db);
    const usage = createUsageRepository(db);
    const task = Result.unwrap(
      createTaskRepository(db).createTask({ name: "集計" }),
    );
    for (const taskId of [task.id, null]) {
      const chat = Result.unwrap(repo.createChat({ cwd: "/test", taskId }));
      for (const toolName of ["重複", "Read", "ToolSearch"]) {
        Result.unwrap(
          repo.saveMessage(chat.id, {
            id: crypto.randomUUID(),
            role: "assistant",
            parts: [
              {
                type: "dynamic-tool",
                toolName,
                state: "output-available",
                output: "[tool_reference: Edit]",
              },
              {
                type: "dynamic-tool",
                toolName: "未実行",
                state: "input-streaming",
              },
            ],
          }),
        );
      }
      db.update(chats)
        .set({ inheritedCount: 1 })
        .where(eq(chats.id, chat.id))
        .run();
    }
    const rows = Result.unwrap(usage.toolUsage(new Date(0)));
    expect(rows.map((r) => r.origin).sort()).toEqual(["task", "unassigned"]);
    for (const row of rows) {
      expect(row.total).toBe(1);
      expect(row.tools).toEqual([
        { name: "Read", calls: 1, used: 1, loads: 0 },
        { name: "ToolSearch", calls: 1, used: 1, loads: 0 },
        { name: "Edit", calls: 0, used: 0, loads: 1 },
      ]);
    }
    expect(Result.unwrap(usage.toolUsage(new Date(Date.now() + 1000)))).toEqual(
      [],
    );
  } finally {
    sqlite.close();
  }
});
