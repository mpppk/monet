import { expect, test } from "bun:test";
import {
  createEvaluationToolServers,
  isEvaluationTool,
} from "../../src/chat/evaluation-replay.ts";

test("試行への追加質問に許可するツールは評価用の読み取りツールと登録済みスタブだけ", () => {
  for (const name of ["read_file", "list_directory"])
    expect(isEvaluationTool(`mcp__evaluation__${name}`)).toBe(true);
  for (const name of [
    "Bash",
    "WebFetch",
    "Write",
    "mcp__evaluation__recorded_result",
    "mcp__evaluation__write_file",
    "mcp__other__read_file",
  ])
    expect(isEvaluationTool(name)).toBe(false);

  const { allowedTools, toolAliases } = createEvaluationToolServers(".", {
    history: [],
    question: { role: "user", text: "確認", tools: [] },
    originalAnswer: [],
    context: {
      environment: "",
      agent: "claude-code",
      model: "haiku",
      task: "",
      references: [],
      tools: ["WebSearch", "mcp__task__list_tasks"],
      cwd: ".",
      gitCommit: null,
    },
  });
  expect(isEvaluationTool("mcp__evaluation__WebSearch", allowedTools)).toBe(
    true,
  );
  expect(isEvaluationTool("mcp__task__list_tasks", allowedTools)).toBe(true);
  expect(
    isEvaluationTool("mcp__evaluation__recorded_result", allowedTools),
  ).toBe(false);
  expect(isEvaluationTool("WebSearch", allowedTools)).toBe(false);
  expect(isEvaluationTool("mcp__task__delete_task", allowedTools)).toBe(false);
  expect(toolAliases).toEqual({ WebSearch: "mcp__evaluation__WebSearch" });
});
